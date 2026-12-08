import { uuidv7 } from "@hb/shared/ids";
import type { WorkerRequest, WorkerResponse, WorkerStatus } from "../messages.ts";
import { appendFixture, commit, countByStatus, loadState } from "../store/db.ts";
import { loadSanitizer } from "../store/rules.ts";
import { getSettings, getStatus, updateSettings, updateStatus } from "../store/settings.ts";
import { backfillIcons } from "./icons.ts";
import { browserSocket, createLiveTransport } from "./live.ts";
import { collectSynced } from "./synced.ts";
import { flush, reportProfile } from "./sync.ts";
import {
  initialState,
  needsReconcile,
  reduce,
  type ChromeSnapshot,
  type IdleState,
  type Input,
  type ReduceEnv,
  type TrackerState,
} from "./tracker.ts";

const ALARM_HEARTBEAT = "heartbeat";
const ALARM_SYNC = "sync";
const ALARM_SYNCED = "synced";
const SYNCED_PERIOD_MIN = 15;
const ALARM_ICONS = "icons";
const ICONS_PERIOD_MIN = 360;
const FLUSH_THRESHOLD = 200;
/** storage.session is cleared on browser restart (and extension reload): its absence marks a new run. */
const RUN_MARKER = "run";

let state: TrackerState | null = null;
let chain: Promise<unknown> = Promise.resolve();
const live = createLiveTransport(browserSocket);

function localDay(ms: number) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

async function reduceEnv(now: number): Promise<ReduceEnv> {
  const [settings, sanitize] = await Promise.all([getSettings(), loadSanitizer()]);
  return {
    now,
    newId: () => uuidv7(now),
    sanitize,
    idleThresholdMs: settings.idleSeconds * 1000,
    dayOf: localDay,
  };
}

async function snapshot(): Promise<ChromeSnapshot> {
  const settings = await getSettings();
  const windows = await chrome.windows.getAll({ populate: true, windowTypes: ["normal", "popup"] });
  const focused = windows.find((w) => w.focused)?.id ?? null;
  const idle: IdleState = await chrome.idle.queryState(settings.idleSeconds);
  return {
    focusedWindowId: focused,
    idle,
    tabs: windows.flatMap((w) =>
      (w.tabs ?? []).flatMap((t) =>
        t.id === undefined || t.incognito
          ? []
          : [
              {
                id: t.id,
                windowId: w.id ?? -1,
                url: t.url ?? t.pendingUrl ?? "",
                title: t.title ?? "",
                active: t.active,
                favIconUrl: t.favIconUrl,
              },
            ],
      ),
    ),
  };
}

async function updateBadge(s: TrackerState) {
  const status = await getStatus();
  const [text, color] = !s.trackingEnabled
    ? [s.pauseReason === "queue_full" ? "FULL" : "OFF", "#c50f1f"]
    : status.connection === "disconnected"
      ? ["!", "#da3b01"]
      : ["", "#000000"];
  await chrome.action.setBadgeText({ text });
  await chrome.action.setBadgeBackgroundColor({ color });
}

/** Serializes every handler: one reducer step at a time, each committed atomically before the next. */
function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const run = chain.then(task);
  chain = run.catch(async (err: unknown) => {
    const message =
      err instanceof Error ? (err.stack ?? `${err.name}: ${err.message}`) : String(err);
    await updateStatus({ lastRuntimeError: message });
  });
  return run;
}

async function step(input: Input) {
  const now = Date.now();
  const env = await reduceEnv(now);
  let current = state ?? (await loadState()) ?? initialState(now, localDay(now));
  const events = [];
  if (input.kind !== "browserStart" && input.kind !== "reconcile" && needsReconcile(current, now)) {
    const r = reduce(current, { kind: "reconcile", snapshot: await snapshot() }, env);
    current = r.state;
    events.push(...r.events);
  }
  const r = reduce(current, input, env);
  events.push(...r.events);
  await commit(r.state, events, now);
  state = r.state;
  if ((await getSettings()).recordFixtures) await appendFixture({ at: now, input });
  return r.state;
}

/** Inputs that need Chrome state are built inside the chain, so they reflect the state when processed. */
function dispatch(input: Input | (() => Promise<Input | null>)) {
  return enqueue(async () => {
    const resolved = typeof input === "function" ? await input() : input;
    if (!resolved) return;
    const s = await step(resolved);
    const [pending, settings] = await Promise.all([countByStatus("pending"), getSettings()]);
    // At the bound, collection pauses instead of dropping anything.
    if (s.trackingEnabled && pending >= settings.maxQueueEvents) {
      await step({
        kind: "tracking",
        enabled: false,
        reason: "queue_full",
        snapshot: await snapshot(),
      });
    } else if (
      !s.trackingEnabled &&
      s.pauseReason === "queue_full" &&
      pending < settings.maxQueueEvents * 0.9
    ) {
      await step({
        kind: "tracking",
        enabled: true,
        reason: "queue_full",
        snapshot: await snapshot(),
      });
    }
    if (state && !state.trackingEnabled) await live.ensure(false);
    if (live.isLive()) void live.pump().catch(recordError);
    else if (pending >= FLUSH_THRESHOLD) void flushAndRefresh(false);
    if (state) await updateBadge(state);
  });
}

/** The live socket runs while collecting; a paused profile is left to the interval upload. */
function ensureLive() {
  return live.ensure(state?.trackingEnabled ?? true).catch(recordError);
}

let flushing: Promise<void> | null = null;

/** Runs outside the dispatch chain (network must not block tracking); one flush at a time. */
function flushAndRefresh(manual: boolean): Promise<void> {
  flushing ??= flush({ manual })
    .then(({ configChanged }) => (configChanged ? dispatch({ kind: "rulesChanged" }) : undefined))
    .finally(() => {
      flushing = null;
    });
  return flushing;
}

async function recordError(err: unknown) {
  await updateStatus({ lastError: err instanceof Error ? err.message : String(err) });
}

let backfilling: Promise<void> | null = null;

/** Outside the dispatch chain like the flush; one run at a time. */
function fillIcons(): Promise<void> {
  backfilling ??= loadSanitizer()
    .then(backfillIcons)
    .catch(recordError)
    .finally(() => {
      backfilling = null;
    });
  return backfilling;
}

async function ensureAlarms() {
  const settings = await getSettings();
  await chrome.alarms.create(ALARM_HEARTBEAT, { periodInMinutes: 1 });
  await chrome.alarms.create(ALARM_SYNC, {
    periodInMinutes: Math.max(0.5, settings.syncIntervalSec / 60),
  });
  if (!(await chrome.alarms.get(ALARM_SYNCED)))
    await chrome.alarms.create(ALARM_SYNCED, {
      periodInMinutes: SYNCED_PERIOD_MIN,
      delayInMinutes: 1,
    });
  // Created only once: re-creating on every worker start would keep pushing the first run back.
  if (!(await chrome.alarms.get(ALARM_ICONS)))
    await chrome.alarms.create(ALARM_ICONS, {
      periodInMinutes: ICONS_PERIOD_MIN,
      delayInMinutes: 2,
    });
  // Persistence of the detection interval across worker restarts is undocumented: set it every start.
  chrome.idle.setDetectionInterval(settings.idleSeconds);
}

async function workerStatus(): Promise<WorkerStatus> {
  const [status, settings, pending, failed] = await Promise.all([
    getStatus(),
    getSettings(),
    countByStatus("pending"),
    countByStatus("failed"),
  ]);
  const s = state ?? (await loadState());
  const today = s && s.today.day === localDay(Date.now()) ? s.today : { visits: 0, activeMs: 0 };
  return {
    ...status,
    trackingEnabled: s?.trackingEnabled ?? true,
    pauseReason: s?.pauseReason ?? null,
    pending,
    failed,
    queueBytesEstimate: (pending + failed) * 450,
    today: {
      visits: today.visits,
      activeMs: today.activeMs + (s?.open?.state === "active" ? Date.now() - s.open.start : 0),
    },
    serverUrl: settings.serverUrl,
    live: live.isLive(),
  };
}

async function handleMessage(msg: WorkerRequest): Promise<WorkerStatus> {
  switch (msg.type) {
    case "status":
      break;
    case "syncNow":
      await flushAndRefresh(true);
      await ensureLive();
      void fillIcons();
      break;
    case "setTracking":
      await dispatch(async () => ({
        kind: "tracking",
        enabled: msg.enabled,
        reason: "user",
        snapshot: await snapshot(),
      }));
      await ensureLive();
      await reportProfile(msg.enabled).catch(recordError);
      break;
    case "excludeHost": {
      const settings = await getSettings();
      const exists = settings.localRules.exclusions.some(
        (r) => r.kind === "host" && r.value === msg.host,
      );
      if (!exists) {
        await updateSettings({
          localRules: {
            ...settings.localRules,
            exclusions: [...settings.localRules.exclusions, { kind: "host", value: msg.host }],
          },
        });
      }
      await dispatch({ kind: "rulesChanged" });
      break;
    }
    case "settingsChanged":
      await ensureAlarms();
      if ((await getSettings()).apiKey)
        await reportProfile(state?.trackingEnabled ?? true).catch(recordError);
      await dispatch({ kind: "rulesChanged" });
      break;
    case "connected":
      await updateStatus({
        connection: "connected",
        lastError: null,
        backoffMs: 0,
        nextAttemptAt: null,
      });
      await reportProfile(state?.trackingEnabled ?? true);
      await ensureAlarms();
      await flushAndRefresh(true);
      // A new key or server address: the socket must authenticate again.
      await live.restart(state?.trackingEnabled ?? true).catch(recordError);
      void fillIcons();
      break;
  }
  return workerStatus();
}

// Listeners are registered synchronously at top level so events that wake the worker are delivered.
chrome.runtime.onInstalled.addListener((details) => {
  void ensureAlarms();
  if (details.reason === "install") void chrome.runtime.openOptionsPage();
});
chrome.runtime.onStartup.addListener(() => void ensureAlarms());

chrome.webNavigation.onCommitted.addListener((d) => {
  if (d.frameId !== 0 || d.documentLifecycle === "prerender" || d.tabId < 0) return;
  // The tab is looked up inside the chain so the commit stays ordered before later same-document updates.
  void dispatch(async () => {
    const tab = await chrome.tabs.get(d.tabId).then(
      (t) => t,
      () => null, // the tab closed before we looked: nothing to record
    );
    if (!tab || tab.incognito) return null;
    return {
      kind: "navCommitted",
      tabId: d.tabId,
      windowId: tab.windowId,
      url: d.url,
      transitionType: d.transitionType,
      qualifiers: d.transitionQualifiers,
    };
  });
});
chrome.webNavigation.onHistoryStateUpdated.addListener((d) => {
  if (d.frameId === 0 && d.documentLifecycle !== "prerender")
    void dispatch({ kind: "historyState", tabId: d.tabId, url: d.url });
});
chrome.webNavigation.onReferenceFragmentUpdated.addListener((d) => {
  if (d.frameId === 0 && d.documentLifecycle !== "prerender")
    void dispatch({ kind: "fragment", tabId: d.tabId, url: d.url });
});
chrome.webNavigation.onCreatedNavigationTarget.addListener((d) => {
  void dispatch({ kind: "createdNavTarget", sourceTabId: d.sourceTabId, tabId: d.tabId });
});
chrome.tabs.onActivated.addListener(
  (a) => void dispatch({ kind: "tabActivated", tabId: a.tabId, windowId: a.windowId }),
);
chrome.tabs.onRemoved.addListener(
  (tabId, info) =>
    void dispatch({ kind: "tabRemoved", tabId, windowClosing: info.isWindowClosing }),
);
chrome.tabs.onReplaced.addListener(
  (addedTabId, removedTabId) => void dispatch({ kind: "tabReplaced", addedTabId, removedTabId }),
);
chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
  if (change.title !== undefined && !tab.incognito)
    void dispatch({ kind: "title", tabId, title: change.title });
  if (change.favIconUrl !== undefined && tab.url !== undefined && !tab.incognito)
    void dispatch({ kind: "favicon", tabId, url: tab.url, favIconUrl: change.favIconUrl });
});
chrome.windows.onFocusChanged.addListener(
  (windowId) =>
    void dispatch({
      kind: "windowFocus",
      windowId: windowId === chrome.windows.WINDOW_ID_NONE ? null : windowId,
    }),
  { windowTypes: ["normal", "popup"] },
);
chrome.windows.onRemoved.addListener(
  (windowId) => void dispatch({ kind: "windowRemoved", windowId }),
);
chrome.idle.onStateChanged.addListener((s) => void dispatch({ kind: "idle", state: s }));
chrome.alarms.onAlarm.addListener((alarm) => {
  // Alarms also wake a terminated worker: each one reconnects the socket if it is down.
  if (alarm.name === ALARM_HEARTBEAT) {
    void dispatch({ kind: "heartbeat" });
    void ensureLive();
  } else if (alarm.name === ALARM_SYNC) {
    // Also while live: the upload is the safety net for anything the socket left behind (idempotent).
    void flushAndRefresh(false);
    void ensureLive();
  } else if (alarm.name === ALARM_SYNCED) {
    void reduceEnv(Date.now())
      .then((env) => collectSynced(env.sanitize, Date.now()))
      .catch(recordError);
  } else if (alarm.name === ALARM_ICONS) {
    void fillIcons();
  }
});
chrome.runtime.onMessage.addListener(
  (msg: WorkerRequest, sender, sendResponse: (r: WorkerResponse) => void) => {
    // Only our own pages (popup, options, history), never content in web tabs.
    if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL("")))
      return false;
    handleMessage(msg).then(
      (status) => sendResponse({ ok: true, status }),
      (err: unknown) =>
        sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }),
    );
    return true;
  },
);

// Cold start: a new browser run starts a session; a worker restart within a run only reconciles.
void ensureAlarms();
void dispatch(async () => {
  const marker = await chrome.storage.session.get(RUN_MARKER);
  const snap = await snapshot();
  if (marker[RUN_MARKER]) return { kind: "reconcile", snapshot: snap };
  await chrome.storage.session.set({ [RUN_MARKER]: Date.now() });
  return { kind: "browserStart", snapshot: snap };
}).then(ensureLive);
