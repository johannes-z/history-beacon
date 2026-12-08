import { beforeEach, expect, test } from "bun:test";
import { DEFAULT_DISPLAY } from "@hb/shared/preferences";
import { DEFAULT_PRIVACY_RULES } from "@hb/shared/url";
import { installChrome } from "../testing/fakes.ts";
import { loadSanitizer } from "./rules.ts";
import { DEFAULT_SETTINGS, setServerConfig, updateSettings } from "./settings.ts";

beforeEach(() => {
  installChrome({});
});

const urlOf = (r: ReturnType<Awaited<ReturnType<typeof loadSanitizer>>>) => (r.ok ? r.url : null);

test("without a server config the default rules apply", async () => {
  const sanitize = await loadSanitizer();
  expect(urlOf(sanitize("https://www.google.com/search?q=bun&utm_source=x#top"))).toBe(
    "https://www.google.com/search?q=bun",
  );
  expect(sanitize("http://192.168.1.10/")).toMatchObject({ ok: false, reason: "local_network" });
});

test("local and server exclusions both apply; neither side can re-include", async () => {
  await setServerConfig({
    rules: {
      ...DEFAULT_PRIVACY_RULES,
      exclusions: [{ kind: "suffix", value: "bank.com" }],
      keepFragment: true,
    },
    display: DEFAULT_DISPLAY,
    publicUrl: "https://hb.example",
    etag: null,
  });
  await updateSettings({
    localRules: {
      ...DEFAULT_SETTINGS.localRules,
      exclusions: [{ kind: "host", value: "private.org" }],
      allowedParams: [{ domain: null, param: "page" }],
    },
  });
  const sanitize = await loadSanitizer();
  expect(sanitize("https://my.bank.com/")).toMatchObject({ ok: false, reason: "rule" });
  expect(sanitize("https://private.org/")).toMatchObject({ ok: false, reason: "rule" });
  expect(urlOf(sanitize("https://news.com/a?page=2&token=s#c"))).toBe(
    "https://news.com/a?page=2#c",
  );
});

test("a stricter local choice wins over the server's fragment setting", async () => {
  await setServerConfig({
    rules: { ...DEFAULT_PRIVACY_RULES, keepFragment: true },
    display: DEFAULT_DISPLAY,
    publicUrl: "https://hb.example",
    etag: null,
  });
  await updateSettings({ localRules: { ...DEFAULT_SETTINGS.localRules, keepFragment: false } });
  expect(urlOf((await loadSanitizer())("https://a.com/p#x"))).toBe("https://a.com/p");
});

test("the extension's own server is never recorded", async () => {
  await updateSettings({ serverUrl: "https://hb.example/" });
  const sanitize = await loadSanitizer();
  expect(sanitize("https://hb.example/history")).toMatchObject({ ok: false, reason: "own_origin" });
});
