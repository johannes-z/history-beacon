import { describe, expect, test } from "bun:test";
import {
  createFormatter,
  formatDuration,
  isoDay,
  parseLocalDateTime,
  regionWeekStart,
  resolveLocale,
  zonedParts,
  zonedToUtc,
} from "./format.ts";
import {
  DATE_STYLES,
  DEFAULT_DISPLAY,
  NUMBER_FORMATS,
  type DateStyle,
  type NumberFormatPreference,
} from "./preferences.ts";
import { createTranslator, resolveLanguage } from "./i18n.ts";
import { detectedDeviceName } from "./device.ts";

describe("formatting", () => {
  test("durations in en and de", () => {
    expect(formatDuration(null, "en")).toBe("—");
    expect(formatDuration(45_000, "en")).toBe("45s");
    expect(formatDuration(4_320_000, "en")).toBe("1h 12m");
    expect(formatDuration(4_320_000, "de")).toBe("1 Std. 12 Min.");
    expect(formatDuration(3_600_000, "de")).toBe("1 Std.");
  });

  test("ISO date style, 12/24 h and time zone", () => {
    const ms = Date.UTC(2026, 2, 29, 13, 5);
    const iso = createFormatter(
      {
        ...DEFAULT_DISPLAY,
        dateStyle: "iso",
        hourCycle: "h23",
        timeZone: "Europe/Vienna",
        regionFormat: "de-AT",
      },
      "de",
      [],
    );
    expect(iso.dateTime(ms)).toBe("2026-03-29 15:05");
    const h12 = createFormatter(
      { ...DEFAULT_DISPLAY, hourCycle: "h12", timeZone: "UTC", regionFormat: "en-US" },
      "en",
      [],
    );
    expect(h12.time(ms)).toMatch(/01:05\s?PM/);
  });

  test("explicit date formats put day, month and year in their order, in the chosen zone", () => {
    // 23:30 UTC on Dec 31 is already Jan 1 in Vienna.
    const ms = Date.UTC(2026, 11, 31, 23, 30);
    const date = (dateStyle: DateStyle) =>
      createFormatter(
        { ...DEFAULT_DISPLAY, dateStyle, timeZone: "Europe/Vienna", regionFormat: "en-US" },
        "en",
        [],
      ).date(ms);
    expect(DATE_STYLES.map(date)).toEqual([
      "Jan 1, 2027",
      "2027-01-01",
      "01.01.2027",
      "01/01/2027",
      "01/01/2027",
      "01-01-2027",
      "01-01-2027",
    ]);
    const march = Date.UTC(2026, 2, 9, 12);
    const f = (dateStyle: DateStyle) =>
      createFormatter({ ...DEFAULT_DISPLAY, dateStyle, timeZone: "UTC" }, "en", []);
    expect(f("dmy-slash").date(march)).toBe("09/03/2026");
    expect(f("mdy-dash").dateTime(march)).toMatch(/^03-09-2026 /);
  });

  test("number formats swap the separators and group every number, also percentages", () => {
    const f = (numberFormat: NumberFormatPreference, regionFormat = "en-US") =>
      createFormatter({ ...DEFAULT_DISPLAY, numberFormat, regionFormat }, "en", []);
    expect(NUMBER_FORMATS.map((x) => f(x).number(1234567.5))).toEqual([
      "1,234,567.5",
      "1,234,567.5",
      "1.234.567,5",
      "1 234 567,5",
      "1'234'567.5",
    ]);
    expect(f("region", "de-DE").number(1234.5)).toBe("1.234,5");
    expect(f("comma-dot", "de-DE").number(1234.5)).toBe("1,234.5");
    // Spanish skips grouping for four digits; a chosen separator always groups.
    expect(f("region", "es-ES").number(1234)).toBe("1234");
    expect(f("dot-comma", "es-ES").number(1234)).toBe("1.234");
    expect(f("dot-comma").percent(12.34)).toBe("1.234%");
  });

  test("week start: explicit, region, and derived locale", () => {
    expect(
      createFormatter({ ...DEFAULT_DISPLAY, weekStart: "sun", regionFormat: "de-DE" }, "de", [])
        .weekStartsOn,
    ).toBe(0);
    expect(regionWeekStart("de-DE")).toBe(1);
    expect(regionWeekStart("en-US")).toBe(0);
    expect(createFormatter(DEFAULT_DISPLAY, "de", ["de-AT", "en-US"]).locale).toBe("de-AT");
  });

  test("local date parsing across a DST change", () => {
    // Vienna switches to CEST on 2026-03-29 at 02:00.
    expect(parseLocalDateTime("2026-03-28", "Europe/Vienna")).toBe(Date.UTC(2026, 2, 27, 23));
    expect(parseLocalDateTime("2026-03-30", "Europe/Vienna")).toBe(Date.UTC(2026, 2, 29, 22));
    expect(parseLocalDateTime("2026-03-29T12:00", "Europe/Vienna")).toBe(Date.UTC(2026, 2, 29, 10));
  });
});

describe("i18n", () => {
  test("interpolation and plurals", () => {
    const t = createTranslator(
      { hi: "Hello {name}", visits: { one: "{count} visit", other: "{count} visits" } },
      "en",
    );
    expect(t("hi", { name: "A" })).toBe("Hello A");
    expect(t("visits", { count: 1 })).toBe("1 visit");
    expect(t("visits", { count: 3 })).toBe("3 visits");
  });

  test("counts follow the number format; other numbers such as ids don't", () => {
    const format = createFormatter({ ...DEFAULT_DISPLAY, numberFormat: "dot-comma" }, "en", []);
    const t = createTranslator(
      { visits: { one: "{count} visit", other: "{count} visits" }, visit: "Visit #{id}" },
      "en",
      format.number,
    );
    expect(t("visits", { count: 12345 })).toBe("12.345 visits");
    expect(t("visits", { count: 1 })).toBe("1 visit");
    expect(t("visit", { id: 12345 })).toBe("Visit #12345");
  });

  test("language resolution", () => {
    expect(resolveLanguage("system", ["fr-FR", "de-AT"])).toBe("de");
    expect(resolveLanguage("system", ["fr-FR"])).toBe("en");
    expect(resolveLanguage("de", ["en-US"])).toBe("de");
  });
});

describe("device names", () => {
  test("detects browser and OS", () => {
    const brands = [
      { brand: "Chromium", version: "131" },
      { brand: "Not_A Brand", version: "24" },
    ];
    expect(detectedDeviceName({ isBrave: true, brands, os: "linux", platformVersion: null })).toBe(
      "Brave on Linux",
    );
    expect(
      detectedDeviceName({
        isBrave: false,
        brands: [...brands, { brand: "Microsoft Edge", version: "131" }],
        os: "win",
        platformVersion: "15.0.0",
      }),
    ).toBe("Edge on Windows 11");
    expect(
      detectedDeviceName({
        isBrave: false,
        brands: [...brands, { brand: "Google Chrome", version: "131" }],
        os: "win",
        platformVersion: "10.0.0",
      }),
    ).toBe("Chrome on Windows 10");
    expect(
      detectedDeviceName({
        isBrave: false,
        brands: [...brands, { brand: "Google Chrome", version: "131" }],
        os: "mac",
        platformVersion: "14.1",
      }),
    ).toBe("Chrome on macOS");
  });
});

describe("formatDuration", () => {
  test.each([
    [0, "0s", "0 Sek."],
    [499, "0s", "0 Sek."],
    [45_000, "45s", "45 Sek."],
    [59_499, "59s", "59 Sek."],
    [59_500, "1m", "1 Min."],
    [300_000, "5m", "5 Min."],
    [3_599_000, "59m", "59 Min."],
    [7_200_000, "2h", "2 Std."],
    [7_260_000, "2h 1m", "2 Std. 1 Min."],
    [90_000_000, "25h", "25 Std."],
  ])("%p ms is %s / %s", (ms, en, de) => {
    expect(formatDuration(ms, "en")).toBe(en);
    expect(formatDuration(ms, "de")).toBe(de);
  });

  test("missing durations show a dash in both languages", () => {
    expect(formatDuration(null, "de")).toBe("—");
  });
});

describe("createFormatter", () => {
  const ms = Date.UTC(2026, 2, 29, 13, 5);
  const utc = { ...DEFAULT_DISPLAY, timeZone: "UTC" };

  test("region styles for dates, times and numbers", () => {
    const en = createFormatter({ ...utc, regionFormat: "en-US" }, "en", []);
    expect(en.date(ms)).toBe("Mar 29, 2026");
    expect(en.number(1234.5)).toBe("1,234.5");
    expect(en.percent(0.5)).toBe("50%");
    expect(en.duration(4_320_000)).toBe("1h 12m");
    const de = createFormatter({ ...utc, regionFormat: "de-DE" }, "de", []);
    expect(de.date(ms)).toBe("29.03.2026");
    expect(de.time(ms)).toBe("13:05");
    expect(de.dateTime(ms)).toBe("29.03.2026 13:05");
    expect(de.number(1234.5)).toBe("1.234,5");
    expect(de.percent(0.5)).toMatch(/^50\s%$/);
    expect(de.duration(4_320_000)).toBe("1 Std. 12 Min.");
  });

  test("byte sizes pick a decimal unit and follow the number format", () => {
    const en = createFormatter({ ...utc, regionFormat: "en-US" }, "en", []);
    expect([0, 999, 1000, 1_540_000, 2_000_000_000].map(en.bytes)).toEqual([
      "0 byte",
      "999 byte",
      "1 kB",
      "1.5 MB",
      "2 GB",
    ]);
    const de = createFormatter({ ...utc, regionFormat: "de-DE" }, "de", []);
    expect(de.bytes(1_540_000)).toBe("1,5 MB");
  });

  test("percentages are rounded to whole numbers", () => {
    expect(createFormatter({ ...utc, regionFormat: "en-US" }, "en", []).percent(0.126)).toBe("13%");
  });

  test("an explicit hour cycle overrides the region", () => {
    const h23 = createFormatter({ ...utc, regionFormat: "en-US", hourCycle: "h23" }, "en", []);
    expect(h23.time(ms)).toBe("13:05");
    const h12 = createFormatter({ ...utc, regionFormat: "de-DE", hourCycle: "h12" }, "de", []);
    expect(h12.time(ms)).toMatch(/^01:05\s?PM$/);
  });

  test("ISO dates use the configured zone, also across midnight", () => {
    const late = Date.UTC(2026, 5, 30, 23, 30);
    const vienna = createFormatter(
      { ...utc, dateStyle: "iso", timeZone: "Europe/Vienna" },
      "en",
      [],
    );
    expect(vienna.date(late)).toBe("2026-07-01");
    const utcIso = createFormatter({ ...utc, dateStyle: "iso" }, "en", []);
    expect(utcIso.date(late)).toBe("2026-06-30");
  });

  test("an empty time zone uses the system zone", () => {
    const f = createFormatter({ ...DEFAULT_DISPLAY, timeZone: "" }, "en", []);
    expect(f.timeZone).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
    expect(createFormatter(utc, "en", []).timeZone).toBe("UTC");
  });

  test("week start: explicit Monday and region default", () => {
    expect(
      createFormatter({ ...utc, weekStart: "mon", regionFormat: "en-US" }, "en", []).weekStartsOn,
    ).toBe(1);
    expect(createFormatter({ ...utc, regionFormat: "en-US" }, "en", []).weekStartsOn).toBe(0);
    expect(createFormatter({ ...utc, regionFormat: "de-AT" }, "de", []).weekStartsOn).toBe(1);
  });
});

describe("resolveLocale", () => {
  test("an explicit region format wins", () => {
    expect(resolveLocale({ ...DEFAULT_DISPLAY, regionFormat: "en-GB" }, "de", ["de-AT"])).toBe(
      "en-GB",
    );
  });

  test("otherwise the first system locale of the language, else the bare language", () => {
    expect(resolveLocale(DEFAULT_DISPLAY, "en", ["de-AT", "en-GB", "en-US"])).toBe("en-GB");
    expect(resolveLocale(DEFAULT_DISPLAY, "de", ["DE-ch"])).toBe("DE-ch");
    expect(resolveLocale(DEFAULT_DISPLAY, "de", ["en-US"])).toBe("de");
  });
});

describe("time zones", () => {
  test("zonedParts gives the wall clock and weekday in a zone", () => {
    // 2026-03-29 is a Sunday; 23:30 UTC is already Monday 01:30 in Vienna (CEST).
    const ms = Date.UTC(2026, 2, 29, 23, 30, 15);
    expect(zonedParts(ms, "UTC")).toEqual({
      year: 2026,
      month: 3,
      day: 29,
      hour: 23,
      minute: 30,
      second: 15,
      weekday: 0,
    });
    expect(zonedParts(ms, "Europe/Vienna")).toMatchObject({ day: 30, hour: 1, weekday: 1 });
  });

  test("isoDay pads and follows the zone", () => {
    expect(isoDay(Date.UTC(2026, 0, 5, 3), "UTC")).toBe("2026-01-05");
    expect(isoDay(Date.UTC(2026, 0, 5, 3), "America/Los_Angeles")).toBe("2026-01-04");
  });

  test("zonedToUtc uses the offset in effect at the wall-clock time", () => {
    expect(zonedToUtc(2026, 1, 15, 12, 0, "Europe/Vienna")).toBe(Date.UTC(2026, 0, 15, 11));
    expect(zonedToUtc(2026, 7, 15, 12, 0, "Europe/Vienna")).toBe(Date.UTC(2026, 6, 15, 10));
    expect(zonedToUtc(2026, 7, 15, 12, 0, "UTC")).toBe(Date.UTC(2026, 6, 15, 12));
    // Vienna returns to CET on 2026-10-25 at 03:00, so that day has 25 hours.
    const day = parseLocalDateTime("2026-10-25", "Europe/Vienna");
    const next = parseLocalDateTime("2026-10-26", "Europe/Vienna");
    expect(day !== null && next !== null && next - day).toBe(25 * 3_600_000);
  });

  test("parseLocalDateTime rejects other formats", () => {
    expect(parseLocalDateTime("2026-1-5", "UTC")).toBeNull();
    expect(parseLocalDateTime("yesterday", "UTC")).toBeNull();
    expect(parseLocalDateTime("", "UTC")).toBeNull();
  });
});
