import { describe, expect, test } from "bun:test";
import {
  DEFAULT_PRIVACY_RULES,
  isLocalNetworkHost,
  matchesExclusion,
  MAX_URL_LENGTH,
  mergeRules,
  registrableDomain,
  sanitizeUrl,
  type ExclusionRule,
  type PrivacyRules,
} from "./url.ts";

const rules = DEFAULT_PRIVACY_RULES;

describe("sanitizeUrl", () => {
  test("ignores non-http(s) and invalid URLs", () => {
    expect(sanitizeUrl("chrome://history", rules)).toEqual({ ok: false, reason: "scheme" });
    expect(sanitizeUrl("file:///etc/passwd", rules)).toEqual({ ok: false, reason: "scheme" });
    expect(sanitizeUrl("not a url", rules)).toEqual({ ok: false, reason: "invalid" });
  });

  test("strips userinfo, fragment and non-allowlisted query params", () => {
    const r = sanitizeUrl("https://user:pw@docs.example.com/a/b?x=1&utm=2#top", rules);
    expect(r).toEqual({
      ok: true,
      url: "https://docs.example.com/a/b",
      host: "docs.example.com",
      domain: "example.com",
    });
  });

  test("keeps allowlisted params per domain, including subdomains", () => {
    const r = sanitizeUrl("https://www.youtube.com/watch?v=abc&t=10&list=L1", rules);
    expect(r.ok && r.url).toBe("https://www.youtube.com/watch?v=abc&list=L1");
    const other = sanitizeUrl("https://example.com/watch?v=abc", rules);
    expect(other.ok && other.url).toBe("https://example.com/watch");
  });

  test("denylisted params are removed even when allowlisted", () => {
    const custom: PrivacyRules = {
      ...rules,
      allowedParams: [
        { domain: null, param: "token" },
        { domain: null, param: "page" },
      ],
    };
    const r = sanitizeUrl("https://example.com/?token=secret&page=2", custom);
    expect(r.ok && r.url).toBe("https://example.com/?page=2");
  });

  test("keeps fragments only when enabled", () => {
    const r = sanitizeUrl("https://example.com/doc#section", { ...rules, keepFragment: true });
    expect(r.ok && r.url).toBe("https://example.com/doc#section");
  });

  test("excludes local network, own origin and sensitive routes", () => {
    for (const u of [
      "http://localhost:3000/",
      "http://192.168.1.4/",
      "http://10.0.0.1/",
      "http://printer.local/",
      "http://[::1]/",
      "http://172.20.0.1/",
    ]) {
      expect(sanitizeUrl(u, rules)).toEqual({ ok: false, reason: "local_network" });
    }
    expect(sanitizeUrl("http://192.168.1.4/", { ...rules, excludeLocalNetwork: false }).ok).toBe(
      true,
    );
    expect(
      sanitizeUrl("https://hist.example.com/history", rules, "https://hist.example.com"),
    ).toEqual({ ok: false, reason: "own_origin" });
    expect(sanitizeUrl("https://app.example.com/oauth2/callback?x=1", rules).ok).toBe(false);
    expect(sanitizeUrl("https://app.example.com/login", rules).ok).toBe(false);
    expect(sanitizeUrl("https://app.example.com/cb?code=1&state=2", rules).ok).toBe(false);
  });

  test("applies host, suffix and pattern exclusions", () => {
    const r: PrivacyRules = {
      ...rules,
      exclusions: [
        { kind: "host", value: "mail.example.com" },
        { kind: "suffix", value: "bank.com" },
        { kind: "pattern", value: "https://example.org/private/*" },
      ],
    };
    expect(sanitizeUrl("https://mail.example.com/x", r).ok).toBe(false);
    expect(sanitizeUrl("https://www.example.com/x", r).ok).toBe(true);
    expect(sanitizeUrl("https://online.bank.com/", r).ok).toBe(false);
    expect(sanitizeUrl("https://bank.com/", r).ok).toBe(false);
    expect(sanitizeUrl("https://notbank.com/", r).ok).toBe(true);
    expect(sanitizeUrl("https://example.org/private/a?b=1", r).ok).toBe(false);
    expect(sanitizeUrl("https://example.org/public", r).ok).toBe(true);
  });

  test("merged rules: exclusions are a union and an allowlist never overrides an exclusion", () => {
    const local: PrivacyRules = {
      exclusions: [{ kind: "host", value: "a.com" }],
      allowedParams: [{ domain: "a.com", param: "q" }],
      keepFragment: true,
      excludeLocalNetwork: false,
    };
    const server: PrivacyRules = {
      exclusions: [{ kind: "host", value: "b.com" }],
      allowedParams: [],
      keepFragment: false,
      excludeLocalNetwork: true,
    };
    const merged = mergeRules(local, server);
    expect(sanitizeUrl("https://a.com/?q=1", merged).ok).toBe(false);
    expect(sanitizeUrl("https://b.com/", merged).ok).toBe(false);
    expect(merged.keepFragment).toBe(false);
    expect(merged.excludeLocalNetwork).toBe(true);
  });
});

const urlOf = (raw: string, r: PrivacyRules = rules) => {
  const result = sanitizeUrl(raw, r);
  return result.ok ? result.url : result.reason;
};

describe("exclusion kinds", () => {
  const rule = (kind: ExclusionRule["kind"], value: string): PrivacyRules => ({
    ...rules,
    exclusions: [{ kind, value }],
  });

  test("host matches exactly one host, case-insensitively and with a trailing dot", () => {
    const r = rule("host", " Mail.Example.com ");
    expect(urlOf("https://MAIL.example.com/inbox", r)).toBe("rule");
    expect(urlOf("https://mail.example.com./inbox", r)).toBe("rule");
    expect(urlOf("https://mail.example.com:8443/", r)).toBe("rule");
    expect(urlOf("https://example.com/", r)).toBe("https://example.com/");
    expect(urlOf("https://imail.example.com/", r)).toBe("https://imail.example.com/");
  });

  test("suffix covers the domain and all subdomains, with or without a leading *. or .", () => {
    for (const value of ["bank.com", ".bank.com", "*.bank.com"]) {
      const r = rule("suffix", value);
      expect(urlOf("https://bank.com/", r)).toBe("rule");
      expect(urlOf("https://a.b.bank.com/", r)).toBe("rule");
      expect(urlOf("https://bank.com./", r)).toBe("rule");
      expect(urlOf("https://mybank.com/", r)).toBe("https://mybank.com/");
      expect(urlOf("https://bank.com.evil.net/", r)).toBe("https://bank.com.evil.net/");
    }
  });

  test("pattern is a case-insensitive glob over the URL without userinfo and fragment", () => {
    const r = rule("pattern", "https://example.org/search?q=*");
    expect(urlOf("https://EXAMPLE.org/search?q=secret", r)).toBe("rule");
    expect(urlOf("https://user:pw@example.org/search?q=x#top", r)).toBe("rule");
    expect(urlOf("https://example.org/search", r)).toBe("https://example.org/search");
    expect(urlOf("http://example.org/search?q=x", r)).toBe("http://example.org/search");
  });

  test("pattern metacharacters other than * are literal", () => {
    const r = rule("pattern", "https://example.org/a+b(1).html");
    expect(urlOf("https://example.org/a+b(1).html", r)).toBe("rule");
    expect(urlOf("https://example.org/aab(1)xhtml", r)).toBe("https://example.org/aab(1)xhtml");
    const anyHost = rule("pattern", "*://*.example.org/private/*");
    expect(urlOf("http://intranet.example.org/private/x", anyHost)).toBe("rule");
  });

  test("matchesExclusion is shared with the server for existing history", () => {
    expect(matchesExclusion({ kind: "suffix", value: "bank.com" }, "a.bank.com", "")).toBe(true);
    expect(
      matchesExclusion({ kind: "pattern", value: "https://x.com/*" }, "x.com", "https://x.com/a"),
    ).toBe(true);
    expect(matchesExclusion({ kind: "host", value: "x.com" }, "y.x.com", "")).toBe(false);
  });

  test("an allowlist never overrides an exclusion", () => {
    const r: PrivacyRules = {
      ...rules,
      exclusions: [{ kind: "host", value: "www.google.com" }],
      allowedParams: [{ domain: null, param: "q" }],
    };
    expect(urlOf("https://www.google.com/search?q=x", r)).toBe("rule");
  });
});

describe("query parameters", () => {
  test("global allowlist entries apply to every site", () => {
    const r: PrivacyRules = { ...rules, allowedParams: [{ domain: null, param: "page" }] };
    expect(urlOf("https://a.com/?page=2&ref=x", r)).toBe("https://a.com/?page=2");
    expect(urlOf("https://b.org/list?page=3", r)).toBe("https://b.org/list?page=3");
  });

  test("per-domain entries cover subdomains, not look-alike domains", () => {
    expect(urlOf("https://www.google.com/search?q=a b&oq=x")).toBe(
      "https://www.google.com/search?q=a+b",
    );
    expect(urlOf("https://google.com.evil.net/search?q=x")).toBe(
      "https://google.com.evil.net/search",
    );
    expect(urlOf("https://notgoogle.com/search?q=x")).toBe("https://notgoogle.com/search");
  });

  test("an entry for a host doesn't cover its parent domain", () => {
    expect(urlOf("https://search.brave.com/search?q=x")).toBe(
      "https://search.brave.com/search?q=x",
    );
    expect(urlOf("https://brave.com/search?q=x")).toBe("https://brave.com/search");
  });

  test("allowlisted names are case-sensitive, repeated values and order are kept", () => {
    expect(urlOf("https://www.youtube.com/watch?V=1&list=a&v=2&list=b")).toBe(
      "https://www.youtube.com/watch?list=a&v=2&list=b",
    );
  });

  test("every denylisted parameter is removed even when allowlisted, in any case", () => {
    const denied = [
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
    ];
    const r: PrivacyRules = {
      ...rules,
      allowedParams: [...denied, "Token", "page"].map((param) => ({ domain: null, param })),
    };
    // code and state together would make it an authorization response, which is excluded outright.
    const query = [...denied.filter((p) => p !== "state"), "Token"].map((p) => `${p}=x`).join("&");
    expect(urlOf(`https://a.com/p?${query}&page=1`, r)).toBe("https://a.com/p?page=1");
    expect(urlOf("https://a.com/p?state=x&page=1", r)).toBe("https://a.com/p?page=1");
  });

  test("a URL whose stripped query was long is still recorded", () => {
    expect(urlOf(`https://a.com/p?blob=${"x".repeat(MAX_URL_LENGTH)}`)).toBe("https://a.com/p");
    expect(urlOf(`https://a.com/${"x".repeat(MAX_URL_LENGTH)}`)).toBe("too_long");
  });
});

describe("fragments", () => {
  test("are dropped by default and kept only when enabled", () => {
    expect(urlOf("https://a.com/doc?x=1#part-2")).toBe("https://a.com/doc");
    expect(urlOf("https://a.com/doc?x=1#part-2", { ...rules, keepFragment: true })).toBe(
      "https://a.com/doc#part-2",
    );
  });
});

describe("local network", () => {
  test.each([
    "localhost",
    "app.localhost",
    "localhost.",
    "nas.local",
    "printer.local.",
    "router.lan",
    "db.internal",
    "hub.home.arpa",
    "127.0.0.1",
    "127.8.9.10",
    "0.0.0.0",
    "10.20.30.40",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.0.1",
    "169.254.1.1",
    "100.64.0.1",
    "100.127.255.255",
    "[::1]",
    "[::]",
    "[fe80::1]",
    "[febf::1]",
    "[fc00::1]",
    "[fd12:3456::1]",
    "[::ffff:192.168.1.1]",
    "[::ffff:127.0.0.1]",
    "2130706433",
    "0x7f.1",
  ])("%s is excluded", (host) => {
    expect(urlOf(`http://${host}/`)).toBe("local_network");
  });

  test.each([
    "172.15.0.1",
    "172.32.0.1",
    "192.169.0.1",
    "100.63.0.1",
    "100.128.0.1",
    "8.8.8.8",
    "[2001:db8::1]",
    "[fec0::1]",
    "[::ffff:8.8.8.8]",
    "localhost.example.com",
    "mylocal.com",
    "local.example.com",
  ])("%s is public", (host) => {
    expect(sanitizeUrl(`http://${host}/`, rules).ok).toBe(true);
  });

  // Each private range from its first to its last address, then the neighbours just outside it.
  test.each([
    ["10.0.0.0", true],
    ["10.255.255.255", true],
    ["9.255.255.255", false],
    ["11.0.0.0", false],
    ["127.0.0.0", true],
    ["127.255.255.255", true],
    ["126.255.255.255", false],
    ["128.0.0.0", false],
    ["172.16.0.0", true],
    ["172.31.255.255", true],
    ["172.15.255.255", false],
    ["172.32.0.0", false],
    ["192.168.0.0", true],
    ["192.168.255.255", true],
    ["192.167.255.255", false],
    ["192.169.0.0", false],
    ["169.254.0.0", true],
    ["169.254.255.255", true],
    ["169.253.255.255", false],
    ["169.255.0.0", false],
    ["100.64.0.0", true],
    ["100.127.255.255", true],
    ["100.63.255.255", false],
    ["100.128.0.0", false],
    ["::1", true],
    ["::2", false],
    ["fc00::", true],
    ["fdff:ffff::1", true],
    ["fbff::1", false],
    ["fe00::1", false],
    ["fe80::", true],
    ["febf:ffff::1", true],
    ["fe7f::1", false],
    ["fec0::", false],
  ])("isLocalNetworkHost(%s) is %p", (host, local) => {
    expect(isLocalNetworkHost(host)).toBe(local);
    expect(isLocalNetworkHost(host.includes(":") ? `[${host}]` : host)).toBe(local);
  });

  test.each([
    "http://10.1.2.3:8080/admin",
    "https://[fd00::1]:8443/",
    "http://[FE80::1]/",
    "http://[::1]:3000/x?y=1",
    "http://172.16.5.4./",
    "http://nas.lan:5000/",
    "http://printer.LOCAL/",
    "http://router.home.arpa/",
    "http://db.internal/",
    "http://app.localhost:5173/",
  ])("%s is excluded", (url) => {
    expect(urlOf(url)).toBe("local_network");
  });

  test("can be allowed by turning the exclusion off", () => {
    expect(urlOf("http://[fe80::1]/", { ...rules, excludeLocalNetwork: false })).toBe(
      "http://[fe80::1]/",
    );
    expect(isLocalNetworkHost("LOCALHOST")).toBe(true);
  });
});

describe("own origin and sensitive routes", () => {
  test("the app's own origin is excluded before the local-network check", () => {
    expect(sanitizeUrl("http://localhost:3000/history", rules, "http://localhost:3000")).toEqual({
      ok: false,
      reason: "own_origin",
    });
    expect(
      sanitizeUrl("https://hist.example.com:8443/", rules, "https://hist.example.com").ok,
    ).toBe(true);
    expect(sanitizeUrl("https://hist.example.com/", rules, null).ok).toBe(true);
  });

  test.each([
    "/oauth/callback",
    "/oauth2/callback",
    "/OAuth2/Callback",
    "/auth/callback",
    "/oidc/callback",
    "/sso/callback",
    "/saml/callback",
    "/login",
    "/login/",
    "/users/login",
    "/signin",
    "/sign-in",
    "/logout",
    "/signout",
    "/reset-password",
    "/password/reset",
    "/forgot-password/step-2",
  ])("%s is a sensitive route", (path) => {
    expect(urlOf(`https://app.example.com${path}`)).toBe("sensitive_route");
  });

  test.each(["/login-help", "/blog/logins", "/callback", "/signing"])("%s is ordinary", (path) => {
    expect(urlOf(`https://app.example.com${path}`)).toBe(`https://app.example.com${path}`);
  });

  test("an authorization response needs both code and state", () => {
    expect(urlOf("https://app.example.com/cb?state=s&code=c")).toBe("sensitive_route");
    expect(urlOf("https://app.example.com/cb?code=c")).toBe("https://app.example.com/cb");
  });
});

describe("registrableDomain", () => {
  test.each([
    ["a.b.example.co.uk", "example.co.uk"],
    ["www.github.com", "github.com"],
    ["user.github.io", "github.io"],
    ["192.168.1.1", "192.168.1.1"],
    ["localhost", "localhost"],
  ])("%s → %s", (host, domain) => {
    expect(registrableDomain(host)).toBe(domain);
  });
});

describe("mergeRules", () => {
  test("unions exclusions and allowlists across all sets", () => {
    const a: PrivacyRules = {
      exclusions: [{ kind: "host", value: "a.com" }],
      allowedParams: [{ domain: null, param: "x" }],
      keepFragment: true,
      excludeLocalNetwork: false,
    };
    const b: PrivacyRules = {
      ...a,
      exclusions: [{ kind: "suffix", value: "b.com" }],
      allowedParams: [],
    };
    const c: PrivacyRules = {
      ...a,
      exclusions: [],
      allowedParams: [{ domain: "c.com", param: "y" }],
    };
    expect(mergeRules(a, b, c)).toEqual({
      exclusions: [...a.exclusions, ...b.exclusions],
      allowedParams: [...a.allowedParams, ...c.allowedParams],
      keepFragment: true,
      excludeLocalNetwork: false,
    });
  });
});
