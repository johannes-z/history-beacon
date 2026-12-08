import { describe, expect, test } from "bun:test";
import { DEFAULT_PREFERENCES } from "@hb/shared/preferences";
import { DEFAULT_ALLOWED_PARAMS } from "@hb/shared/url";
import { ruleMatches } from "../src/settings/categories.ts";
import { ev, ORIGIN, setup, T0, type Client } from "./helpers.ts";

async function seeded() {
  const env = setup();
  const { user, syncCode } = env.user();
  const key = await env.join(syncCode);
  await env.send(key, [
    ev.sessionStart("s1", T0),
    ev.visit("v1", T0, "https://mail.google.com/mail/u/0"),
    ev.visit("v2", T0 + 1000, "https://google.com/search"),
    ev.visit("v3", T0 + 2000, "https://news.example.org/a/b"),
    ev.visit("v4", T0 + 3000, "https://shop.example.org/cart"),
    ev.interval(T0, T0 + 1000, "active", "v1"),
  ]);
  const bob = env.user("bob");
  const bobKey = await env.join(bob.syncCode);
  await env.send(bobKey, [
    ev.sessionStart("s1", T0),
    ev.visit("w1", T0, "https://mail.google.com/"),
  ]);
  return { env, s: env.session(user.id), key, bob: env.session(bob.user.id), user };
}

const json = async <T>(res: Response | Promise<Response>) => (await (await res).json()) as T;
const urls = async (s: Client) =>
  (await json<{ items: { url: string }[] }>(s.get("/api/v1/visits?sort=time&dir=asc"))).items.map(
    (i) => i.url,
  );

describe("preferences", () => {
  test("defaults, update, and per-user storage", async () => {
    const { s, bob } = await seeded();
    expect(await json(s.get("/api/v1/preferences"))).toEqual(DEFAULT_PREFERENCES);
    const next = {
      ...DEFAULT_PREFERENCES,
      theme: "dark",
      language: "de",
      regionFormat: "de-AT",
      dateStyle: "dmy-dot",
      numberFormat: "space-comma",
      hourCycle: "h23",
      weekStart: "mon",
      timeZone: "Europe/Vienna",
      columns: ["time", "title"],
      retentionDays: 365,
      sessionGapMinutes: 10,
      keepFragment: true,
      excludeLocalNetwork: false,
    };
    expect(await json(s.send("PUT", "/api/v1/preferences", next))).toEqual(next);
    expect(await json(s.get("/api/v1/preferences"))).toEqual(next);
    expect(await json(bob.get("/api/v1/preferences"))).toEqual(DEFAULT_PREFERENCES);
  });

  test("invalid preferences are rejected with 422 and change nothing", async () => {
    const { s } = await seeded();
    for (const patch of [
      { theme: "pink" },
      { language: "fr" },
      { dateStyle: "us" },
      { dateStyle: "DD.MM.YYYY" },
      { numberFormat: "1,234.5" },
      { numberFormat: null },
      { hourCycle: "h24" },
      { weekStart: "sat" },
      { columns: ["time", "favicon"] },
      { retentionDays: 0 },
      { retentionDays: 36_501 },
      { sessionGapMinutes: 0 },
      { sessionGapMinutes: 1441 },
      { keepFragment: "yes" },
      { timeZone: "x".repeat(65) },
    ]) {
      const res = await s.send("PUT", "/api/v1/preferences", { ...DEFAULT_PREFERENCES, ...patch });
      expect([patch, res.status]).toEqual([patch, 422]);
    }
    const { theme: _t, ...missing } = DEFAULT_PREFERENCES;
    expect((await s.send("PUT", "/api/v1/preferences", missing)).status).toBe(422);
    expect(await json(s.get("/api/v1/preferences"))).toEqual(DEFAULT_PREFERENCES);
  });

  test("preferences stored before the number format existed keep their values", async () => {
    const { env, s, user } = await seeded();
    env.db
      .query("UPDATE preferences SET json = ? WHERE user_id = ?")
      .run(JSON.stringify({ dateStyle: "iso", theme: "dark" }), user.id);
    expect(await json(s.get("/api/v1/preferences"))).toEqual({
      ...DEFAULT_PREFERENCES,
      dateStyle: "iso",
      theme: "dark",
      numberFormat: "region",
    });
  });

  test("display preferences and privacy settings reach the extension via ingest/config", async () => {
    const { env, s, key } = await seeded();
    await s.send("PUT", "/api/v1/preferences", {
      ...DEFAULT_PREFERENCES,
      theme: "dark",
      language: "de",
      numberFormat: "dot-comma",
      keepFragment: true,
    });
    const config = await json<{
      display: Record<string, string>;
      rules: { keepFragment: boolean; excludeLocalNetwork: boolean };
      publicUrl: string;
    }>(env.ingest(key.apiKey, "/api/v1/ingest/config"));
    expect(config.display).toEqual({
      theme: "dark",
      language: "de",
      regionFormat: "",
      dateStyle: "region",
      numberFormat: "dot-comma",
      hourCycle: "region",
      weekStart: "region",
      timeZone: "",
    });
    expect(config.rules).toMatchObject({ keepFragment: true, excludeLocalNetwork: true });
    expect(config.publicUrl).toBe(ORIGIN);
  });
});

describe("exclusions", () => {
  test("create global and per-profile rules; duplicates aren't created twice; list per user", async () => {
    const { env, s, bob } = await seeded();
    const profileId = env.db
      .query<{ id: number }, []>("SELECT id FROM browser_profiles ORDER BY id LIMIT 1")
      .get()?.id;
    expect(
      await json(s.send("POST", "/api/v1/exclusions", { kind: "host", value: " bank.example " })),
    ).toEqual({
      created: true,
      deleted: 0,
    });
    expect(
      await json(s.send("POST", "/api/v1/exclusions", { kind: "host", value: "bank.example" })),
    ).toEqual({
      created: false,
      deleted: 0,
    });
    expect(
      await json(
        s.send("POST", "/api/v1/exclusions", { kind: "suffix", value: "bank.example", profileId }),
      ),
    ).toEqual({ created: true, deleted: 0 });
    const items = (
      await json<{ items: { profileId: number | null; kind: string; value: string }[] }>(
        s.get("/api/v1/exclusions"),
      )
    ).items;
    expect(items.map((i) => [i.profileId, i.kind, i.value])).toEqual([
      [null, "host", "bank.example"],
      [profileId ?? -1, "suffix", "bank.example"],
    ]);
    expect((await json<{ items: unknown[] }>(bob.get("/api/v1/exclusions"))).items).toEqual([]);
    const bobRule = await bob.send("POST", "/api/v1/exclusions", {
      kind: "host",
      value: "x.com",
      profileId,
    });
    expect([bobRule.status, await bobRule.json()]).toEqual([404, { code: "unknown_profile" }]);
    for (const body of [
      { kind: "regex", value: "x" },
      { kind: "host", value: "" },
      { kind: "host" },
    ]) {
      expect((await s.send("POST", "/api/v1/exclusions", body)).status).toBe(422);
    }
  });

  test("rules apply to ingest: global for every profile, per-profile only for that profile", async () => {
    const { env, s, key, user } = await seeded();
    const other = await env.join(
      (await json<{ code: string }>(env.session(user.id).get("/api/v1/sync-code"))).code,
    );
    const profileOf = (installationId: string) =>
      env.db
        .query<{ id: number }, [string]>(
          "SELECT id FROM browser_profiles WHERE installation_id = ?",
        )
        .get(installationId)?.id;
    await s.send("POST", "/api/v1/exclusions", { kind: "suffix", value: "*.bank.example" });
    await s.send("POST", "/api/v1/exclusions", {
      kind: "pattern",
      value: "https://work.example/private/*",
      profileId: profileOf(key.installationId),
    });
    const res = await env.send(key, [
      ev.visit("x1", T0 + 5000, "https://online.bank.example/login"),
      ev.visit("x2", T0 + 6000, "https://bank.example/"),
      ev.visit("x3", T0 + 7000, "https://work.example/private/doc"),
      ev.visit("x4", T0 + 8000, "https://work.example/public"),
    ]);
    expect(res.results.map((r) => r.code ?? r.status)).toEqual([
      "excluded",
      "excluded",
      "excluded",
      "accepted",
    ]);
    await env.send(other, [ev.sessionStart("s1", T0)]);
    const res2 = await env.send(other, [
      ev.visit("y1", T0 + 9000, "https://work.example/private/doc"),
    ]);
    expect(res2.results[0]?.status).toBe("accepted");
    const config = await json<{ rules: { exclusions: { kind: string; value: string }[] } }>(
      env.ingest(other.apiKey, "/api/v1/ingest/config"),
    );
    expect(config.rules.exclusions).toEqual([{ kind: "suffix", value: "*.bank.example" }]);
  });

  test("deleteExisting removes and tombstones matching history of this user only", async () => {
    const { env, s, key, bob } = await seeded();
    const r = await json<{ created: boolean; deleted: number }>(
      s.send("POST", "/api/v1/exclusions", {
        kind: "suffix",
        value: "google.com",
        deleteExisting: true,
      }),
    );
    expect(r).toEqual({ created: true, deleted: 2 });
    expect(await urls(s)).toEqual([
      "https://news.example.org/a/b",
      "https://shop.example.org/cart",
    ]);
    expect((await json<{ items: unknown[] }>(bob.get("/api/v1/visits"))).items).toHaveLength(1);
    await s.send(
      "DELETE",
      `/api/v1/exclusions/${(await json<{ items: { id: number }[] }>(s.get("/api/v1/exclusions"))).items[0]?.id}`,
    );
    const again = await env.send(key, [ev.visit("v1", T0, "https://mail.google.com/mail/u/0")]);
    expect(again.results[0]?.status).toBe("duplicate");
    expect(
      env.db.query("SELECT count(*) AS c FROM urls WHERE url LIKE '%mail.google.com/mail%'").get(),
    ).toEqual({ c: 0 });
  });

  test("deleteExisting by host and by URL pattern", async () => {
    const { s } = await seeded();
    expect(
      await json(
        s.send("POST", "/api/v1/exclusions", {
          kind: "host",
          value: "google.com",
          deleteExisting: true,
        }),
      ),
    ).toEqual({ created: true, deleted: 1 });
    expect(
      await json(
        s.send("POST", "/api/v1/exclusions", {
          kind: "pattern",
          value: "https://*.example.org/a/*",
          deleteExisting: true,
        }),
      ),
    ).toEqual({ created: true, deleted: 1 });
    expect(await urls(s)).toEqual([
      "https://mail.google.com/mail/u/0",
      "https://shop.example.org/cart",
    ]);
  });

  test("delete: own rules only", async () => {
    const { s, bob } = await seeded();
    await s.send("POST", "/api/v1/exclusions", { kind: "host", value: "a.com" });
    const id = (await json<{ items: { id: number }[] }>(s.get("/api/v1/exclusions"))).items[0]?.id;
    expect((await bob.send("DELETE", `/api/v1/exclusions/${id}`)).status).toBe(404);
    expect((await s.send("DELETE", `/api/v1/exclusions/${id}`)).status).toBe(200);
    expect((await s.send("DELETE", `/api/v1/exclusions/${id}`)).status).toBe(404);
  });

  test("preview applies the user's rules, the allowlist and the built-in exclusions", async () => {
    const { s } = await seeded();
    await s.send("POST", "/api/v1/exclusions", { kind: "host", value: "bank.example" });
    const preview = (url: string) => json(s.send("POST", "/api/v1/exclusions/preview", { url }));
    expect(await preview("https://user:pw@www.youtube.com/watch?v=abc&t=10&token=x#frag")).toEqual({
      ok: true,
      url: "https://www.youtube.com/watch?v=abc",
      host: "www.youtube.com",
      domain: "youtube.com",
    });
    expect(await preview("https://bank.example/")).toEqual({ ok: false, reason: "rule" });
    expect(await preview(`${ORIGIN}/history`)).toEqual({ ok: false, reason: "own_origin" });
    expect(await preview("http://192.168.1.1/")).toEqual({ ok: false, reason: "local_network" });
    expect(await preview("https://a.com/login")).toEqual({ ok: false, reason: "sensitive_route" });
    expect(await preview("ftp://a.com/")).toEqual({ ok: false, reason: "scheme" });
    await s.send("POST", "/api/v1/query-params", { domain: null, param: "t" });
    expect(await preview("https://www.youtube.com/watch?v=abc&t=10")).toMatchObject({
      url: "https://www.youtube.com/watch?v=abc&t=10",
    });
  });
});

describe("query parameter allowlist", () => {
  test("defaults, add (domain lower-cased), duplicates, delete, per user", async () => {
    const { s, bob } = await seeded();
    type Params = { items: { id: number; domain: string | null; param: string }[] };
    const items = async (c: Client) => (await json<Params>(c.get("/api/v1/query-params"))).items;
    expect(
      (await items(s))
        .map(({ domain, param }) => ({ domain, param }))
        .sort(
          (a, b) =>
            (a.domain ?? "").localeCompare(b.domain ?? "") || a.param.localeCompare(b.param),
        ),
    ).toEqual(
      [...DEFAULT_ALLOWED_PARAMS].sort(
        (a, b) => (a.domain ?? "").localeCompare(b.domain ?? "") || a.param.localeCompare(b.param),
      ),
    );
    expect(
      await json(s.send("POST", "/api/v1/query-params", { domain: "Example.COM", param: "id" })),
    ).toEqual({
      created: true,
    });
    expect(
      await json(s.send("POST", "/api/v1/query-params", { domain: "example.com", param: "id" })),
    ).toEqual({
      created: false,
    });
    expect(
      await json(s.send("POST", "/api/v1/query-params", { domain: null, param: "page" })),
    ).toEqual({
      created: true,
    });
    const mine = await items(s);
    expect(mine[0]).toMatchObject({ domain: null, param: "page" });
    const added = mine.find((p) => p.domain === "example.com");
    expect((await bob.send("DELETE", `/api/v1/query-params/${added?.id}`)).status).toBe(404);
    expect((await s.send("DELETE", `/api/v1/query-params/${added?.id}`)).status).toBe(200);
    expect((await items(bob)).length).toBe(DEFAULT_ALLOWED_PARAMS.length);
    expect((await s.send("POST", "/api/v1/query-params", { param: "x" })).status).toBe(422);
    expect((await s.send("POST", "/api/v1/query-params", { domain: null, param: "" })).status).toBe(
      422,
    );
  });
});

describe("categories", () => {
  type Cats = {
    categories: { id: number; name: string; color: string; domains: number }[];
    rules: { id: number; categoryId: number; kind: string; value: string; priority: number }[];
  };
  const cats = (c: Client) => json<Cats>(c.get("/api/v1/categories"));
  const create = async (c: Client, name: string, color = "#336699") =>
    (await json<{ id: number }>(c.send("POST", "/api/v1/categories", { name, color }))).id;
  const domainCategory = async (c: Client, domain: string) =>
    (
      await json<{ category: { name: string; source: string } | null }>(
        c.get(`/api/v1/stats/domain/${domain}`),
      )
    ).category;

  test("create, rename, validate, delete; names are unique per user, case-insensitive", async () => {
    const { s, bob } = await seeded();
    const id = await create(s, "News");
    const dup = await s.send("POST", "/api/v1/categories", { name: "news", color: "#000000" });
    expect([dup.status, await dup.json()]).toEqual([409, { code: "name_taken" }]);
    expect(await create(bob, "News")).toBeGreaterThan(0);
    for (const body of [
      { name: "X", color: "red" },
      { name: "X", color: "#12345" },
      { name: "", color: "#123456" },
      { name: "x".repeat(61), color: "#123456" },
    ]) {
      expect((await s.send("POST", "/api/v1/categories", body)).status).toBe(422);
    }
    expect(
      (await s.send("PUT", `/api/v1/categories/${id}`, { name: " Press ", color: "#ABCDEF" }))
        .status,
    ).toBe(200);
    expect((await cats(s)).categories).toEqual([
      { id, name: "Press", color: "#ABCDEF", domains: 0 },
    ]);
    expect(
      (await bob.send("PUT", `/api/v1/categories/${id}`, { name: "Mine", color: "#000000" }))
        .status,
    ).toBe(404);
    expect((await bob.send("DELETE", `/api/v1/categories/${id}`)).status).toBe(404);
    expect((await s.send("DELETE", `/api/v1/categories/${id}`)).status).toBe(200);
    expect((await cats(s)).categories).toEqual([]);
    expect((await cats(bob)).categories.map((c) => c.name)).toEqual(["News"]);
  });

  test("rules categorize visited and newly visited domains; priority decides; deleting re-evaluates", async () => {
    const { env, s, key } = await seeded();
    const google = await create(s, "Google");
    const mail = await create(s, "Mail");
    await s.send("POST", "/api/v1/category-rules", {
      categoryId: google,
      kind: "suffix",
      value: "*.GOOGLE.com",
    });
    expect(await domainCategory(s, "google.com")).toMatchObject({ name: "Google", source: "rule" });
    await s.send("POST", "/api/v1/category-rules", {
      categoryId: mail,
      kind: "pattern",
      value: "goo*.com",
      priority: 10,
    });
    expect(await domainCategory(s, "google.com")).toMatchObject({ name: "Mail" });
    const { rules } = await cats(s);
    expect(rules.map((r) => [r.kind, r.value, r.priority])).toEqual([
      ["pattern", "goo*.com", 10],
      ["suffix", "*.google.com", 0],
    ]);
    expect((await cats(s)).categories.find((c) => c.id === mail)?.domains).toBe(1);
    expect((await s.send("DELETE", `/api/v1/category-rules/${rules[0]?.id}`)).status).toBe(200);
    expect(await domainCategory(s, "google.com")).toMatchObject({ name: "Google" });
    // A domain first visited after the rule exists is categorized on ingest.
    await s.send("POST", "/api/v1/category-rules", {
      categoryId: mail,
      kind: "domain",
      value: "fresh.example",
    });
    await env.send(key, [ev.visit("n1", T0 + 10_000, "https://www.fresh.example/")]);
    expect(await domainCategory(s, "fresh.example")).toMatchObject({
      name: "Mail",
      source: "rule",
    });
  });

  test("a manual assignment beats rules; clearing it lets rules apply again", async () => {
    const { s } = await seeded();
    const google = await create(s, "Google");
    const personal = await create(s, "Personal");
    await s.send("POST", "/api/v1/category-rules", {
      categoryId: google,
      kind: "domain",
      value: "google.com",
    });
    expect(
      (await s.send("PUT", "/api/v1/domains/google.com/category", { categoryId: personal })).status,
    ).toBe(200);
    expect(await domainCategory(s, "google.com")).toMatchObject({
      name: "Personal",
      source: "manual",
    });
    await s.send("POST", "/api/v1/category-rules", {
      categoryId: google,
      kind: "suffix",
      value: "com",
      priority: 99,
    });
    expect(await domainCategory(s, "google.com")).toMatchObject({ name: "Personal" });
    await s.send("PUT", "/api/v1/domains/google.com/category", { categoryId: null });
    expect(await domainCategory(s, "google.com")).toMatchObject({ name: "Google", source: "rule" });
    expect(
      (await s.send("PUT", "/api/v1/domains/nowhere.example/category", { categoryId: google }))
        .status,
    ).toBe(404);
  });

  test("other users' categories and rules can't be used or touched", async () => {
    const { s, bob } = await seeded();
    const mine = await create(s, "Mine");
    await s.send("POST", "/api/v1/category-rules", {
      categoryId: mine,
      kind: "domain",
      value: "google.com",
    });
    const ruleId = (await cats(s)).rules[0]?.id;
    const r = await bob.send("POST", "/api/v1/category-rules", {
      categoryId: mine,
      kind: "domain",
      value: "google.com",
    });
    expect([r.status, await r.json()]).toEqual([404, { code: "unknown_category" }]);
    expect((await bob.send("DELETE", `/api/v1/category-rules/${ruleId}`)).status).toBe(404);
    expect(
      (await bob.send("PUT", "/api/v1/domains/google.com/category", { categoryId: mine })).status,
    ).toBe(404);
    expect((await cats(bob)).rules).toEqual([]);
    expect(await domainCategory(bob, "google.com")).toBeNull();
    for (const body of [
      { categoryId: mine, kind: "regex", value: "x" },
      { categoryId: mine, value: "x" },
      { categoryId: mine, kind: "domain", value: "" },
      { categoryId: mine, kind: "domain", value: "x", priority: 1001 },
    ]) {
      expect((await s.send("POST", "/api/v1/category-rules", body)).status).toBe(422);
    }
  });

  test("deleting a category removes its rules and assignments", async () => {
    const { env, s } = await seeded();
    const id = await create(s, "Temp");
    await s.send("POST", "/api/v1/category-rules", {
      categoryId: id,
      kind: "suffix",
      value: "example.org",
    });
    await s.send("DELETE", `/api/v1/categories/${id}`);
    expect([env.count("category_rules"), env.count("domain_categories")]).toEqual([0, 0]);
  });

  test("rule matching", () => {
    expect(ruleMatches({ kind: "domain", value: " Example.com " }, "example.com")).toBe(true);
    expect(ruleMatches({ kind: "domain", value: "example.com" }, "www.example.com")).toBe(false);
    expect(ruleMatches({ kind: "suffix", value: "*.example.com" }, "example.com")).toBe(true);
    expect(ruleMatches({ kind: "suffix", value: ".example.com" }, "a.b.example.com")).toBe(true);
    expect(ruleMatches({ kind: "suffix", value: "example.com" }, "badexample.com")).toBe(false);
    expect(ruleMatches({ kind: "pattern", value: "*.gov.*" }, "data.gov.uk")).toBe(true);
    expect(ruleMatches({ kind: "pattern", value: "a.c" }, "abc")).toBe(false);
    expect(ruleMatches({ kind: "pattern", value: "goo?le.com" }, "goo?le.com")).toBe(true);
  });
});
