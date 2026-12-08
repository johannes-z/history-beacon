/** In-memory token bucket per key; the server is a single process, so no shared store is needed. */
export function createRateLimiter(perMinute: number, burst = perMinute) {
  const buckets = new Map<string, { tokens: number; at: number }>();
  const refillPerMs = perMinute / 60_000;

  return {
    /** Returns 0 when allowed, otherwise the seconds to wait. */
    take(key: string, now: number): number {
      const b = buckets.get(key) ?? { tokens: burst, at: now };
      b.tokens = Math.min(burst, b.tokens + (now - b.at) * refillPerMs);
      b.at = now;
      buckets.set(key, b);
      if (buckets.size > 10_000) {
        for (const [k, v] of buckets) if (v.tokens >= burst) buckets.delete(k);
      }
      if (b.tokens >= 1) {
        b.tokens -= 1;
        return 0;
      }
      return Math.ceil((1 - b.tokens) / refillPerMs / 1000);
    },
  };
}

export type RateLimiter = ReturnType<typeof createRateLimiter>;

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255))
    return null;
  return parts.reduce((acc, p) => acc * 256 + p, 0);
}

function inCidr(ip: string, cidr: string): boolean {
  const [base, bitsRaw] = cidr.split("/");
  if (!base) return false;
  if (!bitsRaw) return ip === base;
  const a = ipv4ToInt(ip);
  const b = ipv4ToInt(base);
  const bits = Number(bitsRaw);
  if (a === null || b === null) return false;
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return (a & mask) >>> 0 === (b & mask) >>> 0;
}

/** X-Forwarded-For is honored only when the direct peer is a trusted proxy, and only for rate limiting. */
export function clientIp(
  peer: string | null,
  forwardedFor: string | null,
  trustedProxies: string[],
): string {
  const direct = (peer ?? "unknown").replace(/^::ffff:/, "");
  if (!forwardedFor || !trustedProxies.some((c) => inCidr(direct, c))) return direct;
  const hops = forwardedFor.split(",").map((s) => s.trim().replace(/^::ffff:/, ""));
  for (let i = hops.length - 1; i >= 0; i--) {
    const hop = hops[i];
    if (hop && !trustedProxies.some((c) => inCidr(hop, c))) return hop;
  }
  return direct;
}
