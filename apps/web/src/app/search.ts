import { Type, type Static, type TObject } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { parseLocalDateTime, zonedToUtc } from "@hb/shared/format";
import { literals } from "@hb/shared/telemetry";

export const RANGES = ["24h", "7d", "30d", "90d", "1y", "all", "custom"] as const;
export type RangeKey = (typeof RANGES)[number];

/** Global search params shared by every page: the query string and the date range. */
export const GlobalSearch = Type.Object({
  q: Type.Optional(Type.String({ maxLength: 2000 })),
  range: Type.Optional(literals(RANGES)),
  /** YYYY-MM-DD in the user's time zone, inclusive; used when range = custom. */
  from: Type.Optional(Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}$" })),
  to: Type.Optional(Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}$" })),
});
export type GlobalSearch = Static<typeof GlobalSearch>;

/** The global search params only, so page-own params (sort, unit) don't leak into other pages. */
export function globalOnly(s: GlobalSearch): GlobalSearch {
  return { q: s.q, range: s.range, from: s.from, to: s.to };
}

/** validateSearch for TanStack Router: each invalid param is dropped instead of breaking the page. */
export function searchValidator<S extends TObject>(schema: S) {
  return (raw: Record<string, unknown>): Static<S> => {
    const valid: Record<string, unknown> = {};
    for (const [key, prop] of Object.entries(schema.properties)) {
      if (raw[key] === undefined) continue;
      const value = Value.Convert(prop, raw[key]);
      // The router merges the raw params into the result, so a dropped key must stay, as undefined.
      valid[key] = Value.Check(prop, value) ? value : undefined;
    }
    return Value.Parse(schema, valid);
  };
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const SPAN: Record<Exclude<RangeKey, "all" | "custom">, number> = {
  "24h": DAY,
  "7d": 7 * DAY,
  "30d": 30 * DAY,
  "90d": 90 * DAY,
  "1y": 365 * DAY,
};

/** Start of the day after `day` (YYYY-MM-DD); not `day + 24h`, which is off by an hour on DST changes. */
function nextMidnight(day: string, timeZone: string): number | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  return m ? zonedToUtc(Number(m[1]), Number(m[2]), Number(m[3]) + 1, 0, 0, timeZone) : undefined;
}

/** Resolves the URL's range to epoch ms; `to` of a custom range is the end of that day. */
export function resolveRange(
  s: GlobalSearch,
  fallback: RangeKey,
  timeZone: string,
  now = Date.now(),
) {
  const key = s.range ?? fallback;
  if (key === "custom") {
    const from = s.from ? parseLocalDateTime(s.from, timeZone) : null;
    return { key, from: from ?? undefined, to: s.to ? nextMidnight(s.to, timeZone) : undefined };
  }
  if (key === "all") return { key, from: undefined, to: undefined };
  return { key, from: now - SPAN[key], to: undefined };
}
