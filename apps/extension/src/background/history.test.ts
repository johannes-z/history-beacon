import { beforeEach, describe, expect, test } from "bun:test";
import { sha256Hex } from "@hb/shared/ids";
import { DEFAULT_PRIVACY_RULES, sanitizeUrl } from "@hb/shared/url";
import { fakeHistory, installChrome, type SyncedDeviceFixture } from "../testing/fakes.ts";
import {
  historyVisitEvent,
  syncedClientId,
  syncedTabs,
  visitsBetween,
  type HistoryVisit,
} from "./history.ts";

const T0 = Date.UTC(2026, 5, 1, 8, 0);
const HOUR = 3_600_000;
const sanitize = (url: string) => sanitizeUrl(url, DEFAULT_PRIVACY_RULES);

const visit = (over: Partial<HistoryVisit>): HistoryVisit => ({
  visitId: "17",
  visitTime: T0,
  transition: "link",
  isLocal: true,
  url: "https://a.com/",
  title: "A",
  ...over,
});

describe("visitsBetween", () => {
  beforeEach(() => {
    installChrome({
      history: fakeHistory([
        {
          url: "https://a.com/",
          title: "A",
          visits: [
            { visitId: "1", visitTime: T0 - HOUR, transition: "typed" },
            { visitId: "2", visitTime: T0 + 2 * HOUR, transition: "link", isLocal: false },
            { visitId: "3", visitTime: T0 + 5 * HOUR, transition: "link" },
          ],
        },
        {
          url: "https://b.com/",
          visits: [{ visitId: "4", visitTime: T0 + HOUR, transition: "reload", isLocal: true }],
        },
      ]),
    });
  });

  test("returns every visit inside [start, end), oldest first, one entry per visit", async () => {
    const visits = await visitsBetween(T0, T0 + 5 * HOUR);
    expect(visits.map((v) => [v.visitId, v.url, v.title, v.isLocal])).toEqual([
      ["4", "https://b.com/", "", true],
      ["2", "https://a.com/", "A", false],
    ]);
  });

  test("a visit without isLocal (Chrome before 115) counts as local", async () => {
    const visits = await visitsBetween(T0 - HOUR, T0);
    expect(visits).toMatchObject([{ visitId: "1", isLocal: true, transition: "typed" }]);
  });
});

describe("historyVisitEvent", () => {
  test("a local visit becomes an import visit keyed by Chrome's visit id", async () => {
    const event = await historyVisitEvent(
      visit({
        url: "https://a.com/p?utm_source=x#frag",
        transition: "start_page",
        visitTime: T0 + 0.6,
      }),
      sanitize,
    );
    expect(event).toMatchObject({
      type: "visit_start",
      visitId: "import:17",
      url: "https://a.com/p",
      title: "A",
      at: T0 + 1,
      transition: "auto_toplevel",
      qualifiers: [],
      source: "import",
    });
    expect(event).not.toHaveProperty("sessionId");
    expect(event).not.toHaveProperty("tabId");
  });

  test("a remote visit becomes a synced visit keyed by its sanitized URL and time", async () => {
    const event = await historyVisitEvent(visit({ isLocal: false }), sanitize);
    expect(event).toMatchObject({
      source: "synced",
      visitId: await syncedClientId("https://a.com/", T0),
    });
  });

  test("excluded URLs produce no event; long titles are truncated; empty titles are omitted", async () => {
    expect(await historyVisitEvent(visit({ url: "http://localhost:8080/" }), sanitize)).toBeNull();
    expect(await historyVisitEvent(visit({ url: "file:///C:/x.txt" }), sanitize)).toBeNull();
    const long = await historyVisitEvent(visit({ title: "t".repeat(3000) }), sanitize);
    expect(long?.type === "visit_start" ? long.title?.length : null).toBe(1024);
    expect(await historyVisitEvent(visit({ title: "" }), sanitize)).not.toHaveProperty("title");
  });
});

describe("synced client id", () => {
  test("is stable for the same sanitized URL and time, so two reporting browsers agree", async () => {
    const one = await historyVisitEvent(
      visit({ isLocal: false, visitId: "100", url: "https://a.com/?utm_source=mail" }),
      sanitize,
    );
    const two = await historyVisitEvent(
      visit({ isLocal: false, visitId: "9", url: "https://a.com/#top" }),
      sanitize,
    );
    expect(one?.type === "visit_start" ? one.visitId : null).toBe(
      two?.type === "visit_start" ? two.visitId : "",
    );
  });

  test("differs by URL and by visit time and is derived from the URL's SHA-256", async () => {
    const id = await syncedClientId("https://a.com/", T0);
    expect(id).toMatch(/^synced:[0-9a-f]{32}:\d+$/);
    expect(id.split(":")[1]).toBe((await sha256Hex("https://a.com/")).slice(0, 32));
    expect(id.endsWith(`:${T0}`)).toBe(true);
    expect(await syncedClientId("https://a.com/", T0 + 1)).not.toBe(id);
    expect(await syncedClientId("https://b.com/", T0)).not.toBe(id);
  });
});

describe("syncedTabs", () => {
  const devices: SyncedDeviceFixture[] = [
    {
      deviceName: "Pixel 9",
      sessions: [
        {
          lastModified: 1_780_000_000,
          window: {
            tabs: [
              { url: "https://news.com/a?utm_campaign=x", title: "News" },
              { url: "http://192.168.0.1/admin", title: "Router" },
              { url: "chrome://settings/" },
              { title: "No URL" },
              { url: "https://mail.com/login", title: "Login" },
            ],
          },
        },
        { lastModified: 1_780_000_100 },
      ],
    },
    { deviceName: "Laptop", sessions: [{ lastModified: 5, window: {} }] },
  ];

  test("sanitizes tabs, drops excluded ones and reports lastModified in milliseconds", async () => {
    installChrome({ sessions: { getDevices: async () => devices } });
    expect(await syncedTabs(sanitize)).toEqual({
      devices: [
        {
          syncName: "Pixel 9",
          lastModified: 1_780_000_100_000,
          windows: [{ tabs: [{ url: "https://news.com/a", title: "News" }] }],
        },
        { syncName: "Laptop", lastModified: 5000, windows: [{ tabs: [] }] },
      ],
    });
  });

  test("caps a window at 500 tabs", async () => {
    const tabs = Array.from({ length: 600 }, (_, i) => ({ url: `https://a.com/${i}` }));
    installChrome({
      sessions: {
        getDevices: async () => [
          { deviceName: "PC", sessions: [{ lastModified: 1, window: { tabs } }] },
        ],
      },
    });
    const snapshot = await syncedTabs(sanitize);
    expect(snapshot.devices[0]?.windows[0]?.tabs.length).toBe(500);
  });
});
