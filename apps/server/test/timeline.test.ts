import { describe, expect, test } from "bun:test";
import { activitySegments, groupVisits } from "../src/stats/timeline.ts";

const MIN = 60_000;
const STEP = 60 * MIN;

describe("visit groups", () => {
  const visit = (start: number, domain = "a.com", profileId = 1) => ({ start, domain, profileId });

  test("chain visits up to a step apart, per profile, named after the most frequent domain", () => {
    const groups = groupVisits(
      [
        visit(0, "b.org"),
        visit(10 * MIN, "a.com", 2),
        visit(30 * MIN),
        visit(90 * MIN),
        visit(150 * MIN + 1, "c.net"),
      ],
      STEP,
    );
    expect(groups).toEqual([
      { profileId: 1, start: 0, end: 90 * MIN, count: 3, domain: "a.com" },
      { profileId: 2, start: 10 * MIN, end: 10 * MIN, count: 1, domain: "a.com" },
      { profileId: 1, start: 150 * MIN + 1, end: 150 * MIN + 1, count: 1, domain: "c.net" },
    ]);
  });

  test("the most frequent domain wins over the first one", () => {
    const [group] = groupVisits([visit(0, "b.org"), visit(1), visit(2)], STEP);
    expect(group?.domain).toBe("a.com");
  });

  test("no visits, no groups", () => {
    expect(groupVisits([], STEP)).toEqual([]);
  });
});

describe("activity segments", () => {
  const interval = (start: number, end: number, state: string, profileId = 1) => ({
    start,
    end,
    state,
    profileId,
  });

  test("each step takes its longest state and equal neighbours merge", () => {
    const segments = activitySegments(
      [
        interval(10 * MIN, 50 * MIN, "active"),
        interval(50 * MIN, 60 * MIN, "idle"),
        interval(60 * MIN, 100 * MIN, "active"),
        interval(100 * MIN, 230 * MIN, "locked"),
      ],
      0,
      6 * STEP,
      STEP,
    );
    expect(segments).toEqual([
      {
        profileId: 1,
        start: 10 * MIN,
        end: 120 * MIN,
        state: "active",
        states: [
          { state: "active", ms: 80 * MIN },
          { state: "locked", ms: 20 * MIN },
          { state: "idle", ms: 10 * MIN },
        ],
      },
      {
        profileId: 1,
        start: 120 * MIN,
        end: 230 * MIN,
        state: "locked",
        states: [{ state: "locked", ms: 110 * MIN }],
      },
    ]);
  });

  test("an empty step splits segments and intervals are clipped to the range", () => {
    const segments = activitySegments(
      [interval(-30 * MIN, 20 * MIN, "active"), interval(150 * MIN, 400 * MIN, "active")],
      0,
      3 * STEP,
      STEP,
    );
    expect(segments.map((s) => [s.start, s.end, s.states])).toEqual([
      [0, 20 * MIN, [{ state: "active", ms: 20 * MIN }]],
      [150 * MIN, 180 * MIN, [{ state: "active", ms: 30 * MIN }]],
    ]);
  });

  test("profiles keep their own segments", () => {
    const segments = activitySegments(
      [interval(0, 10 * MIN, "active", 1), interval(0, 10 * MIN, "idle", 2)],
      0,
      STEP,
      STEP,
    );
    expect(segments.map((s) => [s.profileId, s.state])).toEqual([
      [1, "active"],
      [2, "idle"],
    ]);
  });
});
