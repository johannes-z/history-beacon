import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import type { TelemetryEvent } from "@hb/shared/telemetry";
import type { WorkerRequest, WorkerResponse, WorkerStatus } from "../messages.ts";
import { applyResults, pendingBatch } from "../store/db.ts";
import { getSettings, updateSettings } from "../store/settings.ts";
import { FakeEvent, FakeStorageArea, installChrome, resetDb } from "../testing/fakes.ts";

const T0 = Date.UTC(2026, 5, 1, 8, 0);
const EXT = "chrome-extension://hbext/";

type Tab = {
  id: number;
  windowId: number;
  url: string;
  title: string;
  active: boolean;
  incognito: boolean;
};
type Sender = { id?: string; url?: string };

/** The parts of the Chrome API the worker touches, backed by a tiny model of the browser. */
function fakeBrowser(tabs: Tab[], focusedWindowId: number | null) {
  const badge: string[] = [];
  const alarms = new Map<string, object>();
  const onMessage = new FakeEvent<[WorkerRequest, Sender, (r: WorkerResponse) => void]>();
  const fake = installChrome({
    storage: { local: new FakeStorageArea(), session: new FakeStorageArea() },
    runtime: {
      id: "hbext",
      getURL: (path: string) => `${EXT}${path}`,
      openOptionsPage: async () => undefined,
      getPlatformInfo: async () => ({ os: "linux", arch: "x86-64" }),
      onInstalled: new FakeEvent<[{ reason: string }]>(),
      onStartup: new FakeEvent<[]>(),
      onMessage,
    },
    webNavigation: {
      onCommitted: new FakeEvent<[object]>(),
      onHistoryStateUpdated: new FakeEvent<[object]>(),
      onReferenceFragmentUpdated: new FakeEvent<[object]>(),
      onCreatedNavigationTarget: new FakeEvent<[object]>(),
    },
    tabs: {
      get: async (id: number) => {
        const tab = tabs.find((t) => t.id === id);
        if (!tab) throw new Error(`No tab with id: ${id}`);
        return tab;
      },
      onActivated: new FakeEvent<[{ tabId: number; windowId: number }]>(),
      onRemoved: new FakeEvent<[number, { isWindowClosing: boolean; windowId: number }]>(),
      onReplaced: new FakeEvent<[number, number]>(),
      onUpdated: new FakeEvent<
        [number, { title?: string; status?: string; favIconUrl?: string }, Tab]
      >(),
    },
    windows: {
      WINDOW_ID_NONE: -1,
      getAll: async () =>
        [...new Set(tabs.map((t) => t.windowId))].map((id) => ({
          id,
          focused: id === focusedWindowId,
          tabs: tabs.filter((t) => t.windowId === id),
        })),
      onFocusChanged: new FakeEvent<[number]>(),
      onRemoved: new FakeEvent<[number]>(),
    },
    idle: {
      queryState: async () => "active",
      setDetectionInterval: () => undefined,
      onStateChanged: new FakeEvent<[string]>(),
    },
    alarms: {
      create: async (name: string, info: object) => {
        alarms.set(name, info);
      },
      get: async (name: string) => (alarms.has(name) ? { name } : undefined),
      clear: async (name: string) => alarms.delete(name),
      onAlarm: new FakeEvent<[{ name: string }]>(),
    },
    action: {
      setBadgeText: async ({ text }: { text: string }) => {
        badge.push(text);
      },
      setBadgeBackgroundColor: async () => undefined,
    },
    permissions: { contains: async () => false },
  });

  const send = (msg: WorkerRequest, sender: Sender = { id: "hbext", url: `${EXT}popup.html` }) =>
    new Promise<WorkerResponse>((resolve) => onMessage.fire(msg, sender, resolve));
  return {
    fake,
    badge,
    alarms,
    send,
    /** Waits for listener callbacks, then for the worker's serialized chain (a dispatched no-op). */
    async settle(): Promise<WorkerStatus> {
      await Bun.sleep(1);
      const res = await send({ type: "settingsChanged" });
      if (!res.ok) throw new Error(res.error);
      return res.status;
    },
  };
}

let instance = 0;
/** A fresh module instance is a fresh service worker: in-memory state is gone, IndexedDB stays. */
async function startWorker() {
  const path = `./index.ts?worker=${++instance}`;
  await import(path);
}

const queued = async (): Promise<TelemetryEvent[]> =>
  (await pendingBatch(10_000)).map((i) => i.payload);
const typesOf = (events: TelemetryEvent[]) => events.map((e) => e.type);
const tab = (id: number, url: string, over: Partial<Tab> = {}): Tab => ({
  id,
  windowId: 1,
  url,
  title: "",
  active: true,
  incognito: false,
  ...over,
});
const commitDetails = (tabId: number, url: string, over: object = {}) => ({
  tabId,
  url,
  frameId: 0,
  documentLifecycle: "active",
  transitionType: "link",
  transitionQualifiers: [],
  ...over,
});

beforeEach(async () => {
  await resetDb();
  setSystemTime(T0);
});
afterEach(() => setSystemTime());

describe("service worker start", () => {
  test("a new browser run starts a session and adopts open tabs; a worker restart only reconciles", async () => {
    const b = fakeBrowser(
      [tab(1, "https://a.com/"), tab(2, "chrome://newtab/", { active: false })],
      1,
    );
    await startWorker();
    await b.settle();
    expect(typesOf(await queued())).toEqual(["session_start", "visit_start"]);
    expect((await queued())[1]).toMatchObject({ source: "observed", url: "https://a.com/" });
    expect(await b.fake.storage.session.get("run")).toEqual({ run: T0 });

    setSystemTime(T0 + 20_000);
    await startWorker();
    await b.settle();
    expect(typesOf(await queued())).toEqual(["session_start", "visit_start"]);
  });

  test("synced devices are collected by every installation without opting in", async () => {
    const b = fakeBrowser([], null);
    await startWorker();
    await b.settle();
    expect(b.alarms.get("synced")).toEqual({ periodInMinutes: 15, delayInMinutes: 1 });
    // A worker restart must not push the first collection back again.
    b.alarms.set("synced", { kept: true });
    await startWorker();
    await b.settle();
    expect(b.alarms.get("synced")).toEqual({ kept: true });
  });
});

describe("listener normalization", () => {
  test("only top-level, committed, non-incognito navigations create visits", async () => {
    const tabs = [tab(1, "https://a.com/"), tab(2, "https://private.com/", { incognito: true })];
    const b = fakeBrowser(tabs, 1);
    await startWorker();
    await b.settle();
    const nav = b.fake.webNavigation.onCommitted;
    nav.fire(commitDetails(1, "https://ads.com/frame", { frameId: 3 }));
    nav.fire(commitDetails(1, "https://pre.com/", { documentLifecycle: "prerender" }));
    nav.fire(commitDetails(-1, "https://background.com/"));
    nav.fire(commitDetails(2, "https://private.com/x"));
    nav.fire(commitDetails(77, "https://closed-already.com/"));
    nav.fire(
      commitDetails(1, "https://b.com/", {
        transitionType: "typed",
        transitionQualifiers: ["from_address_bar"],
      }),
    );
    b.fake.webNavigation.onHistoryStateUpdated.fire({
      ...commitDetails(1, "https://b.com/sub"),
      frameId: 2,
    });
    b.fake.webNavigation.onHistoryStateUpdated.fire(commitDetails(1, "https://b.com/spa"));
    await b.settle();
    const visits = (await queued()).flatMap((e) => (e.type === "visit_start" ? [e] : []));
    expect(visits.map((v) => [v.url, v.transition, v.qualifiers])).toEqual([
      ["https://a.com/", "restored", []],
      ["https://b.com/", "typed", ["from_address_bar"]],
      ["https://b.com/spa", "spa", []],
    ]);
  });

  test("focus moving to WINDOW_ID_NONE ends the foreground", async () => {
    const b = fakeBrowser([tab(1, "https://a.com/")], 1);
    await startWorker();
    await b.settle();
    setSystemTime(T0 + 10_000);
    b.fake.windows.onFocusChanged.fire(-1);
    await b.settle();
    const intervals = (await queued()).flatMap((e) => (e.type === "interval" ? [e] : []));
    expect(intervals).toMatchObject([{ state: "active", start: T0, end: T0 + 10_000 }]);
  });

  test("tabs.onUpdated reports favicons of non-incognito tabs", async () => {
    const tabs = [tab(1, "https://a.com/")];
    const b = fakeBrowser(tabs, 1);
    await startWorker();
    await b.settle();
    const [t] = tabs;
    if (!t) throw new Error("no tab");
    const icon = "https://a.com/favicon.ico";
    b.fake.tabs.onUpdated.fire(1, { favIconUrl: icon }, { ...t, incognito: true });
    b.fake.tabs.onUpdated.fire(1, { favIconUrl: icon }, t);
    await b.settle();
    const icons = (await queued()).flatMap((e) =>
      e.type === "visit_favicon" ? [e.favIconUrl] : [],
    );
    expect(icons).toEqual([icon]);
  });

  test("tabs.onUpdated reports titles of non-incognito tabs, ignoring other changes", async () => {
    const tabs = [tab(1, "https://a.com/")];
    const b = fakeBrowser(tabs, 1);
    await startWorker();
    await b.settle();
    const [t] = tabs;
    if (!t) throw new Error("no tab");
    b.fake.tabs.onUpdated.fire(1, { status: "complete" }, t);
    b.fake.tabs.onUpdated.fire(1, { title: "Hidden" }, { ...t, incognito: true });
    b.fake.tabs.onUpdated.fire(1, { title: "A" }, t);
    await b.settle();
    const titles = (await queued()).flatMap((e) => (e.type === "visit_title" ? [e.title] : []));
    expect(titles).toEqual(["A"]);
  });

  test("a heartbeat after a long silence closes the timeline at the last sign of life", async () => {
    const b = fakeBrowser([tab(1, "https://a.com/")], 1);
    await startWorker();
    await b.settle();
    setSystemTime(T0 + 10 * 60_000);
    b.fake.alarms.onAlarm.fire({ name: "heartbeat" });
    await b.settle();
    expect((await queued()).filter((e) => e.type === "gap")).toMatchObject([
      { cause: "sleep", start: T0, end: T0 + 10 * 60_000 },
    ]);
  });
});

describe("queue bound", () => {
  test("collection pauses at the bound and resumes below 90 % with a queue_full gap", async () => {
    const b = fakeBrowser([tab(1, "https://a.com/")], 1);
    await startWorker();
    await b.settle();
    await updateSettings({ maxQueueEvents: 4 });
    b.fake.webNavigation.onCommitted.fire(commitDetails(1, "https://b.com/"));
    const paused = await b.settle();
    expect(paused).toMatchObject({ trackingEnabled: false, pauseReason: "queue_full" });
    expect(b.badge.at(-1)).toBe("FULL");
    expect((await queued()).at(-1)).toMatchObject({ type: "visit_end", reason: "paused" });

    const items = await pendingBatch(10_000);
    await applyResults(
      items,
      items.map((i) => ({ eventId: i.eventId, status: "accepted" })),
      T0,
      0,
    );
    setSystemTime(T0 + 30_000);
    const resumed = await b.settle();
    expect(resumed).toMatchObject({ trackingEnabled: true, pauseReason: null });
    expect(b.badge.at(-1)).toBe("");
    expect(await queued()).toMatchObject([
      { type: "gap", cause: "queue_full", start: T0, end: T0 + 30_000 },
      { type: "visit_start", source: "observed" },
    ]);
  });
});

describe("messages", () => {
  test("messages from anything but the extension's own pages are ignored", async () => {
    const b = fakeBrowser([], null);
    await startWorker();
    await b.settle();
    const listener = b.fake.runtime.onMessage.listeners[0];
    if (!listener) throw new Error("no message listener");
    let answered = false;
    const respond = () => {
      answered = true;
    };
    expect(
      listener({ type: "syncNow" }, { id: "other-ext", url: `${EXT}popup.html` }, respond),
    ).toBe(false);
    expect(listener({ type: "syncNow" }, { id: "hbext", url: "https://evil.com/" }, respond)).toBe(
      false,
    );
    await Bun.sleep(1);
    expect(answered).toBe(false);
  });

  test("pausing from the popup ends visits and shows OFF", async () => {
    const b = fakeBrowser([tab(1, "https://a.com/")], 1);
    await startWorker();
    await b.settle();
    const res = await b.send({ type: "setTracking", enabled: false });
    expect(res).toMatchObject({
      ok: true,
      status: { trackingEnabled: false, pauseReason: "user" },
    });
    expect(b.badge.at(-1)).toBe("OFF");
  });

  test("excluding a host adds one local rule and ends its open visit", async () => {
    const b = fakeBrowser([tab(1, "https://a.com/")], 1);
    await startWorker();
    await b.settle();
    await b.send({ type: "excludeHost", host: "a.com" });
    await b.send({ type: "excludeHost", host: "a.com" });
    expect((await getSettings()).localRules.exclusions).toEqual([{ kind: "host", value: "a.com" }]);
    expect((await queued()).filter((e) => e.type === "visit_end")).toMatchObject([
      { reason: "excluded" },
    ]);
  });
});
