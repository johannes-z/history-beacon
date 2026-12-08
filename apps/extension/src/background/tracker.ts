import {
  isFavIconUrl,
  type GapCause,
  type IntervalState,
  type TelemetryEvent,
  type Transition,
} from "@hb/shared/telemetry";
import type { SanitizeResult } from "@hb/shared/url";

export type IdleState = "active" | "idle" | "locked";

export type TabSnapshot = {
  id: number;
  windowId: number;
  url: string;
  title: string;
  active: boolean;
  favIconUrl?: string;
};
/** The real Chrome state, read by the adapter; used on startup and after gaps. */
export type ChromeSnapshot = {
  tabs: TabSnapshot[];
  focusedWindowId: number | null;
  idle: IdleState;
};

type TabEntry = { visitId: string | null; url: string | null; title: string; windowId: number };
type OpenInterval = { state: IntervalState; start: number; visitId: string | null };

export type TrackerState = {
  version: 1;
  sessionId: string | null;
  lastAliveAt: number;
  trackingEnabled: boolean;
  pausedAt: number | null;
  pauseReason: "user" | "queue_full" | null;
  tabs: Record<number, TabEntry>;
  activeTabByWindow: Record<number, number>;
  focusedWindowId: number | null;
  idle: IdleState;
  open: OpenInterval | null;
  /** Opener for tabs created from a link: the source tab's visit. */
  pendingOpener: Record<number, string>;
  today: { day: string; visits: number; activeMs: number };
};

export type Input =
  | { kind: "browserStart"; snapshot: ChromeSnapshot }
  | { kind: "reconcile"; snapshot: ChromeSnapshot }
  | {
      kind: "navCommitted";
      tabId: number;
      windowId: number;
      url: string;
      transitionType: string;
      qualifiers: string[];
    }
  | { kind: "historyState"; tabId: number; url: string }
  | { kind: "fragment"; tabId: number; url: string }
  | { kind: "tabActivated"; tabId: number; windowId: number }
  | { kind: "tabRemoved"; tabId: number; windowClosing: boolean }
  | { kind: "tabReplaced"; addedTabId: number; removedTabId: number }
  | { kind: "createdNavTarget"; sourceTabId: number; tabId: number }
  | { kind: "title"; tabId: number; title: string }
  | { kind: "favicon"; tabId: number; url: string; favIconUrl: string }
  | { kind: "windowFocus"; windowId: number | null }
  | { kind: "windowRemoved"; windowId: number }
  | { kind: "idle"; state: IdleState }
  | { kind: "heartbeat" }
  | { kind: "tracking"; enabled: boolean; reason: "user" | "queue_full"; snapshot: ChromeSnapshot }
  | { kind: "rulesChanged" };

export type ReduceEnv = {
  now: number;
  newId: () => string;
  sanitize: (url: string) => SanitizeResult;
  idleThresholdMs: number;
  dayOf: (ms: number) => string;
};

/** More silence than this between inputs means the machine slept (the heartbeat alarm runs every minute). */
export const GAP_THRESHOLD_MS = 150_000;
/** Long intervals are split so the server sees ongoing activity without waiting for a state change. */
const MAX_OPEN_INTERVAL_MS = 10 * 60_000;

const TRANSITIONS: Record<string, Transition> = {
  link: "link",
  typed: "typed",
  auto_bookmark: "auto_bookmark",
  auto_subframe: "auto_subframe",
  manual_subframe: "manual_subframe",
  generated: "generated",
  start_page: "auto_toplevel",
  auto_toplevel: "auto_toplevel",
  form_submit: "form_submit",
  reload: "reload",
  keyword: "keyword",
  keyword_generated: "keyword_generated",
};

export function mapTransition(type: string, qualifiers: readonly string[] = []): Transition {
  return qualifiers.includes("forward_back") ? "back_forward" : (TRANSITIONS[type] ?? "other");
}

export function initialState(now: number, day: string): TrackerState {
  return {
    version: 1,
    sessionId: null,
    lastAliveAt: now,
    trackingEnabled: true,
    pausedAt: null,
    pauseReason: null,
    tabs: {},
    activeTabByWindow: {},
    focusedWindowId: null,
    idle: "active",
    open: null,
    pendingOpener: {},
    today: { day, visits: 0, activeMs: 0 },
  };
}

export function needsReconcile(state: TrackerState, now: number): boolean {
  return now - state.lastAliveAt > GAP_THRESHOLD_MS;
}

export function reduce(
  prev: TrackerState,
  input: Input,
  env: ReduceEnv,
): { state: TrackerState; events: TelemetryEvent[] } {
  const s: TrackerState = structuredClone(prev);
  const events: TelemetryEvent[] = [];
  const { now } = env;

  const rollDay = (at: number) => {
    const day = env.dayOf(at);
    if (s.today.day !== day) s.today = { day, visits: 0, activeMs: 0 };
  };

  const closeInterval = (at: number) => {
    const open = s.open;
    s.open = null;
    if (!open) return;
    const end = Math.max(open.start, at);
    if (end === open.start) return;
    events.push({
      type: "interval",
      eventId: env.newId(),
      start: open.start,
      end,
      state: open.state,
      ...(open.visitId ? { visitId: open.visitId } : {}),
    });
    if (open.state === "active") {
      rollDay(end);
      s.today.activeMs += end - open.start;
    }
  };

  const gap = (start: number, end: number, cause: GapCause) => {
    if (end > start) events.push({ type: "gap", eventId: env.newId(), start, end, cause });
  };

  /** At most one open interval per profile: background tabs can never accumulate time. */
  const desired = (): { state: IntervalState; visitId: string | null } | null => {
    if (!s.trackingEnabled || !s.sessionId) return null;
    if (s.idle === "locked") return { state: "locked", visitId: null };
    if (s.focusedWindowId === null) return { state: "unfocused", visitId: null };
    const tabId = s.activeTabByWindow[s.focusedWindowId];
    const tab = tabId === undefined ? undefined : s.tabs[tabId];
    return { state: s.idle, visitId: tab?.visitId ?? null };
  };

  const retarget = (at: number) => {
    const want = desired();
    if (s.open && want && s.open.state === want.state && s.open.visitId === want.visitId) return;
    closeInterval(at);
    if (want) s.open = { ...want, start: at };
  };

  const endVisit = (
    tabId: number,
    at: number,
    reason: "navigated" | "tab_closed" | "window_closed" | "paused" | "excluded" | "recovered",
  ) => {
    const tab = s.tabs[tabId];
    if (!tab?.visitId) return;
    if (s.open?.visitId === tab.visitId) {
      closeInterval(at);
    }
    events.push({ type: "visit_end", eventId: env.newId(), visitId: tab.visitId, at, reason });
    tab.visitId = null;
    tab.url = null;
  };

  const startVisit = (
    tabId: number,
    windowId: number,
    rawUrl: string,
    title: string,
    transition: Transition,
    qualifiers: string[],
    source: "navigation" | "observed",
    opener: string | null,
  ): string | null => {
    const sanitized = env.sanitize(rawUrl);
    const tab = (s.tabs[tabId] ??= { visitId: null, url: null, title, windowId });
    tab.windowId = windowId;
    tab.title = title;
    if (!s.trackingEnabled || !s.sessionId) return null;
    if (!sanitized.ok) {
      // Excluded page: no visit is created and its time is attributed to no visit.
      endVisit(tabId, now, "excluded");
      return null;
    }
    const visitId = env.newId();
    tab.visitId = visitId;
    tab.url = sanitized.url;
    events.push({
      type: "visit_start",
      eventId: env.newId(),
      visitId,
      sessionId: s.sessionId,
      tabId,
      windowId,
      url: sanitized.url,
      ...(title ? { title: title.slice(0, 1024) } : {}),
      at: now,
      transition,
      qualifiers,
      source,
      ...(opener ? { openerVisitId: opener } : {}),
    });
    if (source === "navigation") {
      rollDay(now);
      s.today.visits += 1;
    }
    return visitId;
  };

  const reportFavicon = (visitId: string, favIconUrl: string | undefined) => {
    if (favIconUrl && isFavIconUrl(favIconUrl))
      events.push({ type: "visit_favicon", eventId: env.newId(), visitId, favIconUrl, at: now });
  };

  /** Brings tabs, focus and idle in line with the real Chrome state; unknown or changed tabs become observed visits. */
  const adopt = (snapshot: ChromeSnapshot, endAt: number) => {
    const seen = new Set(snapshot.tabs.map((t) => t.id));
    for (const id of Object.keys(s.tabs).map(Number)) {
      if (!seen.has(id)) {
        endVisit(id, endAt, "tab_closed");
        delete s.tabs[id];
      }
    }
    s.activeTabByWindow = {};
    for (const t of snapshot.tabs) {
      if (t.active) s.activeTabByWindow[t.windowId] = t.id;
      const known = s.tabs[t.id];
      const sanitized = env.sanitize(t.url);
      const sameUrl = known?.visitId && sanitized.ok && known.url === sanitized.url;
      if (sameUrl && known) {
        known.windowId = t.windowId;
        continue;
      }
      if (known?.visitId) endVisit(t.id, endAt, "navigated");
      const visitId = startVisit(
        t.id,
        t.windowId,
        t.url,
        t.title,
        "restored",
        [],
        "observed",
        null,
      );
      // Loaded tabs report no icon change, so the snapshot's icon is the only one they get.
      if (visitId) reportFavicon(visitId, t.favIconUrl);
    }
    s.focusedWindowId = snapshot.focusedWindowId;
    s.idle = snapshot.idle;
  };

  const tabOf = (tabId: number) => s.tabs[tabId];

  switch (input.kind) {
    case "browserStart": {
      // Whatever was open in the previous run ended at the last sign of life.
      const end = s.lastAliveAt;
      closeInterval(end);
      const hadOpenTabs = Object.values(s.tabs).some((t) => t.visitId);
      for (const id of Object.keys(s.tabs).map(Number)) endVisit(id, end, "recovered");
      if (s.sessionId) {
        events.push({
          type: "session_end",
          eventId: env.newId(),
          sessionId: s.sessionId,
          at: end,
          reason: hadOpenTabs ? "recovered" : "shutdown",
        });
      }
      // Browser exit and crash look the same to an extension: the last heartbeat period is unknown.
      if (hadOpenTabs) gap(end, Math.min(now, end + GAP_THRESHOLD_MS), "crash");
      s.tabs = {};
      s.pendingOpener = {};
      s.sessionId = env.newId();
      events.push({ type: "session_start", eventId: env.newId(), sessionId: s.sessionId, at: now });
      if (s.trackingEnabled) adopt(input.snapshot, now);
      else {
        s.focusedWindowId = input.snapshot.focusedWindowId;
        s.idle = input.snapshot.idle;
      }
      break;
    }
    case "reconcile": {
      const slept = needsReconcile(s, now);
      if (slept) {
        closeInterval(s.lastAliveAt);
        gap(s.lastAliveAt, now, "sleep");
      }
      if (!s.sessionId) {
        s.sessionId = env.newId();
        events.push({
          type: "session_start",
          eventId: env.newId(),
          sessionId: s.sessionId,
          at: now,
        });
      }
      if (s.trackingEnabled) adopt(input.snapshot, slept ? s.lastAliveAt : now);
      break;
    }
    case "navCommitted": {
      const prevVisit = tabOf(input.tabId)?.visitId ?? null;
      const transition = mapTransition(input.transitionType, input.qualifiers);
      const opener =
        s.pendingOpener[input.tabId] ??
        (transition === "link" || transition === "form_submit" ? prevVisit : null);
      delete s.pendingOpener[input.tabId];
      endVisit(input.tabId, now, "navigated");
      // A new document's title arrives later through tabs.onUpdated.
      startVisit(
        input.tabId,
        input.windowId,
        input.url,
        "",
        transition,
        input.qualifiers,
        "navigation",
        opener,
      );
      break;
    }
    case "historyState":
    case "fragment": {
      const tab = tabOf(input.tabId);
      if (!tab) break;
      const sanitized = env.sanitize(input.url);
      // Same-document changes that sanitize to the current URL (fragments, stripped params) are not new visits.
      if (sanitized.ok && sanitized.url === tab.url) break;
      if (!sanitized.ok && !tab.visitId) break;
      const prevVisit = tab.visitId;
      endVisit(input.tabId, now, "navigated");
      startVisit(
        input.tabId,
        tab.windowId,
        input.url,
        tab.title,
        input.kind === "fragment" ? "fragment" : "spa",
        [],
        "navigation",
        prevVisit,
      );
      break;
    }
    case "tabActivated":
      s.activeTabByWindow[input.windowId] = input.tabId;
      break;
    case "tabRemoved":
      endVisit(input.tabId, now, input.windowClosing ? "window_closed" : "tab_closed");
      delete s.tabs[input.tabId];
      delete s.pendingOpener[input.tabId];
      for (const [w, t] of Object.entries(s.activeTabByWindow))
        if (t === input.tabId) delete s.activeTabByWindow[Number(w)];
      break;
    case "tabReplaced": {
      // Discarded/prerendered tabs swap ids: the visit continues under the new id.
      const tab = s.tabs[input.removedTabId];
      if (tab) {
        s.tabs[input.addedTabId] = tab;
        delete s.tabs[input.removedTabId];
      }
      for (const [w, t] of Object.entries(s.activeTabByWindow)) {
        if (t === input.removedTabId) s.activeTabByWindow[Number(w)] = input.addedTabId;
      }
      break;
    }
    case "createdNavTarget": {
      const source = tabOf(input.sourceTabId)?.visitId;
      if (source) s.pendingOpener[input.tabId] = source;
      break;
    }
    case "title": {
      const tab = tabOf(input.tabId);
      if (!tab || tab.title === input.title) break;
      tab.title = input.title;
      if (tab.visitId && input.title) {
        events.push({
          type: "visit_title",
          eventId: env.newId(),
          visitId: tab.visitId,
          title: input.title.slice(0, 1024),
          at: now,
        });
      }
      break;
    }
    case "favicon": {
      const tab = tabOf(input.tabId);
      const page = env.sanitize(input.url);
      // An icon reported for another page than the tab's current visit isn't that visit's site icon.
      if (tab?.visitId && page.ok && page.url === tab.url)
        reportFavicon(tab.visitId, input.favIconUrl);
      break;
    }
    case "windowFocus":
      s.focusedWindowId = input.windowId;
      break;
    case "windowRemoved":
      delete s.activeTabByWindow[input.windowId];
      if (s.focusedWindowId === input.windowId) s.focusedWindowId = null;
      break;
    case "idle": {
      if (input.state === "idle" && s.idle === "active" && s.open?.state === "active") {
        // "idle" means no input for the threshold: the idle period started that long ago.
        const at = Math.max(s.open.start, now - env.idleThresholdMs);
        s.idle = "idle";
        retarget(at);
      }
      s.idle = input.state;
      break;
    }
    case "heartbeat":
      if (s.open && now - s.open.start >= MAX_OPEN_INTERVAL_MS) {
        const { state, visitId } = s.open;
        closeInterval(now);
        s.open = { state, visitId, start: now };
      }
      rollDay(now);
      break;
    case "tracking": {
      if (input.enabled === s.trackingEnabled) break;
      if (!input.enabled) {
        closeInterval(now);
        for (const id of Object.keys(s.tabs).map(Number)) endVisit(id, now, "paused");
        s.trackingEnabled = false;
        s.pausedAt = now;
        s.pauseReason = input.reason;
      } else {
        s.trackingEnabled = true;
        if (s.pausedAt !== null)
          gap(s.pausedAt, now, s.pauseReason === "queue_full" ? "queue_full" : "paused");
        s.pausedAt = null;
        s.pauseReason = null;
        adopt(input.snapshot, now);
      }
      break;
    }
    case "rulesChanged":
      // A new exclusion ends open visits it now matches.
      for (const [id, tab] of Object.entries(s.tabs)) {
        if (tab.visitId && tab.url && !env.sanitize(tab.url).ok)
          endVisit(Number(id), now, "excluded");
      }
      break;
  }

  retarget(now);
  s.lastAliveAt = now;
  return { state: s, events };
}
