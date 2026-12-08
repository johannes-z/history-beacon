import { Type, type Static } from "@sinclair/typebox";
import { getDomain } from "tldts";
import { literals } from "./telemetry.ts";

export const EXCLUSION_KINDS = ["host", "suffix", "pattern"] as const;
export type ExclusionKind = (typeof EXCLUSION_KINDS)[number];

export const ExclusionRule = Type.Object({
  kind: literals(EXCLUSION_KINDS),
  value: Type.String({ minLength: 1, maxLength: 500 }),
});
export type ExclusionRule = Static<typeof ExclusionRule>;

// domain null = applies to every site.
export const QueryParamRule = Type.Object({
  domain: Type.Union([Type.String({ minLength: 1, maxLength: 253 }), Type.Null()]),
  param: Type.String({ minLength: 1, maxLength: 100 }),
});
export type QueryParamRule = Static<typeof QueryParamRule>;

export const PrivacyRules = Type.Object({
  exclusions: Type.Array(ExclusionRule),
  allowedParams: Type.Array(QueryParamRule),
  keepFragment: Type.Boolean(),
  excludeLocalNetwork: Type.Boolean(),
});
export type PrivacyRules = Static<typeof PrivacyRules>;

export const DEFAULT_ALLOWED_PARAMS: QueryParamRule[] = [
  { domain: "youtube.com", param: "v" },
  { domain: "youtube.com", param: "list" },
  { domain: "google.com", param: "q" },
  { domain: "bing.com", param: "q" },
  { domain: "duckduckgo.com", param: "q" },
  { domain: "search.brave.com", param: "q" },
];

export const DEFAULT_PRIVACY_RULES: PrivacyRules = {
  exclusions: [],
  allowedParams: DEFAULT_ALLOWED_PARAMS,
  keepFragment: false,
  excludeLocalNetwork: true,
};

// Removed even when allowlisted: they commonly carry credentials.
const DENIED_PARAMS = new Set([
  "token",
  "access_token",
  "id_token",
  "refresh_token",
  "code",
  "password",
  "passwd",
  "pwd",
  "session",
  "sessionid",
  "sid",
  "sig",
  "signature",
  "key",
  "apikey",
  "api_key",
  "secret",
  "auth",
  "state",
  "otp",
]);

const SENSITIVE_PATHS = [
  /\/oauth[^/]*\/callback/i,
  /\/(auth|oidc|sso|saml)\/callback/i,
  /\/(login|signin|sign-in|logout|signout)(\/|$)/i,
  /\/(reset-password|password\/reset|forgot-password)(\/|$)/i,
];

export const MAX_URL_LENGTH = 4096;

type ExclusionReason =
  "too_long" | "scheme" | "invalid" | "local_network" | "own_origin" | "sensitive_route" | "rule";

export type SanitizeResult =
  { ok: true; url: string; host: string; domain: string } | { ok: false; reason: ExclusionReason };

/** Rules are the union of server and local rules (see docs/security.md). */
export function mergeRules(...sets: PrivacyRules[]): PrivacyRules {
  return {
    exclusions: sets.flatMap((s) => s.exclusions),
    allowedParams: sets.flatMap((s) => s.allowedParams),
    keepFragment: sets.every((s) => s.keepFragment),
    excludeLocalNetwork: sets.some((s) => s.excludeLocalNetwork),
  };
}

export function registrableDomain(host: string): string {
  return getDomain(host, { allowPrivateDomains: false }) ?? host;
}

export function isLocalNetworkHost(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, "").toLowerCase();
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local")) return true;
  if (h.endsWith(".internal") || h.endsWith(".lan") || h.endsWith(".home.arpa")) return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return (
      a === 127 ||
      a === 10 ||
      a === 0 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }
  if (h.includes(":")) {
    // The URL parser serializes IPv4-mapped addresses (::ffff:192.168.0.1) as hex groups.
    const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(h);
    if (mapped) {
      const [hi, lo] = [parseInt(mapped[1] ?? "", 16), parseInt(mapped[2] ?? "", 16)];
      return isLocalNetworkHost(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
    }
    return (
      h === "::1" || h === "::" || /^f[cd][0-9a-f]{2}:/.test(h) || /^fe[89ab][0-9a-f]:/.test(h)
    );
  }
  return false;
}

function globToRegExp(glob: string): RegExp {
  const escaped = glob.replace(/[.+^${}()|[\]\\?]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`, "i");
}

export function matchesExclusion(rule: ExclusionRule, host: string, url: string): boolean {
  const value = rule.value.trim().toLowerCase();
  switch (rule.kind) {
    case "host":
      return host === value;
    case "suffix": {
      const suffix = value.replace(/^\*?\./, "");
      return host === suffix || host.endsWith(`.${suffix}`);
    }
    case "pattern":
      return globToRegExp(rule.value.trim()).test(url);
  }
}

function isSensitive(url: URL): boolean {
  if (SENSITIVE_PATHS.some((re) => re.test(url.pathname))) return true;
  return url.searchParams.has("code") && url.searchParams.has("state");
}

function isParamAllowed(param: string, domain: string, host: string, rules: PrivacyRules) {
  if (DENIED_PARAMS.has(param.toLowerCase())) return false;
  return rules.allowedParams.some(
    (r) =>
      r.param === param &&
      (r.domain === null ||
        r.domain === domain ||
        r.domain === host ||
        host.endsWith(`.${r.domain}`)),
  );
}

/**
 * Sanitizes a URL before anything is persisted: drops non-http(s), applies exclusions,
 * then strips userinfo, fragment and every query parameter that isn't allowlisted.
 */
export function sanitizeUrl(
  raw: string,
  rules: PrivacyRules,
  ownOrigin?: string | null,
): SanitizeResult {
  if (!URL.canParse(raw)) return { ok: false, reason: "invalid" };
  const url = new URL(raw);
  if (url.protocol !== "http:" && url.protocol !== "https:") return { ok: false, reason: "scheme" };
  // "bank.com." is the same site as "bank.com"; without this, the trailing dot would slip past every host rule.
  if (url.hostname.endsWith(".")) url.hostname = url.hostname.slice(0, -1);
  const host = url.hostname.toLowerCase();
  if (ownOrigin && url.origin === new URL(ownOrigin).origin)
    return { ok: false, reason: "own_origin" };
  if (rules.excludeLocalNetwork && isLocalNetworkHost(host)) {
    return { ok: false, reason: "local_network" };
  }
  if (isSensitive(url)) return { ok: false, reason: "sensitive_route" };
  const matchTarget = `${url.protocol}//${url.host}${url.pathname}${url.search}`;
  if (rules.exclusions.some((r) => matchesExclusion(r, host, matchTarget))) {
    return { ok: false, reason: "rule" };
  }

  const domain = registrableDomain(host);
  url.username = "";
  url.password = "";
  if (!rules.keepFragment) url.hash = "";
  const kept = [...url.searchParams].filter(([name]) => isParamAllowed(name, domain, host, rules));
  url.search = kept.length ? `?${new URLSearchParams(kept).toString()}` : "";
  const sanitized = url.toString();
  // Truncating would change the URL's meaning; such URLs (data-heavy app states) aren't recorded.
  if (sanitized.length > MAX_URL_LENGTH) return { ok: false, reason: "too_long" };
  return { ok: true, url: sanitized, host, domain };
}
