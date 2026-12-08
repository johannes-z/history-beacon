import { describe, expect, test } from "bun:test";
import { htmlCsp } from "../src/web/static.ts";
import { ev, setup, T0, type Client, type TestEnv } from "./helpers.ts";

const GITHUB_ICON = "https://github.githubassets.com/favicons/favicon.svg";
const INLINE_ICON = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E";

type Visits = { items: { url: string; faviconUrl: string | null }[] };
type Tabs = {
  tracked: { windows: { tabs: { url: string; faviconUrl: string | null }[] }[] }[];
  synced: { windows: { tabs: { url: string; title: string; faviconUrl: string | null }[] }[] }[];
};

async function seeded() {
  const env = setup();
  const { user, syncCode } = env.user();
  const key = await env.join(syncCode);
  await env.send(key, [
    ev.sessionStart("s1", T0),
    ev.visit("v1", T0, "https://github.com/oven-sh/bun"),
    ev.visit("v2", T0 + 1000, "https://github.com/elysiajs/elysia", { tabId: 2 }),
    ev.visit("v3", T0 + 2000, "https://bun.sh/docs", { tabId: 3 }),
  ]);
  return { env, key, user, s: env.session(user.id) };
}

const icons = async (s: Client) => {
  const body = (await (await s.get("/api/v1/visits")).json()) as Visits;
  return Object.fromEntries(body.items.map((v) => [v.url, v.faviconUrl]));
};

describe("favicons", () => {
  test("a reported icon is stored per host and shown on every visit to that host", async () => {
    const { env, key, s } = await seeded();
    const sent = ev.favicon("v1", T0 + 500, GITHUB_ICON);
    expect((await env.send(key, [sent])).byId(sent.eventId)?.status).toBe("accepted");
    expect(await icons(s)).toEqual({
      "https://github.com/oven-sh/bun": GITHUB_ICON,
      "https://github.com/elysiajs/elysia": GITHUB_ICON,
      "https://bun.sh/docs": null,
    });
    expect(env.count("host_icons")).toBe(1);
  });

  test("a newer icon replaces the old one; a re-delivered or older one doesn't", async () => {
    const { env, key, s } = await seeded();
    const first = ev.favicon("v1", T0 + 500, GITHUB_ICON);
    await env.send(key, [first]);
    const newer = ev.favicon("v2", T0 + 1500, INLINE_ICON);
    const older = ev.favicon("v1", T0 + 600, "https://github.com/favicon.ico");
    const r = await env.send(key, [newer, older, first]);
    expect([newer, older, first].map((e) => r.byId(e.eventId)?.status)).toEqual([
      "accepted",
      "duplicate",
      "duplicate",
    ]);
    expect((await icons(s))["https://github.com/oven-sh/bun"]).toBe(INLINE_ICON);
  });

  test.each([
    ["chrome://favicon/https://github.com/"],
    ["file:///C:/icon.png"],
    ["javascript:alert(1)"],
    ["data:text/html,<script>alert(1)</script>"],
    [`https://github.com/${"a".repeat(2048)}`],
  ])("%s is rejected at ingest and never stored", async (url) => {
    const { env, key, s } = await seeded();
    const bad = ev.favicon("v1", T0 + 500, url);
    expect((await env.send(key, [bad])).byId(bad.eventId)).toMatchObject({
      status: "rejected",
      code: "invalid_event",
    });
    expect(env.count("host_icons")).toBe(0);
    expect((await icons(s))["https://github.com/oven-sh/bun"]).toBeNull();
  });

  test("an icon for an unknown visit waits for it; one for a deleted visit is dropped", async () => {
    const { env, key, s } = await seeded();
    const early = ev.favicon("v9", T0 + 5000, GITHUB_ICON);
    expect((await env.send(key, [early])).byId(early.eventId)?.status).toBe("deferred");
    const ids = (await (await s.get("/api/v1/visits?q=site:bun.sh")).json()) as {
      items: { id: number }[];
    };
    await s.send("DELETE", "/api/v1/visits", { ids: ids.items.map((v) => v.id) });
    const late = ev.favicon("v3", T0 + 5000, INLINE_ICON);
    expect((await env.send(key, [late])).byId(late.eventId)?.status).toBe("duplicate");
    expect(env.count("host_icons")).toBe(0);
  });

  test("icons belong to the user who reported them", async () => {
    const { env, key } = await seeded();
    await env.send(key, [ev.favicon("v1", T0 + 500, GITHUB_ICON)]);
    const bob = env.user("bob");
    const bobKey = await env.join(bob.syncCode);
    await env.send(bobKey, [ev.sessionStart("s1", T0), ev.visit("b1", T0, "https://github.com/")]);
    expect(await icons(env.session(bob.user.id))).toEqual({ "https://github.com/": null });
  });

  test("deleting a host's last visit removes its icon", async () => {
    const { env, key, s } = await seeded();
    await env.send(key, [ev.favicon("v1", T0 + 500, GITHUB_ICON)]);
    await s.send("DELETE", "/api/v1/visits", { q: "site:github.com" });
    expect(env.count("host_icons")).toBe(0);
  });

  test("open tabs carry the icon of their host, tracked and synced", async () => {
    const { env, key, s } = await seeded();
    await env.send(key, [ev.favicon("v1", T0 + 500, GITHUB_ICON)]);
    await env.ingest(key.apiKey, "/api/v1/ingest/synced-tabs", {
      method: "PUT",
      json: {
        devices: [
          {
            syncName: "Pixel 9",
            lastModified: T0,
            windows: [{ tabs: [{ url: "https://github.com/", title: "GitHub" }] }],
          },
        ],
      },
    });
    const tabs = (await (await s.get("/api/v1/tabs/open")).json()) as Tabs;
    expect(
      tabs.tracked[0]?.windows.flatMap((w) => w.tabs.map((t) => [t.url, t.faviconUrl])),
    ).toEqual([
      ["https://github.com/oven-sh/bun", GITHUB_ICON],
      ["https://github.com/elysiajs/elysia", GITHUB_ICON],
      ["https://bun.sh/docs", null],
    ]);
    expect(tabs.synced[0]?.windows[0]?.tabs).toEqual([
      { url: "https://github.com/", title: "GitHub", faviconUrl: GITHUB_ICON },
    ]);
  });

  test("exports leave the icon out", async () => {
    const { env, key, s } = await seeded();
    await env.send(key, [ev.favicon("v1", T0 + 500, GITHUB_ICON)]);
    const exported = (await (await s.get("/api/v1/visits/export")).json()) as object[];
    expect(exported.some((r) => "faviconUrl" in r)).toBe(false);
  });

  test("top sites, top domains and the domain page carry the site's icon", async () => {
    const { env, key, s } = await seeded();
    await env.send(key, [
      ev.visit("d1", T0 + 3000, "https://docs.github.com/en", { tabId: 4 }),
      ev.favicon("d1", T0 + 3500, INLINE_ICON),
    ]);
    const range = `from=${T0}&to=${T0 + 10_000}`;
    const sites = (await (await s.get(`/api/v1/stats/top-hosts?${range}`)).json()) as {
      items: { host: string; faviconUrl: string | null }[];
    };
    expect(sites.items.map((i) => [i.host, i.faviconUrl])).toEqual([
      ["github.com", null],
      ["bun.sh", null],
      ["docs.github.com", INLINE_ICON],
    ]);
    const domainIcon = async () => {
      const top = (await (await s.get(`/api/v1/stats/top-domains?${range}`)).json()) as {
        items: { domain: string; faviconUrl: string | null }[];
      };
      const detail = (await (await s.get(`/api/v1/stats/domain/github.com?${range}`)).json()) as {
        faviconUrl: string | null;
      };
      return [top.items.find((d) => d.domain === "github.com")?.faviconUrl, detail.faviconUrl];
    };
    // Without an icon of its own host, a domain shows one of its subdomains'.
    expect(await domainIcon()).toEqual([INLINE_ICON, INLINE_ICON]);
    await env.send(key, [ev.favicon("v1", T0 + 500, GITHUB_ICON)]);
    expect(await domainIcon()).toEqual([GITHUB_ICON, GITHUB_ICON]);
  });

  test("the page's CSP lets the history load site icons", () => {
    const imgSrc = htmlCsp("n")
      .split("; ")
      .find((d) => d.startsWith("img-src"));
    expect(imgSrc).toBe("img-src 'self' data: https: http:");
  });
});

describe("icon backfill", () => {
  type Missing = { items: { host: string; url: string }[]; next: string | null };
  const missing = async (env: TestEnv, apiKey: string, query = "") => {
    const res = await env.ingest(apiKey, `/api/v1/ingest/icons/missing${query}`);
    expect(res.status).toBe(200);
    return (await res.json()) as Missing;
  };
  const upload = (env: TestEnv, apiKey: string, icons: { host: string; favIconUrl: string }[]) =>
    env.ingest(apiKey, "/api/v1/ingest/icons", { method: "PUT", json: { icons } });

  test("lists the visited hosts without an icon, each with its latest page, in pages", async () => {
    const { env, key } = await seeded();
    await env.send(key, [ev.favicon("v3", T0 + 2500, GITHUB_ICON)]);
    expect(await missing(env, key.apiKey)).toEqual({
      items: [{ host: "github.com", url: "https://github.com/elysiajs/elysia" }],
      next: null,
    });
    await env.send(key, [ev.visit("v4", T0 + 3000, "https://zig.dev/", { tabId: 4 })]);
    const first = await missing(env, key.apiKey, "?limit=1");
    expect(first).toEqual({
      items: [{ host: "github.com", url: "https://github.com/elysiajs/elysia" }],
      next: "github.com",
    });
    expect(await missing(env, key.apiKey, "?limit=1&after=github.com")).toEqual({
      items: [{ host: "zig.dev", url: "https://zig.dev/" }],
      next: "zig.dev",
    });
    expect(await missing(env, key.apiKey, "?limit=1&after=zig.dev")).toEqual({
      items: [],
      next: null,
    });
  });

  test("stores icons for visited hosts that have none, and a tab's icon later replaces them", async () => {
    const { env, key, s } = await seeded();
    await env.send(key, [ev.favicon("v3", T0 + 2500, GITHUB_ICON)]);
    const res = await upload(env, key.apiKey, [
      { host: "GitHub.com", favIconUrl: INLINE_ICON },
      { host: "bun.sh", favIconUrl: INLINE_ICON },
      { host: "never-visited.example", favIconUrl: INLINE_ICON },
    ]);
    expect(await res.json()).toEqual({ stored: 1 });
    expect(await icons(s)).toEqual({
      "https://github.com/oven-sh/bun": INLINE_ICON,
      "https://github.com/elysiajs/elysia": INLINE_ICON,
      "https://bun.sh/docs": GITHUB_ICON,
    });
    expect((await missing(env, key.apiKey)).items).toEqual([]);
    const reported = ev.favicon("v1", T0 + 500, GITHUB_ICON);
    expect((await env.send(key, [reported])).byId(reported.eventId)?.status).toBe("accepted");
    expect((await icons(s))["https://github.com/oven-sh/bun"]).toBe(GITHUB_ICON);
  });

  test("excluded hosts are neither listed nor given an icon", async () => {
    const { env, key, user, s } = await seeded();
    env.db
      .query(
        "INSERT INTO exclusion_rules (user_id, kind, value, created_at) VALUES (?, 'suffix', 'github.com', 0)",
      )
      .run(user.id);
    expect((await missing(env, key.apiKey)).items.map((i) => i.host)).toEqual(["bun.sh"]);
    await upload(env, key.apiKey, [{ host: "github.com", favIconUrl: INLINE_ICON }]);
    expect((await icons(s))["https://github.com/oven-sh/bun"]).toBeNull();
  });

  test("icons are per user, and only valid http(s) or data:image icons are accepted", async () => {
    const { env, key } = await seeded();
    const bob = env.user("bob");
    const bobKey = await env.join(bob.syncCode);
    await env.send(bobKey, [ev.sessionStart("s1", T0), ev.visit("b1", T0, "https://zig.dev/")]);
    await upload(env, bobKey.apiKey, [{ host: "zig.dev", favIconUrl: INLINE_ICON }]);
    expect((await missing(env, key.apiKey)).items.map((i) => i.host)).toEqual([
      "bun.sh",
      "github.com",
    ]);
    for (const favIconUrl of ["javascript:alert(1)", `data:image/png;base64,${"A".repeat(2048)}`]) {
      expect((await upload(env, key.apiKey, [{ host: "bun.sh", favIconUrl }])).status).toBe(422);
    }
    expect((await env.request("/api/v1/ingest/icons/missing")).status).toBe(401);
    expect(env.count("host_icons")).toBe(1);
  });
});
