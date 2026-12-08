import { describe, expect, test } from "bun:test";
import { Value } from "@sinclair/typebox/value";
import {
  FAVICON_MAX_LENGTH,
  GAP_CAUSES,
  GapEvent,
  INTERVAL_STATES,
  TRANSITIONS,
  VISIT_END_REASONS,
  VISIT_SOURCES,
  IngestBatch,
  IngestResponse,
  IntervalEvent,
  isFavIconUrl,
  JoinDevicesRequest,
  JoinRequest,
  literals,
  MAX_BATCH_EVENTS,
  ProfileReport,
  SessionEndEvent,
  SessionStartEvent,
  SyncedTabsSnapshot,
  TelemetryEvent,
  VisitEndEvent,
  VisitFaviconEvent,
  VisitStartEvent,
  VisitTitleEvent,
  type ProfileReport as Profile,
  type SyncedTabsSnapshot as Snapshot,
  type TelemetryEvent as Event,
} from "./telemetry.ts";

const id = "0190a5f2-7c3e-7b1a-8f00-123456789abc";

const valid = {
  session_start: { type: "session_start", eventId: id, sessionId: "s1", at: 1 },
  session_end: { type: "session_end", eventId: id, sessionId: "s1", at: 2, reason: "shutdown" },
  visit_start: {
    type: "visit_start",
    eventId: id,
    visitId: "v1",
    sessionId: "s1",
    tabId: 4,
    windowId: 1,
    url: "https://example.com/",
    title: "Example",
    at: 3,
    transition: "link",
    qualifiers: ["from_address_bar"],
    source: "navigation",
    openerVisitId: "v0",
  },
  visit_title: { type: "visit_title", eventId: id, visitId: "v1", title: "New", at: 4 },
  visit_favicon: {
    type: "visit_favicon",
    eventId: id,
    visitId: "v1",
    favIconUrl: "https://example.com/favicon.ico",
    at: 4,
  },
  visit_end: { type: "visit_end", eventId: id, visitId: "v1", at: 5, reason: "tab_closed" },
  interval: { type: "interval", eventId: id, start: 3, end: 5, state: "active", visitId: "v1" },
  gap: { type: "gap", eventId: id, start: 5, end: 9, cause: "sleep" },
} satisfies { [T in Event["type"]]: Extract<Event, { type: T }> };

const checks = (event: unknown) => Value.Check(TelemetryEvent, event);

describe("TelemetryEvent", () => {
  test.each(Object.entries(valid))("accepts a complete %s event", (_, event) => {
    expect(checks(event)).toBe(true);
  });

  test("each event type also matches its own schema", () => {
    expect(Value.Check(SessionStartEvent, valid.session_start)).toBe(true);
    expect(Value.Check(SessionEndEvent, valid.session_end)).toBe(true);
    expect(Value.Check(VisitStartEvent, valid.visit_start)).toBe(true);
    expect(Value.Check(VisitTitleEvent, valid.visit_title)).toBe(true);
    expect(Value.Check(VisitFaviconEvent, valid.visit_favicon)).toBe(true);
    expect(Value.Check(VisitEndEvent, valid.visit_end)).toBe(true);
    expect(Value.Check(IntervalEvent, valid.interval)).toBe(true);
    expect(Value.Check(GapEvent, valid.gap)).toBe(true);
  });

  test("imported and synced visits need no session, tab, window, title or opener", () => {
    const minimal = {
      type: "visit_start",
      eventId: id,
      visitId: "synced:abc:1",
      url: "https://example.com/",
      at: 3,
      transition: "link",
      qualifiers: [],
    };
    expect(checks({ ...minimal, source: "synced" })).toBe(true);
    expect(checks({ ...minimal, source: "import" })).toBe(true);
  });

  test("an empty title and a zero timestamp are valid", () => {
    expect(checks({ ...valid.visit_title, title: "", at: 0 })).toBe(true);
  });

  test("boundary lengths are accepted", () => {
    expect(checks({ ...valid.session_start, eventId: "e".repeat(64) })).toBe(true);
    expect(checks({ ...valid.visit_start, visitId: "v".repeat(160) })).toBe(true);
    expect(checks({ ...valid.visit_start, url: `https://e.com/${"a".repeat(4082)}` })).toBe(true);
    expect(checks({ ...valid.visit_start, title: "t".repeat(1024) })).toBe(true);
    expect(checks({ ...valid.visit_start, qualifiers: Array(10).fill("q".repeat(40)) })).toBe(true);
  });

  test.each([
    ["an unknown type", { ...valid.gap, type: "crash" }],
    ["a missing eventId", { type: "session_start", sessionId: "s1", at: 1 }],
    ["an empty eventId", { ...valid.session_start, eventId: "" }],
    ["an eventId over 64 chars", { ...valid.session_start, eventId: "e".repeat(65) }],
    ["an empty sessionId", { ...valid.session_start, sessionId: "" }],
    ["a negative timestamp", { ...valid.session_start, at: -1 }],
    ["a fractional timestamp", { ...valid.session_start, at: 1.5 }],
    ["a string timestamp", { ...valid.session_start, at: "1" }],
    ["an unknown session end reason", { ...valid.session_end, reason: "crash" }],
    ["a visitId over 160 chars", { ...valid.visit_start, visitId: "v".repeat(161) }],
    ["an empty url", { ...valid.visit_start, url: "" }],
    ["a url over 4096 chars", { ...valid.visit_start, url: `https://e.com/${"a".repeat(4083)}` }],
    ["a title over 1024 chars", { ...valid.visit_start, title: "t".repeat(1025) }],
    ["an unknown transition", { ...valid.visit_start, transition: "teleport" }],
    ["an unknown source", { ...valid.visit_start, source: "live" }],
    ["more than 10 qualifiers", { ...valid.visit_start, qualifiers: Array(11).fill("q") }],
    ["a qualifier over 40 chars", { ...valid.visit_start, qualifiers: ["q".repeat(41)] }],
    ["a fractional tab id", { ...valid.visit_start, tabId: 1.5 }],
    ["a missing title on visit_title", { type: "visit_title", eventId: id, visitId: "v1", at: 4 }],
    ["an unknown visit end reason", { ...valid.visit_end, reason: "closed" }],
    ["a favicon event without a url", { ...valid.visit_title, type: "visit_favicon" }],
    ["an unknown interval state", { ...valid.interval, state: "hidden" }],
    ["an interval without an end", { type: "interval", eventId: id, start: 1, state: "idle" }],
    ["an unknown gap cause", { ...valid.gap, cause: "unknown" }],
    ["a payload that isn't an object", "visit_start"],
  ])("rejects %s", (_, event) => {
    expect(checks(event)).toBe(false);
  });

  test("every transition, source, end reason, state and cause is accepted", () => {
    for (const transition of TRANSITIONS)
      expect(checks({ ...valid.visit_start, transition })).toBe(true);
    for (const source of VISIT_SOURCES) expect(checks({ ...valid.visit_start, source })).toBe(true);
    for (const reason of VISIT_END_REASONS)
      expect(checks({ ...valid.visit_end, reason })).toBe(true);
    for (const state of INTERVAL_STATES) expect(checks({ ...valid.interval, state })).toBe(true);
    for (const cause of GAP_CAUSES) expect(checks({ ...valid.gap, cause })).toBe(true);
  });
});

describe("isFavIconUrl", () => {
  test.each([
    "https://github.com/favicon.ico",
    "http://example.com/icon.png",
    "data:image/png;base64,iVBORw0KGgo=",
    "data:image/svg+xml,<svg/>",
    `https://e.com/${"a".repeat(FAVICON_MAX_LENGTH - 14)}`,
  ])("accepts %s, as the event schema does", (url) => {
    expect(isFavIconUrl(url)).toBe(true);
    expect(checks({ ...valid.visit_favicon, favIconUrl: url })).toBe(true);
  });

  test.each([
    "chrome://favicon/https://a.com",
    "chrome-extension://abc/icon.png",
    "file:///C:/icon.png",
    "javascript:alert(1)",
    "data:text/html,<script>x</script>",
    " https://leading-space.example/",
    "",
    `https://e.com/${"a".repeat(FAVICON_MAX_LENGTH - 13)}`,
  ])("rejects %s, as the event schema does", (url) => {
    expect(isFavIconUrl(url)).toBe(false);
    expect(checks({ ...valid.visit_favicon, favIconUrl: url })).toBe(false);
  });
});

describe("IngestBatch", () => {
  const batch = { installationId: "inst-0001", sentAt: 10, events: [valid.gap] };

  test("accepts up to the event limit and leaves event validation to the server", () => {
    expect(Value.Check(IngestBatch, batch)).toBe(true);
    expect(Value.Check(IngestBatch, { ...batch, events: [{ type: "bogus" }] })).toBe(true);
    const full = { ...batch, events: Array(MAX_BATCH_EVENTS).fill(valid.gap) };
    expect(Value.Check(IngestBatch, full)).toBe(true);
  });

  test.each([
    ["too many events", { ...batch, events: Array(MAX_BATCH_EVENTS + 1).fill(valid.gap) }],
    ["a short installation id", { ...batch, installationId: "1234567" }],
    ["a long installation id", { ...batch, installationId: "i".repeat(65) }],
    ["a negative sentAt", { ...batch, sentAt: -5 }],
    ["events that aren't a list", { ...batch, events: valid.gap }],
  ])("rejects %s", (_, value) => {
    expect(Value.Check(IngestBatch, value)).toBe(false);
  });
});

describe("IngestResponse", () => {
  test("accepts every result status and rejects unknown ones", () => {
    const response = (status: string) => ({
      results: [{ eventId: id, status, code: "x" }],
      serverTime: 1,
    });
    for (const status of ["accepted", "duplicate", "rejected", "deferred"])
      expect(Value.Check(IngestResponse, response(status))).toBe(true);
    expect(Value.Check(IngestResponse, response("lost"))).toBe(false);
  });
});

describe("ProfileReport and joining", () => {
  const profile: Profile = {
    detectedDeviceName: "Chrome on Windows 11",
    detectedProfileName: "Default",
    browser: "chrome",
    browserVersion: "131.0.0.0",
    platform: "win",
  };

  test("accepts a detected profile with optional overrides", () => {
    expect(Value.Check(ProfileReport, profile)).toBe(true);
    expect(
      Value.Check(ProfileReport, {
        ...profile,
        deviceName: "Work laptop",
        profileName: "Work",
        syncIntervalMs: 30_000,
        trackingEnabled: false,
      }),
    ).toBe(true);
    expect(Value.Check(ProfileReport, { ...profile, syncIntervalMs: 86_400_000 })).toBe(true);
  });

  test.each([
    ["an empty detected name", { detectedDeviceName: "" }],
    ["a detected name over 120 chars", { detectedDeviceName: "d".repeat(121) }],
    ["an unknown browser", { browser: "firefox" }],
    ["a browser version over 40 chars", { browserVersion: "1".repeat(41) }],
    ["an empty name override", { deviceName: "" }],
    ["a sync interval under 30 s", { syncIntervalMs: 29_999 }],
    ["a sync interval over a day", { syncIntervalMs: 86_400_001 }],
  ])("rejects %s", (_, patch) => {
    expect(Value.Check(ProfileReport, { ...profile, ...patch })).toBe(false);
  });

  test("join requests bound the sync code and installation id", () => {
    const join = {
      syncCode: "7KQ2M-9XD4H-TRB8W-NZP3F-6CJ1E",
      installationId: "inst-0001",
      profile,
    };
    expect(Value.Check(JoinRequest, join)).toBe(true);
    expect(Value.Check(JoinRequest, { ...join, deviceId: 3 })).toBe(true);
    expect(Value.Check(JoinRequest, { ...join, deviceId: 0 })).toBe(false);
    expect(Value.Check(JoinRequest, { ...join, installationId: "short" })).toBe(false);
    expect(Value.Check(JoinRequest, { ...join, syncCode: "c".repeat(65) })).toBe(false);
    expect(Value.Check(JoinDevicesRequest, { syncCode: join.syncCode })).toBe(true);
    expect(Value.Check(JoinDevicesRequest, {})).toBe(false);
  });
});

describe("SyncedTabsSnapshot", () => {
  const tab = { url: "https://example.com/", title: "Example" };
  const device = (windows: { tabs: (typeof tab)[] }[]) => ({
    syncName: "Pixel 9",
    lastModified: 1,
    windows,
  });
  const snapshot = (devices: Snapshot["devices"]): Snapshot => ({ devices });

  test("accepts devices with windows and tabs up to the limits", () => {
    expect(Value.Check(SyncedTabsSnapshot, snapshot([device([{ tabs: [tab] }])]))).toBe(true);
    expect(Value.Check(SyncedTabsSnapshot, snapshot([]))).toBe(true);
    const big = device(Array(50).fill({ tabs: Array(500).fill(tab) }));
    expect(Value.Check(SyncedTabsSnapshot, snapshot(Array(50).fill(big)))).toBe(true);
  });

  test.each([
    ["more than 50 devices", snapshot(Array(51).fill(device([])))],
    ["more than 50 windows", snapshot([device(Array(51).fill({ tabs: [] }))])],
    ["more than 500 tabs in a window", snapshot([device([{ tabs: Array(501).fill(tab) }])])],
    ["an empty sync name", snapshot([{ ...device([]), syncName: "" }])],
    [
      "a tab without a url",
      { devices: [{ ...device([]), windows: [{ tabs: [{ title: "x" }] }] }] },
    ],
  ])("rejects %s", (_, value) => {
    expect(Value.Check(SyncedTabsSnapshot, value)).toBe(false);
  });
});

describe("literals", () => {
  test("accepts exactly the listed strings", () => {
    const schema = literals(["a", "b"]);
    expect(Value.Check(schema, "a")).toBe(true);
    expect(Value.Check(schema, "b")).toBe(true);
    expect(Value.Check(schema, "c")).toBe(false);
    expect(Value.Check(schema, "A")).toBe(false);
  });
});
