import { describe, expect, test } from "bun:test";
import { Value } from "@sinclair/typebox/value";
import {
  DATE_STYLES,
  DEFAULT_DISPLAY,
  DEFAULT_PREFERENCES,
  DisplayPreferences,
  HISTORY_COLUMNS,
  NUMBER_FORMATS,
  parseDisplay,
  parsePreferences,
  Preferences,
} from "./preferences.ts";

describe("defaults", () => {
  test("satisfy their own schemas", () => {
    expect(Value.Check(Preferences, DEFAULT_PREFERENCES)).toBe(true);
    expect(Value.Check(DisplayPreferences, DEFAULT_DISPLAY)).toBe(true);
  });

  test("follow the system theme and language, keep the local network and fragments out", () => {
    expect(DEFAULT_PREFERENCES).toMatchObject({
      theme: "system",
      language: "system",
      regionFormat: "",
      timeZone: "",
      retentionDays: null,
      sessionGapMinutes: 30,
      keepFragment: false,
      excludeLocalNetwork: true,
    });
  });

  test("the display defaults are the display part of the preferences", () => {
    const {
      theme,
      language,
      regionFormat,
      dateStyle,
      numberFormat,
      hourCycle,
      weekStart,
      timeZone,
    } = DEFAULT_PREFERENCES;
    expect(DEFAULT_DISPLAY).toEqual({
      theme,
      language,
      regionFormat,
      dateStyle,
      numberFormat,
      hourCycle,
      weekStart,
      timeZone,
    });
  });
});

describe("parseDisplay", () => {
  test("keeps every known value", () => {
    const display: DisplayPreferences = {
      ...DEFAULT_DISPLAY,
      theme: "dark",
      dateStyle: "dmy-dot",
      numberFormat: "apostrophe-dot",
      timeZone: "Europe/Vienna",
    };
    expect(parseDisplay(display)).toEqual(display);
  });

  test("an unknown value falls back to its default, the others are kept", () => {
    expect(
      parseDisplay({
        ...DEFAULT_DISPLAY,
        language: "de",
        dateStyle: "ymd-slash-from-the-future",
        numberFormat: 7,
        theme: "neon",
        hourCycle: "h23",
      }),
    ).toEqual({ ...DEFAULT_DISPLAY, language: "de", hourCycle: "h23" });
    expect(parseDisplay({ dateStyle: "x" }).dateStyle).toBe("region");
  });

  test("anything but an object yields the defaults", () => {
    for (const value of [undefined, null, "dark", 1, []])
      expect(parseDisplay(value)).toEqual(DEFAULT_DISPLAY);
  });
});

describe("parsePreferences", () => {
  test("nothing stored yields the defaults", () => {
    expect(parsePreferences(null)).toEqual(DEFAULT_PREFERENCES);
    expect(parsePreferences("")).toEqual(DEFAULT_PREFERENCES);
  });

  test("fields missing from older stored JSON take their defaults", () => {
    expect(parsePreferences('{"theme":"dark","columns":["title"]}')).toEqual({
      ...DEFAULT_PREFERENCES,
      theme: "dark",
      columns: ["title"],
    });
  });

  test("values stored before the date and number format choices stay valid", () => {
    expect(parsePreferences('{"dateStyle":"iso","hourCycle":"h23"}')).toEqual({
      ...DEFAULT_PREFERENCES,
      dateStyle: "iso",
      hourCycle: "h23",
      numberFormat: "region",
    });
  });

  test("unknown stored fields are dropped", () => {
    expect(parsePreferences('{"legacyFlag":true}')).toEqual(DEFAULT_PREFERENCES);
  });

  test("every column at once is allowed", () => {
    const json = JSON.stringify({ columns: HISTORY_COLUMNS });
    expect(parsePreferences(json).columns).toEqual([...HISTORY_COLUMNS]);
  });

  test.each([
    ["theme", "blue"],
    ["language", "fr"],
    ["dateStyle", "long"],
    ["dateStyle", "DD.MM.YYYY"],
    ["numberFormat", "1,234.5"],
    ["numberFormat", "comma"],
    ["hourCycle", "h24"],
    ["weekStart", "sat"],
    ["regionFormat", "x".repeat(36)],
    ["timeZone", "x".repeat(65)],
    ["columns", ["time", "favicon"]],
    ["columns", [...HISTORY_COLUMNS, "time"]],
    ["retentionDays", 0],
    ["retentionDays", 36_501],
    ["sessionGapMinutes", 0],
    ["sessionGapMinutes", 1441],
    ["keepFragment", "yes"],
  ])("rejects %s = %p", (key, value) => {
    expect(() => parsePreferences(JSON.stringify({ [key]: value }))).toThrow();
  });

  test.each([
    ["retentionDays", 1],
    ["retentionDays", 36_500],
    ["sessionGapMinutes", 1],
    ["sessionGapMinutes", 1440],
    ["regionFormat", "de-AT"],
    ...DATE_STYLES.map((v) => ["dateStyle", v] as const),
    ...NUMBER_FORMATS.map((v) => ["numberFormat", v] as const),
    ["timeZone", "America/Argentina/Buenos_Aires"],
  ])("accepts %s = %p", (key, value) => {
    expect(parsePreferences(JSON.stringify({ [key]: value }))).toMatchObject({ [key]: value });
  });

  test("stored values of a convertible type are converted rather than rejected", () => {
    expect(parsePreferences('{"retentionDays":"30","keepFragment":"true"}')).toMatchObject({
      retentionDays: 30,
      keepFragment: true,
    });
    expect(parsePreferences('{"sessionGapMinutes":1.5}').sessionGapMinutes).toBe(1);
  });

  test("malformed JSON throws", () => {
    expect(() => parsePreferences("{")).toThrow(SyntaxError);
  });
});
