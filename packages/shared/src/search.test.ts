import { describe, expect, test } from "bun:test";
import {
  keyValues,
  parseSearch,
  quoteValue,
  setKeyValues,
  SOURCE_FILTERS,
  type SearchErrorCode,
} from "./search.ts";
import { BROWSERS, TRANSITIONS } from "./telemetry.ts";

const kinds = (q: string) =>
  parseSearch(q).terms.map((t) => [
    t.kind,
    "value" in t ? t.value : "ms" in t ? t.ms : t.hour,
    t.negated,
  ]);

describe("parseSearch", () => {
  test("bare terms, phrases and exclusions", () => {
    expect(kinds('react "type checking" -angular')).toEqual([
      ["text", "react", false],
      ["text", "type checking", false],
      ["text", "angular", true],
    ]);
  });

  test("keys, alias site: and the optional and keyword", () => {
    expect(kinds("device:xyz and site:github.com AND title:typescript")).toEqual([
      ["device", "xyz", false],
      ["domain", "github.com", false],
      ["title", "typescript", false],
    ]);
    expect(kinds('"and"')).toEqual([["text", "and", false]]);
  });

  test("quoted device names and repeated keys", () => {
    expect(kinds('device:"Work laptop" device:phone -host:a.com')).toEqual([
      ["device", "Work laptop", false],
      ["device", "phone", false],
      ["host", "a.com", true],
    ]);
  });

  test("durations with units and operators", () => {
    expect(kinds("duration:>300s duration:<5m duration:>=1h duration:90")).toEqual([
      ["duration", 300_000, false],
      ["duration", 300_000, false],
      ["duration", 3_600_000, false],
      ["duration", 90_000, false],
    ]);
    const d = parseSearch("duration:<5m").terms[0];
    expect(d?.kind === "duration" && d.op).toBe("<");
  });

  test("unknown keys stay text (URLs with a scheme)", () => {
    expect(kinds("https://x.com url:/pull/")).toEqual([
      ["text", "https://x.com", false],
      ["url", "/pull/", false],
    ]);
  });

  test("reports invalid values with positions", () => {
    const r = parseSearch('after:yesterday browser:firefox duration:abc "open');
    expect(r.errors.map((e) => e.code)).toEqual([
      "invalid_date",
      "invalid_browser",
      "invalid_duration",
      "unterminated_quote",
    ]);
    expect(r.errors[0]).toMatchObject({ start: 0, end: 15 });
  });

  test("dates and enum filters", () => {
    expect(
      kinds("after:2026-01-01 before:2026-02-01T10:30 type:typed source:synced browser:Brave"),
    ).toEqual([
      ["after", "2026-01-01", false],
      ["before", "2026-02-01T10:30", false],
      ["type", "typed", false],
      ["source", "synced", false],
      ["browser", "brave", false],
    ]);
  });

  test("weekdays by abbreviation or name, hours of the day", () => {
    expect(
      kinds("weekday:mon weekday:Tues weekday:SATURDAY -weekday:sun hour:0 hour:09 hour:23"),
    ).toEqual([
      ["weekday", "mon", false],
      ["weekday", "tue", false],
      ["weekday", "sat", false],
      ["weekday", "sun", true],
      ["hour", 0, false],
      ["hour", 9, false],
      ["hour", 23, false],
    ]);
  });
});

describe("setKeyValues", () => {
  test("rewrites positive terms of one key and quotes names", () => {
    const q = setKeyValues("react device:a -device:b site:x.com", "device", ["Work laptop", "c"]);
    expect(q).toBe('react -device:b site:x.com device:"Work laptop" device:c');
    expect(keyValues(q, "device")).toEqual(["Work laptop", "c"]);
  });

  test("handles the site alias", () => {
    expect(setKeyValues("site:a.com foo", "domain", [])).toBe("foo");
  });

  test("adds to an empty query and removes every positive value", () => {
    expect(setKeyValues("", "browser", ["edge", "brave"])).toBe("browser:edge browser:brave");
    expect(setKeyValues("x  device:a   device:b y", "device", [])).toBe("x y");
  });

  test("replaces the weekday and hour of a drill-down", () => {
    const q = setKeyValues(
      setKeyValues("site:a.com weekday:fri hour:3", "weekday", ["mon"]),
      "hour",
      ["14"],
    );
    expect(q).toBe("site:a.com weekday:mon hour:14");
  });

  test("keeps exclusions of the same key and other keys untouched", () => {
    expect(setKeyValues("-browser:edge browser:chrome site:a.com", "browser", ["brave"])).toBe(
      "-browser:edge site:a.com browser:brave",
    );
  });

  test("round-trips through keyValues, including names that need quotes", () => {
    for (const values of [["Work laptop"], ["and", "x"], ['Bob\'s "big" PC'], []]) {
      const q = setKeyValues("react", "device", values);
      expect(keyValues(q, "device")).toEqual(values.map((v) => v.replaceAll('"', "")));
    }
  });
});

describe("parseSearch: every key", () => {
  test.each([
    ["domain:github.com", "domain", "github.com"],
    ["site:github.com", "domain", "github.com"],
    ["host:docs.github.com", "host", "docs.github.com"],
    ["title:Release", "title", "Release"],
    ["url:/pull/", "url", "/pull/"],
    ["device:laptop", "device", "laptop"],
    ['profile:"Work profile"', "profile", "Work profile"],
    ["category:News", "category", "News"],
    ["after:2026-01-01", "after", "2026-01-01"],
    ["before:2026-02-01T10:30:45", "before", "2026-02-01T10:30:45"],
  ])("%s", (q, kind, value) => {
    const { terms, errors } = parseSearch(q);
    expect(errors).toEqual([]);
    expect(terms.map((t) => [t.kind, "value" in t ? t.value : null, t.start, t.end])).toEqual([
      [kind, value, 0, q.length],
    ]);
  });

  test("keys are case-insensitive, values keep their case except enums", () => {
    expect(kinds("SITE:GitHub.com Title:Hello BROWSER:EDGE Source:Import TYPE:Typed")).toEqual([
      ["domain", "GitHub.com", false],
      ["title", "Hello", false],
      ["browser", "edge", false],
      ["source", "import", false],
      ["type", "typed", false],
    ]);
  });

  test("every browser, transition and source value is accepted", () => {
    for (const b of BROWSERS) expect(kinds(`browser:${b}`)).toEqual([["browser", b, false]]);
    for (const t of TRANSITIONS) expect(kinds(`type:${t}`)).toEqual([["type", t, false]]);
    for (const s of SOURCE_FILTERS) expect(kinds(`source:${s}`)).toEqual([["source", s, false]]);
  });

  test("duration operators, units and decimals", () => {
    const durations = parseSearch("duration:1.5h duration:5M duration:=10ms duration:<=2m").terms;
    expect(durations.map((t) => (t.kind === "duration" ? [t.op, t.ms] : null))).toEqual([
      [">=", 5_400_000],
      [">=", 300_000],
      ["=", 10],
      ["<=", 120_000],
    ]);
  });
});

describe("parseSearch: negation, phrases and and", () => {
  test("negated phrases and keyed terms", () => {
    expect(parseSearch('-"foo bar" -device:"Work laptop" -duration:>1m').terms).toEqual([
      { start: 0, end: 10, negated: true, kind: "text", value: "foo bar", phrase: true },
      { start: 11, end: 32, negated: true, kind: "device", value: "Work laptop" },
      { start: 33, end: 46, negated: true, kind: "duration", op: ">", ms: 60_000 },
    ]);
  });

  test("a lone dash is text, not a negation", () => {
    expect(kinds("a - b")).toEqual([
      ["text", "a", false],
      ["text", "-", false],
      ["text", "b", false],
    ]);
  });

  test("and in any case joins terms; quoted or negated it is text", () => {
    expect(kinds("a And b aNd c")).toEqual([
      ["text", "a", false],
      ["text", "b", false],
      ["text", "c", false],
    ]);
    expect(kinds('-and "AND"')).toEqual([
      ["text", "and", true],
      ["text", "AND", false],
    ]);
    expect(kinds('device:"and"')).toEqual([["device", "and", false]]);
  });

  test("phrases may contain search keywords literally", () => {
    expect(parseSearch('"site:example.com and more"').terms).toEqual([
      {
        start: 0,
        end: 27,
        negated: false,
        kind: "text",
        value: "site:example.com and more",
        phrase: true,
      },
    ]);
  });

  test("an empty or whitespace-only query has no terms", () => {
    expect(parseSearch("")).toEqual({ terms: [], errors: [] });
    expect(parseSearch("  \t ")).toEqual({ terms: [], errors: [] });
    expect(parseSearch('""')).toEqual({ terms: [], errors: [] });
  });
});

describe("parseSearch: errors", () => {
  test.each<[string, SearchErrorCode]>([
    ["site:", "empty_value"],
    ['device:""', "empty_value"],
    ['device:"  "', "empty_value"],
    ["after:2026-13-01", "invalid_date"],
    ["after:2026-02-30", "invalid_date"],
    ["after:2026-02-29", "invalid_date"],
    ["before:2026-01-01T24:00", "invalid_date"],
    ["before:2026-01-01T10:60", "invalid_date"],
    ["after:01.02.2026", "invalid_date"],
    ["duration:>", "invalid_duration"],
    ["duration:5d", "invalid_duration"],
    ["duration:<>5", "invalid_duration"],
    ["browser:firefox", "invalid_browser"],
    ["type:teleport", "invalid_type"],
    ["source:cloud", "invalid_source"],
    ["weekday:mo", "invalid_weekday"],
    ["weekday:monx", "invalid_weekday"],
    ["weekday:1", "invalid_weekday"],
    ["hour:24", "invalid_hour"],
    ["hour:-1", "invalid_hour"],
    ["hour:9am", "invalid_hour"],
    ["hour:100", "invalid_hour"],
  ])("%s is %s", (q, code) => {
    expect(parseSearch(q)).toEqual({ terms: [], errors: [{ start: 0, end: q.length, code }] });
  });

  test("leap days and the last day of a month are valid dates", () => {
    expect(kinds("after:2028-02-29 before:2026-04-30T23:59:59")).toEqual([
      ["after", "2028-02-29", false],
      ["before", "2026-04-30T23:59:59", false],
    ]);
  });

  test("error spans point into the query, including the negation", () => {
    const q = "react -browser:netscape title:ok";
    const { errors, terms } = parseSearch(q);
    expect(errors).toEqual([{ start: 6, end: 23, code: "invalid_browser" }]);
    expect(q.slice(6, 23)).toBe("-browser:netscape");
    expect(terms.map((t) => t.kind)).toEqual(["text", "title"]);
  });

  test("an unterminated quoted value is reported and still searched for", () => {
    expect(parseSearch('device:"Work lap')).toEqual({
      terms: [{ start: 0, end: 16, negated: false, kind: "device", value: "Work lap" }],
      errors: [{ start: 0, end: 16, code: "unterminated_quote" }],
    });
  });
});

describe("quoteValue", () => {
  test.each([
    ["laptop", "laptop"],
    ["Work laptop", '"Work laptop"'],
    ["tab\there", '"tab\there"'],
    ['say "hi"', '"say hi"'],
    ["and", '"and"'],
    ["AND", '"AND"'],
    ["android", "android"],
  ])("%p becomes %s", (value, quoted) => {
    expect(quoteValue(value)).toBe(quoted);
  });
});
