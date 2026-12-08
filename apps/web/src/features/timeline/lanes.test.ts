import { expect, test } from "bun:test";
import { buildLanes } from "./lanes.ts";

const visit = (id: number, profileId: number, start: number) => ({
  id,
  start,
  end: start + 10,
  profileId,
  title: `Page ${id}`,
  domain: "example.com",
  source: "navigation",
});

test("groups entries into lanes in device-list order, each row in time order", () => {
  const lanes = buildLanes(
    {
      detail: "visits",
      visits: [visit(1, 2, 300), visit(2, 1, 100)],
      intervals: [{ start: 50, end: 90, state: "active", profileId: 2, visitId: 1 }],
      gaps: [{ start: 10, end: 40, cause: "sleep", profileId: 2 }],
      browserSessions: [{ start: 0, end: null, profileId: 3 }],
    },
    [{ id: 7, name: "Laptop" }],
    [
      { id: 2, deviceId: 7, name: "Default", browser: "chrome" },
      { id: 1, deviceId: 7, name: "Work", browser: "edge" },
    ],
  );
  expect(lanes.map((l) => l.profileId)).toEqual([2, 1, 3]);
  expect(lanes[0]?.visits.map((i) => (i.kind === "visit" ? i.visit.id : null))).toEqual([1]);
  expect(lanes[0]?.activity.map((i) => i.kind)).toEqual(["gap", "interval"]);
  expect(lanes[0]?.device?.name).toBe("Laptop");
  const interval = lanes[0]?.activity[1];
  expect(interval?.kind === "interval" ? interval.visit?.id : null).toBe(1);
  expect(lanes[2]?.profile).toBeUndefined();
  expect(lanes[2]?.sessions).toEqual([{ start: 0, end: null }]);
});

test("an interval whose visit isn't in the filtered visits keeps no visit", () => {
  const [lane] = buildLanes(
    {
      detail: "visits",
      visits: [],
      intervals: [{ start: 0, end: 5, state: "idle", profileId: 1, visitId: 99 }],
      gaps: [],
      browserSessions: [],
    },
    [],
    [],
  );
  const item = lane?.activity[0];
  expect(item?.kind === "interval" && item.visit === undefined).toBe(true);
});

const empty = {
  detail: "visits" as const,
  visits: [],
  intervals: [],
  gaps: [],
  browserSessions: [],
};

test("grouped visits and activity land in their profile's lane, next to its gaps", () => {
  const [lane] = buildLanes(
    {
      detail: "grouped",
      visitGroups: [{ profileId: 1, start: 50, end: 90, count: 3, domain: "a.com" }],
      activitySegments: [
        { profileId: 1, start: 40, end: 100, state: "idle", states: [{ state: "idle", ms: 60 }] },
      ],
      gaps: [{ start: 0, end: 30, cause: "sleep", profileId: 1 }],
      browserSessions: [],
    },
    [],
    [],
  );
  expect(lane?.visits).toEqual([
    { kind: "visitGroup", start: 50, end: 90, count: 3, domain: "a.com" },
  ]);
  expect(lane?.activity.map((i) => [i.kind, i.start])).toEqual([
    ["gap", 0],
    ["segment", 40],
  ]);
});

test("no data means no lanes", () => {
  expect(buildLanes(empty, [{ id: 1, name: "Laptop" }], [])).toEqual([]);
});

test("profiles missing from the device list come last, by profile id", () => {
  const lanes = buildLanes(
    { ...empty, visits: [visit(1, 9, 0), visit(2, 4, 0), visit(3, 1, 0)] },
    [],
    [{ id: 1, deviceId: 5, name: "Default", browser: "brave" }],
  );
  expect(lanes.map((l) => l.profileId)).toEqual([1, 4, 9]);
  expect(lanes[0]?.profile?.browser).toBe("brave");
  expect(lanes[0]?.device).toBeUndefined();
});

test("an interval without a visit (unfocused, locked) keeps no visit", () => {
  const [lane] = buildLanes(
    {
      ...empty,
      intervals: [{ start: 0, end: 5, state: "locked", profileId: 1, visitId: null }],
    },
    [],
    [],
  );
  expect(lane?.visits).toEqual([]);
  expect(lane?.activity).toEqual([
    { kind: "interval", start: 0, end: 5, state: "locked", visit: undefined },
  ]);
});

test("synced visits without an end stay open points, and each lane keeps its own sessions", () => {
  const synced = { ...visit(1, 2, 50), end: null, source: "synced" };
  const lanes = buildLanes(
    {
      ...empty,
      visits: [synced, visit(2, 1, 20)],
      gaps: [{ start: 0, end: 10, cause: "crash", profileId: 1 }],
      browserSessions: [
        { start: 0, end: 100, profileId: 1 },
        { start: 200, end: null, profileId: 1 },
        { start: 30, end: null, profileId: 2 },
      ],
    },
    [],
    [
      { id: 1, deviceId: 1, name: "Default", browser: "chrome" },
      { id: 2, deviceId: 2, name: "Chrome Sync", browser: "chrome" },
    ],
  );
  expect(lanes.map((l) => l.visits.map((i) => [i.start, i.end]))).toEqual([
    [[20, 30]],
    [[50, null]],
  ]);
  expect(lanes.map((l) => l.activity.map((i) => [i.kind, i.start, i.end]))).toEqual([
    [["gap", 0, 10]],
    [],
  ]);
  expect(lanes.map((l) => l.sessions.length)).toEqual([2, 1]);
});
