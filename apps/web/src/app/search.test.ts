import { describe, expect, test } from "bun:test";
import { Type } from "@sinclair/typebox";
import { GlobalSearch, RANGES, resolveRange, searchValidator } from "./search.ts";

const validate = searchValidator(
  Type.Composite([
    GlobalSearch,
    Type.Object({
      page: Type.Optional(Type.Integer({ minimum: 1 })),
      open: Type.Optional(Type.Boolean()),
    }),
  ]),
);

describe("searchValidator", () => {
  test("keeps every valid param", () => {
    const search = {
      q: "site:github.com",
      range: "custom" as const,
      from: "2026-01-01",
      to: "2026-01-31",
      page: 2,
      open: true,
    };
    expect(validate(search)).toEqual(search);
  });

  test("drops each invalid param on its own and keeps the rest", () => {
    expect(
      validate({
        q: "react",
        range: "2w",
        from: "2026-1-1",
        to: "31.01.2026",
        page: 0,
        open: "maybe",
      }),
    ).toEqual({ q: "react" });
    expect(validate({ q: "x".repeat(2001), range: "7d" })).toEqual({ range: "7d" });
  });

  test("drops params no schema knows", () => {
    expect(validate({ range: "all", utm_source: "mail", tabs: true })).toEqual({ range: "all" });
  });

  test("an empty URL is valid", () => {
    expect(validate({})).toEqual({});
  });

  test("converts values the URL parser typed differently", () => {
    // The router parses ?q=2026 as a number and ?page=3 may arrive as a string.
    expect(validate({ q: 2026, page: "3", open: "true" })).toEqual({
      q: "2026",
      page: 3,
      open: true,
    });
  });

  test("every range key is accepted", () => {
    for (const range of RANGES) expect(validate({ range })).toEqual({ range });
  });
});

const NOW = Date.UTC(2026, 11, 7, 12);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

describe("resolveRange", () => {
  test.each([
    ["24h", DAY],
    ["7d", 7 * DAY],
    ["30d", 30 * DAY],
    ["90d", 90 * DAY],
    ["1y", 365 * DAY],
  ] as const)("%s reaches back from now and stays open-ended", (range, span) => {
    expect(resolveRange({ range }, "all", "UTC", NOW)).toEqual({
      key: range,
      from: NOW - span,
      to: undefined,
    });
  });

  test("the fallback applies without a range in the URL", () => {
    expect(resolveRange({}, "30d", "UTC", NOW)).toEqual({
      key: "30d",
      from: NOW - 30 * DAY,
      to: undefined,
    });
    expect(resolveRange({}, "all", "UTC", NOW)).toEqual({
      key: "all",
      from: undefined,
      to: undefined,
    });
  });

  test("all time ignores stale custom dates", () => {
    expect(resolveRange({ range: "all", from: "2026-01-01" }, "7d", "UTC", NOW)).toEqual({
      key: "all",
      from: undefined,
      to: undefined,
    });
  });

  test("a custom range covers whole days in the user's zone, `to` inclusive", () => {
    expect(
      resolveRange(
        { range: "custom", from: "2026-07-01", to: "2026-07-02" },
        "all",
        "Europe/Vienna",
        NOW,
      ),
    ).toEqual({
      key: "custom",
      from: Date.UTC(2026, 5, 30, 22),
      to: Date.UTC(2026, 6, 2, 22),
    });
  });

  test("a custom range ends at the next local midnight across DST changes", () => {
    // Vienna leaves summer time on 2026-10-25 (25-hour day) and enters it on 2026-03-29 (23 hours).
    const end = (day: string) =>
      resolveRange({ range: "custom", to: day }, "all", "Europe/Vienna", NOW).to;
    expect(end("2026-10-25")).toBe(Date.UTC(2026, 9, 25, 23));
    expect(end("2026-03-29")).toBe(Date.UTC(2026, 2, 29, 22));
  });

  test("a custom range with one side open", () => {
    expect(resolveRange({ range: "custom", from: "2026-07-01" }, "all", "UTC", NOW)).toEqual({
      key: "custom",
      from: Date.UTC(2026, 6, 1),
      to: undefined,
    });
    expect(resolveRange({ range: "custom", to: "2026-07-01" }, "all", "UTC", NOW)).toEqual({
      key: "custom",
      from: undefined,
      to: Date.UTC(2026, 6, 2),
    });
    expect(resolveRange({ range: "custom" }, "all", "UTC", NOW)).toEqual({
      key: "custom",
      from: undefined,
      to: undefined,
    });
  });
});
