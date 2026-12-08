import { describe, expect, test } from "bun:test";
import { installDom } from "../../testing/dom.ts";

installDom();
const { renderHookWithProviders, TEST_PREFERENCES } = await import("../../testing/render.tsx");
const { unitChoice, useMetricValue } = await import("./metric.ts");

const DAY = 86_400_000;

describe("unitChoice", () => {
  test("offers only units that give at most 400 bars", () => {
    expect(unitChoice(DAY, undefined).options).toEqual(["hour", "day", "week", "month", "year"]);
    expect(unitChoice(30 * DAY, undefined).options).toEqual(["day", "week", "month", "year"]);
    expect(unitChoice(5 * 365 * DAY, undefined).options).toEqual(["week", "month", "year"]);
  });

  test("all time offers months and years", () => {
    expect(unitChoice(null, undefined)).toEqual({ options: ["month", "year"], unit: "month" });
  });

  test("picks a unit for the span unless a valid one is requested", () => {
    expect(unitChoice(DAY, undefined).unit).toBe("hour");
    expect(unitChoice(30 * DAY, undefined).unit).toBe("day");
    expect(unitChoice(365 * DAY, undefined).unit).toBe("week");
    expect(unitChoice(30 * DAY, "week").unit).toBe("week");
    expect(unitChoice(30 * DAY, "year").unit).toBe("year");
    expect(unitChoice(30 * DAY, "hour").unit).toBe("day");
  });
});

describe("useMetricValue", () => {
  test("visits are counted and formatted for the region, with active time beside them", () => {
    const value = renderHookWithProviders(() => useMetricValue("visits")).result.current;
    expect(value({ visits: 12_345, activeMs: 60_000 })).toEqual({
      value: 12_345,
      display: "12,345",
      secondary: "1m",
    });
  });

  test("active time is a duration, and unmeasured rows count as zero but show a dash", () => {
    const value = renderHookWithProviders(() => useMetricValue("active")).result.current;
    expect(value({ visits: 3, activeMs: 5_400_000 })).toEqual({
      value: 5_400_000,
      display: "1h 30m",
      secondary: "3",
    });
    expect(value({ visits: 3, activeMs: null })).toEqual({
      value: 0,
      display: "—",
      secondary: "3",
    });
  });

  test("follows the display language", () => {
    const prefs = { ...TEST_PREFERENCES, language: "de" as const, regionFormat: "de-DE" };
    const visits = renderHookWithProviders(() => useMetricValue("visits"), { prefs }).result
      .current;
    const active = renderHookWithProviders(() => useMetricValue("active"), { prefs }).result
      .current;
    expect(visits({ visits: 12_345, activeMs: null }).display).toBe("12.345");
    expect(active({ visits: 0, activeMs: 300_000 }).display).toBe("5 Min.");
  });
});
