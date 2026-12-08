import { describe, expect, test } from "bun:test";
import { decrypt, encrypt, randomToken, safeEqual, sha256 } from "../src/crypto.ts";
import { clientIp, createRateLimiter } from "../src/rateLimit.ts";

const SECRET = "k".repeat(32);

describe("crypto", () => {
  test("sha256 is hex SHA-256", () => {
    expect(sha256("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  test("randomToken is base64url of the requested entropy and never repeats", () => {
    expect(randomToken()).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(randomToken(16)).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(new Set(Array.from({ length: 100 }, () => randomToken())).size).toBe(100);
  });

  test("safeEqual", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(safeEqual("abc", "abcd")).toBe(false);
    expect(safeEqual("", "")).toBe(true);
  });

  test("encrypt/decrypt round-trips with a fresh IV per call", () => {
    const a = encrypt(SECRET, "p", "hello ✓");
    const b = encrypt(SECRET, "p", "hello ✓");
    expect(a).not.toBe(b);
    expect(a.split(".")).toHaveLength(3);
    expect(decrypt(SECRET, "p", a)).toBe("hello ✓");
    expect(decrypt(SECRET, "p", b)).toBe("hello ✓");
  });

  test("decrypt refuses another secret, another purpose, tampering and malformed input", () => {
    const token = encrypt(SECRET, "p", "data");
    expect(decrypt("j".repeat(32), "p", token)).toBeNull();
    expect(decrypt(SECRET, "other", token)).toBeNull();
    const [iv, tag, data] = token.split(".");
    const flipped = Buffer.from(data ?? "", "base64url");
    flipped[0] = (flipped[0] ?? 0) ^ 1;
    expect(decrypt(SECRET, "p", `${iv}.${tag}.${flipped.toString("base64url")}`)).toBeNull();
    expect(decrypt(SECRET, "p", `${iv}.${tag}`)).toBeNull();
    expect(decrypt(SECRET, "p", "")).toBeNull();
    expect(decrypt(SECRET, "p", `${iv}.AAAA.${data}`)).toBeNull();
  });
});

describe("rate limiter", () => {
  test("allows a burst, then reports the seconds to wait", () => {
    const l = createRateLimiter(6, 3);
    expect([0, 1, 2, 3].map(() => l.take("a", 0))).toEqual([0, 0, 0, 10]);
    expect(l.take("b", 0)).toBe(0);
  });

  test("refills continuously up to the burst", () => {
    const l = createRateLimiter(60, 2);
    l.take("a", 0);
    l.take("a", 0);
    expect(l.take("a", 0)).toBe(1);
    expect(l.take("a", 999)).toBe(1);
    expect(l.take("a", 1500)).toBe(0);
    // A long pause refills only up to the burst.
    expect([0, 1, 2].map(() => l.take("a", 3_600_000))).toEqual([0, 0, 1]);
  });

  test("the burst defaults to the per-minute rate", () => {
    const l = createRateLimiter(6);
    expect(Array.from({ length: 7 }, () => l.take("a", 0))).toEqual([0, 0, 0, 0, 0, 0, 10]);
  });
});

describe("client IP", () => {
  test("X-Forwarded-For is ignored unless the peer is a trusted proxy", () => {
    expect(clientIp("203.0.113.9", "1.2.3.4", [])).toBe("203.0.113.9");
    expect(clientIp("203.0.113.9", "1.2.3.4", ["10.0.0.0/8"])).toBe("203.0.113.9");
    expect(clientIp(null, "1.2.3.4", ["10.0.0.0/8"])).toBe("unknown");
  });

  test("the first untrusted hop from the right is the client", () => {
    const proxies = ["10.0.0.0/8", "192.168.1.1"];
    expect(clientIp("10.1.2.3", "1.2.3.4", proxies)).toBe("1.2.3.4");
    expect(clientIp("10.1.2.3", "6.6.6.6, 1.2.3.4, 192.168.1.1", proxies)).toBe("1.2.3.4");
    expect(clientIp("192.168.1.1", "1.2.3.4", proxies)).toBe("1.2.3.4");
    expect(clientIp("10.1.2.3", "10.0.0.5, 192.168.1.1", proxies)).toBe("10.1.2.3");
  });

  test("IPv4-mapped IPv6 addresses are normalized, CIDR edges are exact", () => {
    expect(clientIp("::ffff:10.0.0.1", "::ffff:1.2.3.4", ["10.0.0.0/8"])).toBe("1.2.3.4");
    expect(clientIp("11.0.0.1", "1.2.3.4", ["10.0.0.0/8"])).toBe("11.0.0.1");
    expect(clientIp("10.255.255.255", "1.2.3.4", ["10.0.0.0/8"])).toBe("1.2.3.4");
    // With every hop trusted there is no untrusted client to pick: the peer is used.
    expect(clientIp("8.8.8.8", "1.2.3.4", ["0.0.0.0/0"])).toBe("8.8.8.8");
    expect(clientIp("8.8.8.8", "1.2.3.4", ["8.0.0.0/8"])).toBe("1.2.3.4");
    expect(clientIp("192.168.1.2", "1.2.3.4", ["192.168.1.1"])).toBe("192.168.1.2");
    expect(clientIp("192.168.1.2", "1.2.3.4", ["192.168.1.0/31"])).toBe("192.168.1.2");
    expect(clientIp("192.168.1.1", "1.2.3.4", ["192.168.1.0/31"])).toBe("1.2.3.4");
  });
});
