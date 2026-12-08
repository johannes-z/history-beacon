import { describe, expect, test } from "bun:test";
import type { EventOf, TelemetryEvent } from "@hb/shared/telemetry";
import { DEFAULT_PRIVACY_RULES, sanitizeUrl, type PrivacyRules } from "@hb/shared/url";
import {
  GAP_THRESHOLD_MS,
  initialState,
  mapTransition,
  needsReconcile,
  reduce,
  type ChromeSnapshot,
  type IdleState,
  type Input,
  type ReduceEnv,
  type TabSnapshot,
  type TrackerState,
} from "./tracker.ts";

const T0 = Date.UTC(2026, 5, 1, 8, 0);
const S = 1000;
const MIN = 60 * S;

function sim(snapshot: ChromeSnapshot = { tabs: [], focusedWindowId: 1, idle: "active" }) {
  let n = 0;
  let state: TrackerState = initialState(T0, "2026-06-01");
  const events: TelemetryEvent[] = [];
  let now = T0;
  let rules = DEFAULT_PRIVACY_RULES;
  const apply = (input: Input, at = now) => {
    now = at;
    const r = reduce(state, input, {
      now,
      newId: () => `id${++n}`,
      sanitize: (u) => sanitizeUrl(u, rules),
      idleThresholdMs: 60 * S,
      dayOf: (ms) => new Date(ms).toISOString().slice(0, 10),
    });
    state = r.state;
    events.push(...r.events);
    return r.events;
  };
  apply({ kind: "browserStart", snapshot });
  return {
    apply,
    setRules(next: PrivacyRules) {
      rules = next;
    },
    get state() {
      return state;
    },
    events,
    intervals: () =>
      events.filter(
        (e): e is Extract<TelemetryEvent, { type: "interval" }> => e.type === "interval",
      ),
    visits: () =>
      events.filter(
        (e): e is Extract<TelemetryEvent, { type: "visit_start" }> => e.type === "visit_start",
      ),
    activeOf(visitId: string) {
      return this.intervals()
        .filter((i) => i.visitId === visitId && i.state === "active")
        .reduce((a, i) => a + i.end - i.start, 0);
    },
    nav(
      tabId: number,
      url: string,
      at: number,
      windowId = 1,
      transitionType = "link",
      qualifiers: string[] = [],
    ) {
      return apply({ kind: "navCommitted", tabId, windowId, url, transitionType, qualifiers }, at);
    },
  };
}

/** Σ active ≤ wall clock and intervals never overlap, for any input sequence. */
function assertInvariants(s: ReturnType<typeof sim>, from: number, to: number) {
  const iv = [...s.intervals()].sort((a, b) => a.start - b.start);
  for (let i = 1; i < iv.length; i++) expect(iv[i]!.start).toBeGreaterThanOrEqual(iv[i - 1]!.end);
  const active = iv.filter((i) => i.state === "active").reduce((a, i) => a + i.end - i.start, 0);
  expect(active).toBeLessThanOrEqual(to - from);
  for (const i of iv) expect(i.end).toBeGreaterThan(i.start);
}

const visitIdOf = (s: ReturnType<typeof sim>, url: string) =>
  s.visits().find((v) => v.url === url)?.visitId ?? "";

describe("tracker reducer", () => {
  test("switching tabs attributes active time only to the foreground tab", () => {
    const s = sim();
    s.nav(1, "https://a.com/", T0);
    s.apply({ kind: "tabActivated", tabId: 1, windowId: 1 }, T0);
    s.nav(2, "https://b.com/", T0 + 10 * S);
    s.apply({ kind: "tabActivated", tabId: 2, windowId: 1 }, T0 + 30 * S);
    s.apply({ kind: "tabActivated", tabId: 1, windowId: 1 }, T0 + 50 * S);
    s.apply({ kind: "heartbeat" }, T0 + 11 * MIN);
    expect(s.activeOf(visitIdOf(s, "https://a.com/"))).toBe(30 * S + 10 * MIN - 50 * S + 60 * S);
    expect(s.activeOf(visitIdOf(s, "https://b.com/"))).toBe(20 * S);
    assertInvariants(s, T0, T0 + 11 * MIN);
  });

  test("multiple windows: only the focused window's active tab counts; unfocused when the browser loses focus", () => {
    const s = sim();
    s.nav(1, "https://a.com/", T0, 1);
    s.apply({ kind: "tabActivated", tabId: 1, windowId: 1 }, T0);
    s.nav(2, "https://b.com/", T0, 2);
    s.apply({ kind: "tabActivated", tabId: 2, windowId: 2 }, T0);
    s.apply({ kind: "windowFocus", windowId: 2 }, T0 + 10 * S);
    s.apply({ kind: "windowFocus", windowId: null }, T0 + 25 * S);
    s.apply({ kind: "windowFocus", windowId: 1 }, T0 + 40 * S);
    s.apply({ kind: "heartbeat" }, T0 + 11 * MIN);
    expect(s.activeOf(visitIdOf(s, "https://b.com/"))).toBe(15 * S);
    expect(s.intervals().find((i) => i.state === "unfocused")).toMatchObject({
      start: T0 + 25 * S,
      end: T0 + 40 * S,
    });
    assertInvariants(s, T0, T0 + 11 * MIN);
  });

  test("idle is backdated by the threshold; locked ends the foreground", () => {
    const s = sim();
    s.nav(1, "https://a.com/", T0);
    s.apply({ kind: "tabActivated", tabId: 1, windowId: 1 }, T0);
    s.apply({ kind: "idle", state: "idle" }, T0 + 5 * MIN);
    s.apply({ kind: "idle", state: "locked" }, T0 + 8 * MIN);
    s.apply({ kind: "idle", state: "active" }, T0 + 9 * MIN);
    s.apply({ kind: "heartbeat" }, T0 + 20 * MIN);
    const id = visitIdOf(s, "https://a.com/");
    const by = (state: string) =>
      s
        .intervals()
        .filter((i) => i.state === state)
        .map((i) => [i.start - T0, i.end - T0]);
    expect(by("idle")).toEqual([[4 * MIN, 8 * MIN]]);
    expect(by("locked")).toEqual([[8 * MIN, 9 * MIN]]);
    expect(s.activeOf(id)).toBe(4 * MIN + 11 * MIN);
    assertInvariants(s, T0, T0 + 20 * MIN);
  });

  test("SPA pushState creates a visit; fragment churn and stripped params don't", () => {
    const s = sim();
    s.nav(1, "https://app.com/a", T0);
    s.apply({ kind: "historyState", tabId: 1, url: "https://app.com/a?utm_source=x" }, T0 + S);
    s.apply({ kind: "fragment", tabId: 1, url: "https://app.com/a#section" }, T0 + 2 * S);
    s.apply({ kind: "historyState", tabId: 1, url: "https://app.com/b" }, T0 + 3 * S);
    const visits = s.visits();
    expect(visits.map((v) => [v.url, v.transition])).toEqual([
      ["https://app.com/a", "link"],
      ["https://app.com/b", "spa"],
    ]);
    expect(visits[1]?.openerVisitId).toBe(visits[0]?.visitId);
  });

  test("back/forward is recorded from the forward_back qualifier", () => {
    const s = sim();
    s.nav(1, "https://a.com/1", T0);
    s.nav(1, "https://a.com/2", T0 + S);
    s.nav(1, "https://a.com/1", T0 + 2 * S, 1, "link", ["forward_back"]);
    expect(s.visits().map((v) => v.transition)).toEqual(["link", "link", "back_forward"]);
  });

  test("new tab opened from a link records its opener", () => {
    const s = sim();
    s.nav(1, "https://a.com/", T0);
    s.apply({ kind: "createdNavTarget", sourceTabId: 1, tabId: 2 }, T0 + S);
    s.nav(2, "https://b.com/", T0 + 2 * S, 1, "link");
    expect(s.visits()[1]?.openerVisitId).toBe(s.visits()[0]?.visitId);
  });

  test("tab replaced (discard / prerender swap) keeps the visit and its foreground", () => {
    const s = sim();
    s.nav(1, "https://a.com/", T0);
    s.apply({ kind: "tabActivated", tabId: 1, windowId: 1 }, T0);
    s.apply({ kind: "tabReplaced", addedTabId: 9, removedTabId: 1 }, T0 + 10 * S);
    s.apply({ kind: "title", tabId: 9, title: "A" }, T0 + 11 * S);
    s.apply({ kind: "tabRemoved", tabId: 9, windowClosing: false }, T0 + 20 * S);
    expect(s.visits().length).toBe(1);
    expect(s.events.find((e) => e.type === "visit_title")).toMatchObject({
      visitId: visitIdOf(s, "https://a.com/"),
    });
    expect(s.activeOf(visitIdOf(s, "https://a.com/"))).toBe(20 * S);
  });

  test("excluded pages create no visit and no attributed time", () => {
    const s = sim();
    s.nav(1, "https://a.com/", T0);
    s.apply({ kind: "tabActivated", tabId: 1, windowId: 1 }, T0);
    s.nav(1, "http://localhost:3000/", T0 + 10 * S);
    s.apply({ kind: "heartbeat" }, T0 + 60 * S);
    expect(s.visits().length).toBe(1);
    expect(s.events.find((e) => e.type === "visit_end")).toMatchObject({
      reason: "navigated",
      at: T0 + 10 * S,
    });
    expect(s.activeOf(visitIdOf(s, "https://a.com/"))).toBe(10 * S);
    expect(s.state.open).toMatchObject({ visitId: null, state: "active" });
  });

  test("sleep (clock jump) closes the interval at the last heartbeat and records a gap", () => {
    const s = sim();
    s.nav(1, "https://a.com/", T0);
    s.apply({ kind: "tabActivated", tabId: 1, windowId: 1 }, T0);
    s.apply({ kind: "heartbeat" }, T0 + MIN);
    const wake = T0 + 3 * 60 * MIN;
    s.apply(
      {
        kind: "reconcile",
        snapshot: {
          tabs: [{ id: 1, windowId: 1, url: "https://a.com/", title: "", active: true }],
          focusedWindowId: 1,
          idle: "active",
        },
      },
      wake,
    );
    s.apply({ kind: "tabRemoved", tabId: 1, windowClosing: false }, wake + MIN);
    expect(s.events.find((e) => e.type === "gap")).toMatchObject({
      cause: "sleep",
      start: T0 + MIN,
      end: wake,
    });
    expect(s.activeOf(visitIdOf(s, "https://a.com/"))).toBe(2 * MIN);
    expect(s.visits().length).toBe(1);
    assertInvariants(s, T0, wake + MIN);
  });

  test("browser crash: restart closes everything at lastAliveAt and adopts open tabs as observed", () => {
    const s = sim();
    s.nav(1, "https://a.com/", T0);
    s.apply({ kind: "tabActivated", tabId: 1, windowId: 1 }, T0);
    s.apply({ kind: "heartbeat" }, T0 + MIN);
    const restart = T0 + 30 * MIN;
    s.apply(
      {
        kind: "browserStart",
        snapshot: {
          tabs: [{ id: 5, windowId: 3, url: "https://a.com/", title: "A", active: true }],
          focusedWindowId: 3,
          idle: "active",
        },
      },
      restart,
    );
    const end = s.events.find((e) => e.type === "visit_end");
    expect(end).toMatchObject({ reason: "recovered", at: T0 + MIN });
    expect(s.events.filter((e) => e.type === "session_end")[0]).toMatchObject({
      reason: "recovered",
      at: T0 + MIN,
    });
    expect(s.events.find((e) => e.type === "gap")).toMatchObject({
      cause: "crash",
      start: T0 + MIN,
    });
    expect(s.visits().at(-1)).toMatchObject({
      source: "observed",
      transition: "restored",
      tabId: 5,
    });
    expect(s.state.open).toMatchObject({ state: "active", start: restart });
    assertInvariants(s, T0, restart);
  });

  test("service worker restart (reconcile without a gap) keeps visits: no loss, no duplicate", () => {
    const s = sim();
    s.nav(1, "https://a.com/", T0);
    s.apply({ kind: "tabActivated", tabId: 1, windowId: 1 }, T0);
    s.apply(
      {
        kind: "reconcile",
        snapshot: {
          tabs: [{ id: 1, windowId: 1, url: "https://a.com/", title: "", active: true }],
          focusedWindowId: 1,
          idle: "active",
        },
      },
      T0 + 40 * S,
    );
    s.apply({ kind: "tabRemoved", tabId: 1, windowClosing: false }, T0 + 90 * S);
    expect(s.visits().length).toBe(1);
    expect(s.activeOf(visitIdOf(s, "https://a.com/"))).toBe(90 * S);
  });

  test("duplicated and missing inputs never inflate active time", () => {
    const s = sim();
    s.nav(1, "https://a.com/", T0);
    for (let i = 0; i < 5; i++)
      s.apply({ kind: "tabActivated", tabId: 1, windowId: 1 }, T0 + i * S);
    for (let i = 0; i < 5; i++) s.apply({ kind: "windowFocus", windowId: 1 }, T0 + 10 * S);
    s.apply({ kind: "tabActivated", tabId: 77, windowId: 1 }, T0 + 20 * S); // tab never seen
    s.apply({ kind: "tabRemoved", tabId: 77, windowClosing: false }, T0 + 30 * S);
    s.apply({ kind: "idle", state: "active" }, T0 + 40 * S);
    s.apply({ kind: "heartbeat" }, T0 + 2 * MIN);
    s.apply({ kind: "heartbeat" }, T0 + 2 * MIN);
    assertInvariants(s, T0, T0 + 2 * MIN);
    expect(s.activeOf(visitIdOf(s, "https://a.com/"))).toBe(20 * S);
  });

  test("pausing ends visits and resuming records a gap and observed visits", () => {
    const s = sim();
    s.nav(1, "https://a.com/", T0);
    s.apply({ kind: "tabActivated", tabId: 1, windowId: 1 }, T0);
    const snap: ChromeSnapshot = {
      tabs: [{ id: 1, windowId: 1, url: "https://a.com/", title: "", active: true }],
      focusedWindowId: 1,
      idle: "active",
    };
    s.apply({ kind: "tracking", enabled: false, reason: "user", snapshot: snap }, T0 + MIN);
    s.nav(1, "https://secret.com/", T0 + 2 * MIN);
    s.apply({ kind: "tracking", enabled: true, reason: "user", snapshot: snap }, T0 + 5 * MIN);
    expect(s.visits().map((v) => v.url)).toEqual(["https://a.com/", "https://a.com/"]);
    expect(s.events.find((e) => e.type === "gap")).toMatchObject({
      cause: "paused",
      start: T0 + MIN,
      end: T0 + 5 * MIN,
    });
    expect(s.intervals().every((i) => i.end <= T0 + MIN || i.start >= T0 + 5 * MIN)).toBe(true);
  });

  test("long intervals are split on heartbeats", () => {
    const s = sim();
    s.nav(1, "https://a.com/", T0);
    s.apply({ kind: "tabActivated", tabId: 1, windowId: 1 }, T0);
    for (let m = 1; m <= 25; m++) s.apply({ kind: "heartbeat" }, T0 + m * MIN);
    expect(s.intervals().map((i) => (i.end - i.start) / MIN)).toEqual([10, 10]);
    expect(s.state.today.activeMs).toBe(20 * MIN);
  });

  test("today's counters count navigations, not observed visits", () => {
    const s = sim({
      tabs: [{ id: 1, windowId: 1, url: "https://a.com/", title: "", active: true }],
      focusedWindowId: 1,
      idle: "active",
    });
    s.nav(1, "https://b.com/", T0 + S);
    expect(s.state.today.visits).toBe(1);
  });
});

const tab = (id: number, url: string, active = true, windowId = 1): TabSnapshot => ({
  id,
  windowId,
  url,
  title: "",
  active,
});
const snapOf = (
  tabs: TabSnapshot[],
  focusedWindowId: number | null = 1,
  idle: IdleState = "active",
): ChromeSnapshot => ({ tabs, focusedWindowId, idle });
const ofType = <T extends TelemetryEvent["type"]>(events: TelemetryEvent[], type: T) =>
  events.filter((e): e is EventOf<T> => e.type === type);
const rows = (s: ReturnType<typeof sim>) =>
  s.intervals().map((i) => [i.start - T0, i.end - T0, i.state]);

function envAt(now: number, rules: PrivacyRules, newId: () => string): ReduceEnv {
  return {
    now,
    newId,
    sanitize: (u) => sanitizeUrl(u, rules),
    idleThresholdMs: 60 * S,
    dayOf: (ms) => new Date(ms).toISOString().slice(0, 10),
  };
}

describe("tracker reducer: inputs", () => {
  test("Chrome transitions are mapped; forward_back wins; unknown types become other", () => {
    expect(mapTransition("typed")).toBe("typed");
    expect(mapTransition("start_page")).toBe("auto_toplevel");
    expect(mapTransition("typed", ["forward_back", "from_address_bar"])).toBe("back_forward");
    expect(mapTransition("something_new")).toBe("other");
  });

  test("same-document updates of a tab without a committed navigation are ignored", () => {
    const s = sim();
    const before = s.events.length;
    s.apply({ kind: "historyState", tabId: 5, url: "https://a.com/x" }, T0 + S);
    s.apply({ kind: "fragment", tabId: 5, url: "https://a.com/#y" }, T0 + 2 * S);
    expect(s.events.length).toBe(before);
  });

  test("an SPA navigation to an excluded route ends the visit without starting one", () => {
    const s = sim();
    s.nav(1, "https://app.com/home", T0);
    s.apply({ kind: "historyState", tabId: 1, url: "https://app.com/login" }, T0 + 5 * S);
    s.apply({ kind: "historyState", tabId: 1, url: "https://app.com/login?step=2" }, T0 + 6 * S);
    expect(s.visits().map((v) => v.url)).toEqual(["https://app.com/home"]);
    expect(ofType(s.events, "visit_end")).toMatchObject([{ reason: "navigated", at: T0 + 5 * S }]);
  });

  test("fragment changes become visits only when the rules keep fragments", () => {
    const s = sim();
    s.setRules({ ...DEFAULT_PRIVACY_RULES, keepFragment: true });
    s.nav(1, "https://docs.com/p", T0);
    s.apply({ kind: "fragment", tabId: 1, url: "https://docs.com/p#install" }, T0 + S);
    s.apply({ kind: "fragment", tabId: 1, url: "https://docs.com/p#install" }, T0 + 2 * S);
    const visits = s.visits();
    expect(visits.map((v) => [v.url, v.transition])).toEqual([
      ["https://docs.com/p", "link"],
      ["https://docs.com/p#install", "fragment"],
    ]);
    expect(visits[1]?.openerVisitId).toBe(visits[0]?.visitId);
  });

  test("closing a window ends its visits as window_closed and leaves the profile unfocused", () => {
    const s = sim();
    s.nav(1, "https://a.com/", T0);
    s.apply({ kind: "tabActivated", tabId: 1, windowId: 1 }, T0);
    s.apply({ kind: "tabRemoved", tabId: 1, windowClosing: true }, T0 + 10 * S);
    s.apply({ kind: "windowRemoved", windowId: 1 }, T0 + 10 * S);
    expect(ofType(s.events, "visit_end")).toMatchObject([
      { reason: "window_closed", at: T0 + 10 * S },
    ]);
    expect(s.activeOf(visitIdOf(s, "https://a.com/"))).toBe(10 * S);
    expect(s.state.open).toMatchObject({ state: "unfocused", visitId: null, start: T0 + 10 * S });
  });

  test("a discarded background tab keeps its visit under the new id and gains no time until activated", () => {
    const s = sim();
    s.nav(1, "https://a.com/", T0);
    s.nav(2, "https://b.com/", T0);
    s.apply({ kind: "tabActivated", tabId: 1, windowId: 1 }, T0);
    s.apply({ kind: "tabReplaced", addedTabId: 9, removedTabId: 2 }, T0 + 10 * S);
    s.apply({ kind: "tabActivated", tabId: 9, windowId: 1 }, T0 + 20 * S);
    s.apply({ kind: "tabRemoved", tabId: 9, windowClosing: false }, T0 + 30 * S);
    const b = visitIdOf(s, "https://b.com/");
    expect(s.visits().length).toBe(2);
    expect(s.activeOf(b)).toBe(10 * S);
    expect(s.activeOf(visitIdOf(s, "https://a.com/"))).toBe(20 * S);
    expect(ofType(s.events, "visit_end")).toMatchObject([{ visitId: b, reason: "tab_closed" }]);
  });

  test("opener: a new tab takes its source tab's visit; later only links and forms use the tab's previous visit", () => {
    const s = sim();
    s.nav(1, "https://a.com/", T0);
    s.apply({ kind: "createdNavTarget", sourceTabId: 1, tabId: 2 }, T0 + S);
    s.nav(2, "https://b.com/", T0 + 2 * S, 1, "typed");
    s.nav(2, "https://c.com/", T0 + 3 * S, 1, "form_submit");
    s.nav(2, "https://d.com/", T0 + 4 * S, 1, "typed");
    s.apply({ kind: "createdNavTarget", sourceTabId: 99, tabId: 3 }, T0 + 5 * S);
    s.nav(3, "https://e.com/", T0 + 6 * S, 1, "link");
    const id = (url: string) => visitIdOf(s, url);
    expect(s.visits().map((v) => v.openerVisitId)).toEqual([
      undefined,
      id("https://a.com/"),
      id("https://b.com/"),
      undefined,
      undefined,
    ]);
  });

  test("titles: only changes on a tracked visit emit visit_title, truncated to 1024 characters", () => {
    const s = sim();
    s.apply({ kind: "title", tabId: 4, title: "Unknown tab" }, T0);
    s.nav(1, "https://a.com/", T0);
    s.apply({ kind: "title", tabId: 1, title: "A" }, T0 + S);
    s.apply({ kind: "title", tabId: 1, title: "A" }, T0 + 2 * S);
    s.apply({ kind: "title", tabId: 1, title: "" }, T0 + 3 * S);
    s.apply({ kind: "title", tabId: 1, title: "x".repeat(2000) }, T0 + 4 * S);
    s.nav(1, "http://localhost/", T0 + 5 * S);
    s.apply({ kind: "title", tabId: 1, title: "Local" }, T0 + 6 * S);
    const titles = ofType(s.events, "visit_title");
    expect(titles.map((t) => [t.title.length, t.at])).toEqual([
      [1, T0 + S],
      [1024, T0 + 4 * S],
    ]);
    expect(titles.every((t) => t.visitId === visitIdOf(s, "https://a.com/"))).toBe(true);
  });

  test("favicons: reported for the tab's current page only, and only http(s) or data:image", () => {
    const s = sim();
    const icon = (tabId: number, url: string, favIconUrl: string, at: number) =>
      s.apply({ kind: "favicon", tabId, url, favIconUrl }, at);
    icon(4, "https://unknown.com/", "https://unknown.com/favicon.ico", T0);
    s.nav(1, "https://a.com/?utm_source=x", T0);
    icon(1, "https://a.com/?utm_source=x", "https://a.com/favicon.ico", T0 + S);
    icon(1, "https://b.com/", "https://b.com/favicon.ico", T0 + 2 * S);
    icon(1, "https://a.com/", "chrome://favicon/https://a.com/", T0 + 3 * S);
    icon(1, "https://a.com/", `data:image/png;base64,${"A".repeat(3000)}`, T0 + 4 * S);
    icon(1, "https://a.com/", "data:image/svg+xml,<svg/>", T0 + 5 * S);
    s.nav(1, "http://localhost/", T0 + 6 * S);
    icon(1, "http://localhost/", "http://localhost/favicon.ico", T0 + 7 * S);
    expect(ofType(s.events, "visit_favicon").map((e) => [e.visitId, e.favIconUrl, e.at])).toEqual([
      [visitIdOf(s, "https://a.com/"), "https://a.com/favicon.ico", T0 + S],
      [visitIdOf(s, "https://a.com/"), "data:image/svg+xml,<svg/>", T0 + 5 * S],
    ]);
  });

  test("tabs already open at browser start report their current icon", () => {
    const tab = (id: number, url: string, favIconUrl?: string): TabSnapshot => ({
      id,
      windowId: 1,
      url,
      title: url,
      active: id === 1,
      ...(favIconUrl ? { favIconUrl } : {}),
    });
    const s = sim({
      tabs: [
        tab(1, "https://a.com/", "https://a.com/icon.png"),
        tab(2, "https://b.com/"),
        tab(3, "https://c.com/", "chrome://theme/IDR_EXTENSIONS_FAVICON"),
      ],
      focusedWindowId: 1,
      idle: "active",
    });
    expect(ofType(s.events, "visit_favicon").map((e) => [e.visitId, e.favIconUrl])).toEqual([
      [visitIdOf(s, "https://a.com/"), "https://a.com/icon.png"],
    ]);
  });

  test("focus on a window without a known active tab counts foreground time to no visit", () => {
    const s = sim();
    s.nav(1, "https://a.com/", T0, 1);
    s.apply({ kind: "tabActivated", tabId: 1, windowId: 1 }, T0);
    s.apply({ kind: "windowFocus", windowId: 2 }, T0 + 10 * S);
    s.apply({ kind: "windowFocus", windowId: 1 }, T0 + 20 * S);
    s.apply({ kind: "windowRemoved", windowId: 1 }, T0 + 30 * S);
    const a = visitIdOf(s, "https://a.com/");
    expect(s.intervals().map((i) => [i.start - T0, i.end - T0, i.visitId ?? null])).toEqual([
      [0, 10 * S, a],
      [10 * S, 20 * S, null],
      [20 * S, 30 * S, a],
    ]);
    expect(s.state.open).toMatchObject({ state: "unfocused", start: T0 + 30 * S });
  });

  test("idle is backdated no further than the start of the current interval", () => {
    const s = sim();
    s.nav(1, "https://a.com/", T0);
    s.apply({ kind: "tabActivated", tabId: 1, windowId: 1 }, T0);
    s.apply({ kind: "windowFocus", windowId: null }, T0 + 10 * S);
    s.apply({ kind: "windowFocus", windowId: 1 }, T0 + 30 * S);
    s.apply({ kind: "idle", state: "idle" }, T0 + 60 * S);
    s.apply({ kind: "idle", state: "active" }, T0 + 100 * S);
    expect(rows(s)).toEqual([
      [0, 10 * S, "active"],
      [10 * S, 30 * S, "unfocused"],
      [30 * S, 100 * S, "idle"],
    ]);
  });

  test("idle while unfocused is not backdated and applies once a window gains focus", () => {
    const s = sim();
    s.nav(1, "https://a.com/", T0);
    s.apply({ kind: "tabActivated", tabId: 1, windowId: 1 }, T0);
    s.apply({ kind: "windowFocus", windowId: null }, T0 + 10 * S);
    s.apply({ kind: "idle", state: "idle" }, T0 + 20 * S);
    s.apply({ kind: "windowFocus", windowId: 1 }, T0 + 30 * S);
    s.apply({ kind: "idle", state: "active" }, T0 + 50 * S);
    expect(rows(s)).toEqual([
      [0, 10 * S, "active"],
      [10 * S, 30 * S, "unfocused"],
      [30 * S, 50 * S, "idle"],
    ]);
  });

  test("locked ends the foreground immediately and takes precedence over focus changes", () => {
    const s = sim();
    s.nav(1, "https://a.com/", T0);
    s.apply({ kind: "tabActivated", tabId: 1, windowId: 1 }, T0);
    s.apply({ kind: "idle", state: "locked" }, T0 + 5 * MIN);
    s.apply({ kind: "windowFocus", windowId: null }, T0 + 6 * MIN);
    s.apply({ kind: "idle", state: "active" }, T0 + 7 * MIN);
    expect(rows(s)).toEqual([
      [0, 5 * MIN, "active"],
      [5 * MIN, 7 * MIN, "locked"],
    ]);
    expect(s.state.open).toMatchObject({ state: "unfocused", start: T0 + 7 * MIN });
  });

  test("more than 2.5 minutes of silence means the machine slept", () => {
    const s = initialState(T0, "2026-06-01");
    expect(GAP_THRESHOLD_MS).toBe(150_000);
    expect(needsReconcile(s, T0 + GAP_THRESHOLD_MS)).toBe(false);
    expect(needsReconcile(s, T0 + GAP_THRESHOLD_MS + 1)).toBe(true);
  });

  test("waking from sleep ends tabs closed or changed meanwhile at the last sign of life", () => {
    const s = sim();
    s.nav(1, "https://a.com/", T0);
    s.nav(2, "https://b.com/", T0);
    s.apply({ kind: "tabActivated", tabId: 1, windowId: 1 }, T0);
    s.apply({ kind: "heartbeat" }, T0 + MIN);
    const wake = T0 + 60 * MIN;
    s.apply(
      {
        kind: "reconcile",
        snapshot: snapOf([tab(2, "https://c.com/"), tab(3, "https://d.com/", false)]),
      },
      wake,
    );
    expect(ofType(s.events, "visit_end").map((e) => [e.visitId, e.reason, e.at])).toEqual([
      [visitIdOf(s, "https://a.com/"), "tab_closed", T0 + MIN],
      [visitIdOf(s, "https://b.com/"), "navigated", T0 + MIN],
    ]);
    expect(s.visits().slice(2)).toMatchObject([
      { url: "https://c.com/", source: "observed", at: wake },
      { url: "https://d.com/", source: "observed", at: wake },
    ]);
    expect(ofType(s.events, "gap")).toMatchObject([{ cause: "sleep", start: T0 + MIN, end: wake }]);
    expect(s.state.open).toMatchObject({
      state: "active",
      start: wake,
      visitId: visitIdOf(s, "https://c.com/"),
    });
  });

  test("a worker cold start without a session starts one and adopts the open tabs", () => {
    let n = 0;
    const r = reduce(
      initialState(T0, "2026-06-01"),
      { kind: "reconcile", snapshot: snapOf([tab(4, "https://a.com/")]) },
      envAt(T0 + S, DEFAULT_PRIVACY_RULES, () => `id${++n}`),
    );
    expect(r.events.map((e) => e.type)).toEqual(["session_start", "visit_start"]);
    expect(r.events[1]).toMatchObject({ source: "observed", tabId: 4 });
    expect(r.state.open).toMatchObject({ state: "active", start: T0 + S });
  });

  test("the first start of an installation emits no session_end", () => {
    expect(ofType(sim().events, "session_end")).toEqual([]);
  });

  test("a restart without open visits ends the session as shutdown without a crash gap", () => {
    const s = sim();
    s.apply({ kind: "browserStart", snapshot: snapOf([]) }, T0 + 60 * MIN);
    expect(ofType(s.events, "session_end")).toMatchObject([{ reason: "shutdown", at: T0 }]);
    expect(ofType(s.events, "gap")).toEqual([]);
    expect(ofType(s.events, "session_start").length).toBe(2);
  });

  test("the crash gap covers at most the heartbeat threshold after the last sign of life", () => {
    for (const downtime of [MIN, 30 * MIN]) {
      const s = sim(snapOf([tab(1, "https://a.com/")]));
      s.apply({ kind: "browserStart", snapshot: snapOf([]) }, T0 + downtime);
      expect(ofType(s.events, "gap")).toMatchObject([
        { cause: "crash", start: T0, end: T0 + Math.min(downtime, GAP_THRESHOLD_MS) },
      ]);
    }
  });

  test("a start while paused opens a session without visits or intervals", () => {
    const s = sim(snapOf([tab(1, "https://a.com/")]));
    s.apply({ kind: "tracking", enabled: false, reason: "user", snapshot: snapOf([]) }, T0 + MIN);
    const restart = T0 + 10 * MIN;
    s.apply({ kind: "browserStart", snapshot: snapOf([tab(1, "https://b.com/")]) }, restart);
    s.apply({ kind: "heartbeat" }, restart + MIN);
    expect(s.visits().map((v) => v.url)).toEqual(["https://a.com/"]);
    expect(s.state.open).toBeNull();
    expect(ofType(s.events, "session_start").length).toBe(2);
    s.apply(
      {
        kind: "tracking",
        enabled: true,
        reason: "user",
        snapshot: snapOf([tab(1, "https://b.com/")]),
      },
      restart + 2 * MIN,
    );
    expect(s.visits().at(-1)).toMatchObject({ url: "https://b.com/", source: "observed" });
    expect(ofType(s.events, "gap")).toMatchObject([
      { cause: "paused", start: T0 + MIN, end: restart + 2 * MIN },
    ]);
  });

  test("setting tracking to its current value changes nothing", () => {
    const s = sim(snapOf([tab(1, "https://a.com/")]));
    const events = s.apply(
      { kind: "tracking", enabled: true, reason: "user", snapshot: snapOf([]) },
      T0 + S,
    );
    expect(events).toEqual([]);
  });

  test("a queue-full pause records nothing until resumed, then a queue_full gap", () => {
    const s = sim(snapOf([tab(1, "https://a.com/")]));
    s.apply(
      { kind: "tracking", enabled: false, reason: "queue_full", snapshot: snapOf([]) },
      T0 + MIN,
    );
    expect(s.state.pauseReason).toBe("queue_full");
    expect(ofType(s.events, "visit_end")).toMatchObject([{ reason: "paused", at: T0 + MIN }]);
    const whilePaused = [
      s.nav(1, "https://b.com/", T0 + 2 * MIN),
      s.apply({ kind: "title", tabId: 1, title: "B" }, T0 + 3 * MIN),
      s.apply({ kind: "historyState", tabId: 1, url: "https://b.com/x" }, T0 + 4 * MIN),
      s.apply({ kind: "idle", state: "idle" }, T0 + 5 * MIN),
      s.apply({ kind: "heartbeat" }, T0 + 6 * MIN),
    ];
    expect(whilePaused.flat()).toEqual([]);
    s.apply(
      {
        kind: "tracking",
        enabled: true,
        reason: "queue_full",
        snapshot: snapOf([tab(1, "https://b.com/x")]),
      },
      T0 + 7 * MIN,
    );
    expect(ofType(s.events, "gap")).toMatchObject([
      { cause: "queue_full", start: T0 + MIN, end: T0 + 7 * MIN },
    ]);
    expect(s.state.pauseReason).toBeNull();
    expect(s.visits().at(-1)).toMatchObject({ url: "https://b.com/x", source: "observed" });
  });

  test("a new exclusion ends the open visits it matches and keeps the others", () => {
    const s = sim();
    s.nav(1, "https://a.com/", T0);
    s.nav(2, "https://b.com/", T0);
    s.apply({ kind: "tabActivated", tabId: 1, windowId: 1 }, T0);
    s.setRules({ ...DEFAULT_PRIVACY_RULES, exclusions: [{ kind: "host", value: "a.com" }] });
    s.apply({ kind: "rulesChanged" }, T0 + 10 * S);
    s.apply({ kind: "title", tabId: 1, title: "A" }, T0 + 11 * S);
    s.nav(1, "https://a.com/next", T0 + 12 * S);
    const a = visitIdOf(s, "https://a.com/");
    expect(ofType(s.events, "visit_end")).toMatchObject([
      { visitId: a, reason: "excluded", at: T0 + 10 * S },
    ]);
    expect(ofType(s.events, "visit_title")).toEqual([]);
    expect(s.visits().map((v) => v.url)).toEqual(["https://a.com/", "https://b.com/"]);
    expect(s.activeOf(a)).toBe(10 * S);
    expect(s.state.open).toMatchObject({ state: "active", visitId: null });
  });

  test("today's counters start over on a new day", () => {
    const s = sim();
    s.nav(1, "https://a.com/", Date.UTC(2026, 5, 1, 23, 59));
    s.nav(1, "https://b.com/", Date.UTC(2026, 5, 2, 0, 1));
    expect(s.state.today).toMatchObject({ day: "2026-06-02", visits: 1 });
  });
});

/** Deterministic PRNG (mulberry32), so a failing sequence can be replayed from its seed. */
function prng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
  const int = (n: number) => Math.floor(next() * n);
  const pick = <T>(items: readonly T[]): T => {
    const item = items[int(items.length)];
    if (item === undefined) throw new Error("pick from an empty list");
    return item;
  };
  return { next, int, pick };
}

const RANDOM_URLS = [
  "https://a.com/",
  "https://a.com/#x",
  "https://a.com/?utm_source=x",
  "https://b.com/p",
  "https://b.com/q",
  "https://c.org/",
  "http://localhost:3000/",
  "https://d.net/login",
  "chrome://newtab/",
];

/** A minimal model of the real browser, so inputs and snapshots stay consistent like Chrome's. */
function randomRun(seed: number, steps: number) {
  const r = prng(seed);
  const tabs = new Map<number, { windowId: number; url: string }>();
  const activeTab = new Map<number, number>();
  let focused: number | null = 1;
  let idle: IdleState = "active";
  let nextTab = 2;
  let nextWindow = 2;
  tabs.set(1, { windowId: 1, url: "https://a.com/" });
  activeTab.set(1, 1);

  const snapshot = (): ChromeSnapshot => ({
    tabs: [...tabs].map(([id, t]) => tab(id, t.url, activeTab.get(t.windowId) === id, t.windowId)),
    focusedWindowId: focused,
    idle,
  });

  let n = 0;
  let rules = DEFAULT_PRIVACY_RULES;
  let now = T0;
  let state = initialState(T0, "2026-06-01");
  const events: TelemetryEvent[] = [];
  let maxClosedEnd = 0;
  const step = (input: Input) => {
    const res = reduce(
      state,
      input,
      envAt(now, rules, () => `id${++n}`),
    );
    state = res.state;
    events.push(...res.events);
    for (const e of ofType(res.events, "interval")) maxClosedEnd = Math.max(maxClosedEnd, e.end);
    // A single open interval that starts after everything closed: no overlap is possible later.
    if (state.open) {
      expect(state.open.start).toBeGreaterThanOrEqual(maxClosedEnd);
      expect(state.open.start).toBeLessThanOrEqual(now);
    }
  };
  let last: Input = { kind: "browserStart", snapshot: snapshot() };
  // Mirrors the worker: any input after a long silence is preceded by a reconcile.
  const feed = (input: Input) => {
    if (input.kind !== "browserStart" && input.kind !== "reconcile" && needsReconcile(state, now))
      step({ kind: "reconcile", snapshot: snapshot() });
    step(input);
    last = input;
  };
  feed(last);

  const windows = () => [...new Set([...tabs.values()].map((t) => t.windowId))];
  const removeTab = (id: number, windowClosing: boolean) => {
    const t = tabs.get(id);
    if (!t) return;
    tabs.delete(id);
    feed({ kind: "tabRemoved", tabId: id, windowClosing });
    if (activeTab.get(t.windowId) !== id) return;
    activeTab.delete(t.windowId);
    const other = [...tabs].find(([, o]) => o.windowId === t.windowId);
    if (other && !windowClosing) {
      activeTab.set(t.windowId, other[0]);
      feed({ kind: "tabActivated", tabId: other[0], windowId: t.windowId });
    }
  };
  const openTab = (windowId: number) => {
    const id = nextTab++;
    const opener = [...tabs].find(([, o]) => o.windowId === windowId);
    tabs.set(id, { windowId, url: r.pick(RANDOM_URLS) });
    if (opener && r.next() < 0.5)
      feed({ kind: "createdNavTarget", sourceTabId: opener[0], tabId: id });
    feed({
      kind: "navCommitted",
      tabId: id,
      windowId,
      url: tabs.get(id)?.url ?? "",
      transitionType: "link",
      qualifiers: [],
    });
    if (r.next() < 0.6) {
      activeTab.set(windowId, id);
      feed({ kind: "tabActivated", tabId: id, windowId });
    }
  };

  for (let i = 0; i < steps; i++) {
    now += r.next() < 0.03 ? 3 * MIN + r.int(10 * MIN) : r.int(40) * S;
    const ids = [...tabs.keys()];
    if (ids.length === 0) {
      const w = nextWindow++;
      openTab(w);
      focused = w;
      feed({ kind: "windowFocus", windowId: w });
      continue;
    }
    const id = r.pick(ids);
    const t = tabs.get(id);
    if (!t) continue;
    switch (r.int(16)) {
      case 0: {
        t.url = r.pick(RANDOM_URLS);
        const transitionType = r.pick(["link", "typed", "reload", "form_submit", "auto_bookmark"]);
        const qualifiers = r.next() < 0.2 ? ["forward_back"] : [];
        feed({
          kind: "navCommitted",
          tabId: id,
          windowId: t.windowId,
          url: t.url,
          transitionType,
          qualifiers,
        });
        break;
      }
      case 1:
        t.url = r.pick(RANDOM_URLS);
        feed({ kind: r.next() < 0.5 ? "historyState" : "fragment", tabId: id, url: t.url });
        break;
      case 2:
        openTab(r.pick(windows()));
        break;
      case 3:
        activeTab.set(t.windowId, id);
        feed({ kind: "tabActivated", tabId: id, windowId: t.windowId });
        break;
      case 4:
        removeTab(id, false);
        break;
      case 5: {
        const added = nextTab++;
        tabs.delete(id);
        tabs.set(added, t);
        if (activeTab.get(t.windowId) === id) activeTab.set(t.windowId, added);
        feed({ kind: "tabReplaced", addedTabId: added, removedTabId: id });
        break;
      }
      case 6:
        feed({ kind: "title", tabId: id, title: r.pick(["", "A", "B"]) });
        break;
      case 7:
        focused = r.next() < 0.3 ? null : r.pick(windows());
        feed({ kind: "windowFocus", windowId: focused });
        break;
      case 8: {
        const w = nextWindow++;
        openTab(w);
        if (r.next() < 0.7) {
          focused = w;
          feed({ kind: "windowFocus", windowId: w });
        }
        break;
      }
      case 9: {
        const w = t.windowId;
        for (const [tid, o] of [...tabs]) if (o.windowId === w) removeTab(tid, true);
        feed({ kind: "windowRemoved", windowId: w });
        if (focused === w) {
          focused = null;
          feed({ kind: "windowFocus", windowId: null });
        }
        break;
      }
      case 10:
        idle = r.pick(["active", "idle", "locked"] as const);
        feed({ kind: "idle", state: idle });
        break;
      case 11:
        feed({ kind: "heartbeat" });
        break;
      case 12:
        if (r.next() < 0.3)
          feed({
            kind: "tracking",
            enabled: !state.trackingEnabled,
            reason: r.pick(["user", "queue_full"] as const),
            snapshot: snapshot(),
          });
        break;
      case 13:
        rules = rules.exclusions.length
          ? DEFAULT_PRIVACY_RULES
          : { ...DEFAULT_PRIVACY_RULES, exclusions: [{ kind: "suffix", value: "c.org" }] };
        feed({ kind: "rulesChanged" });
        break;
      case 14:
        if (r.next() < 0.2) feed({ kind: "browserStart", snapshot: snapshot() });
        break;
      case 15:
        feed(last);
        break;
    }
  }
  return { events, from: T0, to: now };
}

describe("tracker invariants under random input sequences", () => {
  for (const seed of [1, 7, 42, 1337, 2026, 90210]) {
    test(`seed ${seed}`, () => {
      const { events, from, to } = randomRun(seed, 2000);
      const intervals = ofType(events, "interval");
      const sorted = [...intervals].sort((a, b) => a.start - b.start);
      let prevEnd = from;
      for (const i of sorted) {
        expect(i.end).toBeGreaterThan(i.start);
        expect(i.start).toBeGreaterThanOrEqual(prevEnd);
        prevEnd = i.end;
      }
      const active = intervals
        .filter((i) => i.state === "active")
        .reduce((a, i) => a + i.end - i.start, 0);
      expect(active).toBeLessThanOrEqual(to - from);

      for (const g of ofType(events, "gap")) {
        if (g.cause === "queue_full") continue;
        for (const i of intervals) expect(i.end <= g.start || i.start >= g.end).toBe(true);
      }

      const started = new Map<string, number>();
      const ended = new Map<string, number>();
      for (const e of events) {
        if (e.type === "visit_start") {
          expect(started.has(e.visitId)).toBe(false);
          started.set(e.visitId, e.at);
        } else if (e.type === "visit_end") {
          expect(started.has(e.visitId)).toBe(true);
          expect(ended.has(e.visitId)).toBe(false);
          expect(e.at).toBeGreaterThanOrEqual(started.get(e.visitId) ?? Infinity);
          ended.set(e.visitId, e.at);
        } else if (e.type === "visit_title" || (e.type === "interval" && e.visitId)) {
          const visitId = e.visitId ?? "";
          expect(started.has(visitId)).toBe(true);
          expect(ended.has(visitId)).toBe(false);
          if (e.type === "interval")
            expect(e.start).toBeGreaterThanOrEqual(started.get(visitId) ?? Infinity);
        }
      }
      for (const i of intervals) {
        const end = i.visitId === undefined ? undefined : ended.get(i.visitId);
        if (end !== undefined) expect(i.end).toBeLessThanOrEqual(end);
      }
      expect(ofType(events, "gap").some((g) => g.cause === "sleep")).toBe(true);
      expect(intervals.length).toBeGreaterThan(50);
      expect(ended.size).toBeGreaterThan(50);
    });
  }
});
