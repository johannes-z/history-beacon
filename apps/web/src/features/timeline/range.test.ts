import { describe, expect, test } from "bun:test";
import { dayColumns, shiftAnchor, timeTicks, zoomWindow, type Anchor } from "./range.ts";

const HOUR = 3_600_000;
const VIENNA = "Europe/Vienna";
const at = (day: string, hour = 0): Anchor => ({ day, hour });
const hours = (w: { from: number; to: number }) => (w.to - w.from) / HOUR;

describe("zoom windows", () => {
  test("a day runs from midnight to midnight in the user's zone", () => {
    expect(zoomWindow("day", at("2026-12-07"), VIENNA, 1)).toEqual({
      from: Date.UTC(2026, 11, 6, 23),
      to: Date.UTC(2026, 11, 7, 23),
      firstDay: "2026-12-07",
      lastDay: "2026-12-07",
    });
  });

  test("DST days last 23 and 25 hours", () => {
    expect(hours(zoomWindow("day", at("2026-03-29"), VIENNA, 1))).toBe(23);
    expect(hours(zoomWindow("day", at("2026-10-25"), VIENNA, 1))).toBe(25);
  });

  test("a week starts on the preferred weekday", () => {
    // 2026-12-09 is a Wednesday.
    const monday = zoomWindow("week", at("2026-12-09"), VIENNA, 1);
    expect([monday.firstDay, monday.lastDay]).toEqual(["2026-12-07", "2026-12-13"]);
    const sunday = zoomWindow("week", at("2026-12-09"), VIENNA, 0);
    expect([sunday.firstDay, sunday.lastDay]).toEqual(["2026-12-06", "2026-12-12"]);
    expect(zoomWindow("week", at("2026-12-06"), VIENNA, 0).firstDay).toBe("2026-12-06");
    expect(zoomWindow("week", at("2026-12-06"), VIENNA, 1).firstDay).toBe("2026-11-30");
    // Across a year boundary and a DST change.
    expect(zoomWindow("week", at("2027-01-01"), "UTC", 1).firstDay).toBe("2026-12-28");
    expect(hours(zoomWindow("week", at("2026-10-25"), VIENNA, 1))).toBe(169);
  });

  test("a month covers all its days", () => {
    const lengths = ["2026-02-14", "2028-02-01", "2026-04-30", "2026-12-31"].map((day) => {
      const w = zoomWindow("month", at(day), "UTC", 1);
      return [w.firstDay, w.lastDay, hours(w) / 24];
    });
    expect(lengths).toEqual([
      ["2026-02-01", "2026-02-28", 28],
      ["2028-02-01", "2028-02-29", 29],
      ["2026-04-01", "2026-04-30", 30],
      ["2026-12-01", "2026-12-31", 31],
    ]);
    expect(hours(zoomWindow("month", at("2026-03-15"), VIENNA, 1))).toBe(31 * 24 - 1);
    expect(hours(zoomWindow("month", at("2026-10-15"), VIENNA, 1))).toBe(31 * 24 + 1);
  });

  test("hours tile the day, also across DST changes", () => {
    const plain = zoomWindow("hour", at("2026-12-07", 14), VIENNA, 1);
    expect([plain.from, plain.to]).toEqual([Date.UTC(2026, 11, 7, 13), Date.UTC(2026, 11, 7, 14)]);
    expect(zoomWindow("hour", at("2026-12-07", 23), VIENNA, 1).to).toBe(
      zoomWindow("day", at("2026-12-08"), VIENNA, 1).from,
    );
    // Autumn: 01:00 runs into the repeated 02:00 and everything is still covered once.
    const autumn = [1, 2, 3].map((h) => zoomWindow("hour", at("2026-10-25", h), VIENNA, 1));
    expect(autumn.map(hours)).toEqual([2, 1, 1]);
    expect(autumn[0]?.to).toBe(autumn[1]?.from ?? 0);
    // Spring: 02:00 doesn't exist, so it shows 03:00.
    const skipped = zoomWindow("hour", at("2026-03-29", 2), VIENNA, 1);
    expect([skipped.from, hours(skipped)]).toEqual([Date.UTC(2026, 2, 29, 1), 1]);
  });
});

describe("prev and next", () => {
  const today = "2026-12-07";

  test("step by the zoom unit", () => {
    expect(shiftAnchor("day", at("2026-03-01"), -1, today)).toEqual(at("2026-02-28"));
    expect(shiftAnchor("week", at("2026-11-26"), 1, today)).toEqual(at("2026-12-03"));
    expect(shiftAnchor("hour", at("2026-12-01", 23), 1, today)).toEqual(at("2026-12-02", 0));
    expect(shiftAnchor("hour", at("2026-12-01", 0), -1, today)).toEqual(at("2026-11-30", 23));
    expect(shiftAnchor("hour", at("2026-12-01", 9), 1, today)).toEqual(at("2026-12-01", 10));
  });

  test("months keep the day where the month is long enough", () => {
    expect(shiftAnchor("month", at("2026-01-31"), 1, today)).toEqual(at("2026-02-28"));
    expect(shiftAnchor("month", at("2026-03-31"), -1, today)).toEqual(at("2026-02-28"));
    expect(shiftAnchor("month", at("2025-12-15"), 1, today)).toEqual(at("2026-01-15"));
    expect(shiftAnchor("month", at("2026-01-15"), -1, today)).toEqual(at("2025-12-15"));
  });

  test("never past today", () => {
    expect(shiftAnchor("week", at("2026-12-03"), 1, today)).toEqual(at(today));
    expect(shiftAnchor("month", at("2026-11-20"), 1, today)).toEqual(at(today));
  });
});

describe("axis", () => {
  test("hour labels every 10 minutes, every 20 on a phone", () => {
    const w = zoomWindow("hour", at("2026-12-07", 14), "UTC", 1);
    const minutes = (ticks: number[]) => ticks.map((t) => (t - w.from) / 60_000);
    expect(minutes(timeTicks("hour", w, "UTC", false))).toEqual([0, 10, 20, 30, 40, 50]);
    expect(minutes(timeTicks("hour", w, "UTC", true))).toEqual([0, 20, 40]);
  });

  test("day labels at wall-clock hours, also on a DST day", () => {
    const w = zoomWindow("day", at("2026-03-29"), VIENNA, 1);
    expect(timeTicks("day", w, VIENNA, true)).toEqual([
      Date.UTC(2026, 2, 28, 23),
      Date.UTC(2026, 2, 29, 6),
      Date.UTC(2026, 2, 29, 14),
    ]);
  });

  test("one column per calendar day, as long as the day", () => {
    const columns = dayColumns(zoomWindow("week", at("2026-10-25"), VIENNA, 1), VIENNA);
    expect(columns.map((c) => c.day)).toEqual([
      "2026-10-19",
      "2026-10-20",
      "2026-10-21",
      "2026-10-22",
      "2026-10-23",
      "2026-10-24",
      "2026-10-25",
    ]);
    expect(columns.map((c) => (c.end - c.start) / HOUR)).toEqual([24, 24, 24, 24, 24, 24, 25]);
    expect(dayColumns(zoomWindow("month", at("2026-02-10"), "UTC", 1), "UTC")).toHaveLength(28);
  });
});
