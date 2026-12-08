import { describe, expect, test } from "bun:test";
import { createFormatter } from "@hb/shared/format";
import { createTranslator } from "@hb/shared/i18n";
import { DEFAULT_DISPLAY } from "@hb/shared/preferences";
import { T0, visit } from "../../testing/fixtures.ts";
import {
  buildItems,
  displayTitle,
  displayUrl,
  groupByHost,
  summarizeGroup,
  type ListItem,
} from "./listItems.ts";
import { historyMessages } from "./messages.ts";

const HOUR = 3_600_000;
const t = createTranslator(historyMessages.en, "en");
const format = (timeZone: string) =>
  createFormatter({ ...DEFAULT_DISPLAY, timeZone, regionFormat: "en-US" }, "en", []);
const none = new Set<string>();

const rows = (items: ListItem[]) =>
  items.map((i) =>
    i.kind === "section"
      ? `# ${i.label}`
      : i.kind === "hosts"
        ? `${i.expanded ? "v" : ">"} ${i.group.host} ${i.group.visits.map((v) => v.id).join(",")}`
        : `${i.nested ? "  " : ""}visit ${i.visit.id}`,
  );

const at = (id: number, host: string, path = "/") =>
  visit({ id, host, url: `https://${host}${path}`, startedAt: T0 - id * 60_000 });

describe("groupByHost", () => {
  test("consecutive visits to one host form a group whatever their paths", () => {
    const runs = groupByHost([
      at(1, "github.com", "/a"),
      at(2, "github.com", "/b/c"),
      at(3, "github.com", "/?q=x"),
    ]);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      kind: "hosts",
      group: { key: "hosts:1", host: "github.com" },
    });
  });

  test("a host that comes back after another host starts a new group", () => {
    const runs = groupByHost([
      at(1, "github.com"),
      at(2, "github.com"),
      at(3, "bun.sh"),
      at(4, "github.com"),
      at(5, "github.com"),
    ]);
    expect(
      runs.map((r) => (r.kind === "hosts" ? r.group.visits.map((v) => v.id) : r.visit.id)),
    ).toEqual([[1, 2], 3, [4, 5]]);
  });

  test("only the host counts: subdomains are different hosts", () => {
    const runs = groupByHost([at(1, "github.com"), at(2, "docs.github.com")]);
    expect(runs.map((r) => r.kind)).toEqual(["visit", "visit"]);
  });

  test("a single visit stays a plain visit", () => {
    expect(groupByHost([at(1, "bun.sh")])).toEqual([{ kind: "visit", visit: at(1, "bun.sh") }]);
  });

  test("no visits, no runs", () => {
    expect(groupByHost([])).toEqual([]);
  });
});

describe("buildItems", () => {
  test("without grouping, one row per visit keyed by its id", () => {
    const items = buildItems(
      [visit({ id: 1, host: "a.com" }), visit({ id: 2, host: "b.com" })],
      "none",
      format("UTC"),
      t,
      none,
    );
    expect(items).toEqual([
      { kind: "visit", key: "1", visit: visit({ id: 1, host: "a.com" }), nested: false },
      { kind: "visit", key: "2", visit: visit({ id: 2, host: "b.com" }), nested: false },
    ]);
  });

  test("host groups are collapsed until expanded, then list their visits", () => {
    const visits = [at(1, "github.com"), at(2, "github.com"), at(3, "bun.sh")];
    expect(rows(buildItems(visits, "none", format("UTC"), t, none))).toEqual([
      "> github.com 1,2",
      "visit 3",
    ]);
    expect(rows(buildItems(visits, "none", format("UTC"), t, new Set(["hosts:1"])))).toEqual([
      "v github.com 1,2",
      "  visit 1",
      "  visit 2",
      "visit 3",
    ]);
  });

  test("host groups never span two date sections", () => {
    const visits = [
      visit({ id: 1, host: "github.com", startedAt: Date.UTC(2026, 11, 7, 0, 30) }),
      visit({ id: 2, host: "github.com", startedAt: Date.UTC(2026, 11, 7, 0, 10) }),
      visit({ id: 3, host: "github.com", startedAt: Date.UTC(2026, 11, 6, 23, 50) }),
    ];
    expect(rows(buildItems(visits, "date", format("UTC"), t, none))).toEqual([
      "# Dec 7, 2026",
      "> github.com 1,2",
      "# Dec 6, 2026",
      "visit 3",
    ]);
  });

  test("date sections follow the user's time zone", () => {
    // 22:30 and 23:30 UTC on Dec 7 are 23:30 on Dec 7 and 00:30 on Dec 8 in Vienna.
    const visits = [
      visit({ id: 1, host: "a.com", startedAt: Date.UTC(2026, 11, 7, 23, 30) }),
      visit({ id: 2, host: "b.com", startedAt: Date.UTC(2026, 11, 7, 22, 30) }),
      visit({ id: 3, host: "c.com", startedAt: Date.UTC(2026, 11, 6, 8) }),
    ];
    expect(rows(buildItems(visits, "date", format("UTC"), t, none))).toEqual([
      "# Dec 7, 2026",
      "visit 1",
      "visit 2",
      "# Dec 6, 2026",
      "visit 3",
    ]);
    expect(rows(buildItems(visits, "date", format("Europe/Vienna"), t, none))).toEqual([
      "# Dec 8, 2026",
      "visit 1",
      "# Dec 7, 2026",
      "visit 2",
      "# Dec 6, 2026",
      "visit 3",
    ]);
  });

  test("session sections label visits without a browser session", () => {
    const visits = [
      visit({ id: 1, sessionId: 7, host: "a.com" }),
      visit({ id: 2, sessionId: 7, host: "b.com" }),
      visit({ id: 3, sessionId: null, source: "synced", host: "c.com" }),
    ];
    expect(rows(buildItems(visits, "session", format("UTC"), t, none))).toEqual([
      "# Session 7",
      "visit 1",
      "visit 2",
      "# No browser session",
      "visit 3",
    ]);
  });

  test("domain and device sections use the server's group key", () => {
    const visits = [
      visit({ id: 1, groupKey: "github.com", host: "github.com" }),
      visit({ id: 2, groupKey: "github.com", host: "gist.github.com" }),
      visit({ id: 3, groupKey: "bun.sh", host: "bun.sh" }),
    ];
    expect(rows(buildItems(visits, "domain", format("UTC"), t, none))).toEqual([
      "# github.com",
      "visit 1",
      "visit 2",
      "# bun.sh",
      "visit 3",
    ]);
    const devices = [visit({ id: 4, groupKey: "Work laptop" }), visit({ id: 5, groupKey: null })];
    expect(rows(buildItems(devices, "device", format("UTC"), t, none))).toEqual([
      "# Work laptop",
      "visit 4",
      "# ",
      "visit 5",
    ]);
  });

  test("a section that reappears later gets a new header with a unique key", () => {
    const visits = [
      visit({ id: 1, groupKey: "a.com", host: "a.com" }),
      visit({ id: 2, groupKey: "b.com", host: "b.com" }),
      visit({ id: 3, groupKey: "a.com", host: "a.com" }),
    ];
    const headers = buildItems(visits, "domain", format("UTC"), t, none).filter(
      (i) => i.kind === "section",
    );
    expect(headers.map((h) => h.label)).toEqual(["a.com", "b.com", "a.com"]);
    expect(new Set(headers.map((h) => h.key)).size).toBe(3);
  });

  test("an empty list stays empty in every grouping", () => {
    for (const group of ["none", "date", "domain", "device", "session"] as const)
      expect(buildItems([], group, format("UTC"), t, none)).toEqual([]);
  });

  test("German labels come from the German catalog", () => {
    const de = createTranslator(historyMessages.de, "de");
    const items = buildItems(
      [visit({ sessionId: null, startedAt: T0 + HOUR })],
      "session",
      format("UTC"),
      de,
      none,
    );
    expect(items[0]).toMatchObject({ kind: "section", label: de("group.noSession") });
    expect(de("group.noSession")).not.toBe(t("group.noSession"));
  });
});

describe("summarizeGroup", () => {
  test("spans first to last visit and sums the known durations", () => {
    const summary = summarizeGroup({
      key: "hosts:1",
      host: "github.com",
      visits: [
        visit({ id: 1, startedAt: T0 + HOUR, activeMs: 30_000, durationMs: null }),
        visit({ id: 2, startedAt: T0, activeMs: null, durationMs: null, deviceName: "Home PC" }),
        visit({ id: 3, startedAt: T0 + 2 * HOUR, activeMs: 15_000, durationMs: null }),
      ],
    });
    expect(summary).toMatchObject({
      start: T0,
      end: T0 + 2 * HOUR,
      activeMs: 45_000,
      durationMs: null,
      devices: ["Work laptop", "Home PC"],
      domains: ["github.com"],
    });
  });
});

describe("displayTitle and displayUrl", () => {
  test("falls back to the URL for an empty title", () => {
    expect(displayTitle({ title: "Bun", url: "https://bun.sh/" })).toBe("Bun");
    expect(displayTitle({ title: "", url: "https://bun.sh/" })).toBe("https://bun.sh/");
  });

  test("drops only a web scheme from the URL", () => {
    expect(displayUrl("https://github.com/oven-sh/bun?tab=1")).toBe("github.com/oven-sh/bun?tab=1");
    expect(displayUrl("chrome://settings")).toBe("chrome://settings");
  });
});
