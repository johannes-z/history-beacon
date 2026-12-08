import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Type } from "@sinclair/typebox";
import { DEFAULT_PRIVACY_RULES, sanitizeUrl } from "@hb/shared/url";
import { countByStatus, getMeta, pendingBatch } from "../store/db.ts";
import { updateSettings } from "../store/settings.ts";
import {
  fakeHistory,
  fakeServer,
  installChrome,
  resetDb,
  type HistoryFixture,
  type SyncedDeviceFixture,
} from "../testing/fakes.ts";
import { syncedClientId } from "./history.ts";
import { collectSynced, RESCAN_WINDOW_MS } from "./synced.ts";

const NOW = Date.UTC(2026, 5, 10, 12, 0);
const HOUR = 3_600_000;
const sanitize = (url: string) => sanitizeUrl(url, DEFAULT_PRIVACY_RULES);

let server: ReturnType<typeof fakeServer>;
let tabsReply = 200;

function browser(history: HistoryFixture[], devices: SyncedDeviceFixture[] = []) {
  installChrome({
    history: fakeHistory(history),
    sessions: { getDevices: async () => devices },
  });
}

/** An installation that started tracking at `trackingStartedAt`, connected unless told otherwise. */
async function install(trackingStartedAt: number, connected = true) {
  await chrome.storage.local.set({
    settings: {
      installationId: "inst-1",
      trackingStartedAt,
      ...(connected ? { serverUrl: "https://hb.example", apiKey: "hb_k" } : {}),
    },
  });
}

const queuedVisits = async () =>
  (await pendingBatch(1000)).flatMap((i) => (i.payload.type === "visit_start" ? [i.payload] : []));
const tabPuts = () =>
  server.requests.filter((r) => r.url.pathname === "/api/v1/ingest/synced-tabs");

beforeEach(async () => {
  await resetDb();
  tabsReply = 200;
  server = fakeServer(() => ({ status: tabsReply }));
});
afterEach(() => server.restore());

const remote = (visitId: string, visitTime: number) => ({
  visitId,
  visitTime,
  transition: "link",
  isLocal: false,
});

describe("synced history visits", () => {
  test("queues only remote visits from the rescan window, as synced visits", async () => {
    browser([
      {
        url: "https://phone.com/a?utm_source=x",
        title: "From phone",
        visits: [
          remote("1", NOW - HOUR),
          remote("2", NOW - RESCAN_WINDOW_MS - HOUR),
          { visitId: "3", visitTime: NOW - 2 * HOUR, transition: "link", isLocal: true },
        ],
      },
    ]);
    await install(NOW - 100 * HOUR);
    await collectSynced(sanitize, NOW);
    expect(await queuedVisits()).toEqual([
      {
        type: "visit_start",
        eventId: expect.any(String),
        visitId: await syncedClientId("https://phone.com/a", NOW - HOUR),
        url: "https://phone.com/a",
        title: "From phone",
        at: NOW - HOUR,
        transition: "link",
        qualifiers: [],
        source: "synced",
      },
    ]);
  });

  test("visits from before this installation started tracking are left to the import", async () => {
    browser([
      { url: "https://a.com/", visits: [remote("1", NOW - 5 * HOUR), remote("2", NOW - HOUR)] },
    ]);
    await install(NOW - 2 * HOUR);
    await collectSynced(sanitize, NOW);
    expect((await queuedVisits()).map((v) => v.at)).toEqual([NOW - HOUR]);
  });

  test("excluded and non-http visits are not queued", async () => {
    browser([
      { url: "http://10.0.0.5/", visits: [remote("1", NOW - HOUR)] },
      { url: "https://bank.com/oauth2/callback?code=1&state=2", visits: [remote("2", NOW - HOUR)] },
      { url: "about:blank", visits: [remote("3", NOW - HOUR)] },
    ]);
    await install(NOW - 10 * HOUR);
    await collectSynced(sanitize, NOW);
    expect(await countByStatus("pending")).toBe(0);
  });

  test("repeated runs don't queue a visit twice; new visits are added", async () => {
    const history: HistoryFixture[] = [
      { url: "https://a.com/", visits: [remote("1", NOW - HOUR)] },
    ];
    browser(history);
    await install(NOW - 10 * HOUR);
    await collectSynced(sanitize, NOW);
    await collectSynced(sanitize, NOW + 15 * 60_000);
    history[0]?.visits.push(remote("2", NOW + 20 * 60_000));
    await collectSynced(sanitize, NOW + 30 * 60_000);
    expect((await queuedVisits()).map((v) => v.at)).toEqual([NOW - HOUR, NOW + 20 * 60_000]);
  });

  test("the seen-set forgets visits once they leave the rescan window", async () => {
    browser([{ url: "https://a.com/", visits: [remote("1", NOW - HOUR)] }]);
    await install(NOW - 10 * HOUR);
    await collectSynced(sanitize, NOW);
    const Seen = Type.Record(Type.String(), Type.Number());
    expect(Object.keys((await getMeta("syncedSeen", Seen)) ?? {}).length).toBe(1);
    await collectSynced(sanitize, NOW + RESCAN_WINDOW_MS);
    expect(await getMeta("syncedSeen", Seen)).toEqual({});
    expect(await countByStatus("pending")).toBe(1);
  });

  test("collected without any opt-in: before connecting, visits queue and tabs wait", async () => {
    const devices: SyncedDeviceFixture[] = [
      {
        deviceName: "Pixel 9",
        sessions: [{ lastModified: 1_780_000_000, window: { tabs: [{ url: "https://a.com/" }] } }],
      },
    ];
    browser([{ url: "https://a.com/", visits: [remote("1", NOW - HOUR)] }], devices);
    await install(NOW - 10 * HOUR, false);
    await collectSynced(sanitize, NOW);
    expect(await countByStatus("pending")).toBe(1);
    expect(server.requests).toEqual([]);
    await updateSettings({ serverUrl: "https://hb.example", apiKey: "hb_k" });
    await collectSynced(sanitize, NOW + 1);
    expect(await countByStatus("pending")).toBe(1);
    expect(tabPuts().length).toBe(1);
  });
});

describe("synced open tabs", () => {
  const phone = (url: string): SyncedDeviceFixture => ({
    deviceName: "Pixel 9",
    sessions: [{ lastModified: 1_780_000_000, window: { tabs: [{ url, title: "T" }] } }],
  });

  test("a snapshot is sent only when it changed", async () => {
    const devices = [phone("https://a.com/?utm_source=x")];
    browser([], devices);
    await install(NOW);
    await collectSynced(sanitize, NOW);
    await collectSynced(sanitize, NOW + 1);
    expect(tabPuts().map((r) => r.body)).toEqual([
      {
        devices: [
          {
            syncName: "Pixel 9",
            lastModified: 1_780_000_000_000,
            windows: [{ tabs: [{ url: "https://a.com/", title: "T" }] }],
          },
        ],
      },
    ]);
    expect(tabPuts()[0]?.method).toBe("PUT");
    devices[0] = phone("https://b.com/");
    await collectSynced(sanitize, NOW + 2);
    expect(tabPuts().length).toBe(2);
  });

  test("a failed snapshot is sent again on the next run", async () => {
    browser([], [phone("https://a.com/")]);
    await install(NOW);
    tabsReply = 503;
    await expect(collectSynced(sanitize, NOW)).rejects.toThrow("HTTP 503");
    tabsReply = 200;
    await collectSynced(sanitize, NOW + 1);
    await collectSynced(sanitize, NOW + 2);
    expect(tabPuts().length).toBe(2);
  });
});
