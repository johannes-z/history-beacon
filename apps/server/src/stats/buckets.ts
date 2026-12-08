import { zonedParts, zonedToUtc } from "@hb/shared/format";

export type BucketUnit = "hour" | "day" | "week" | "month" | "year";
type Bucket = { key: string; start: number; end: number };

const pad = (n: number) => String(n).padStart(2, "0");
const MAX_BUCKETS = 2000;

/** Calendar buckets in the user's zone (DST-aware); SQLite never applies a time zone itself. */
export function buckets(
  from: number,
  to: number,
  unit: BucketUnit,
  timeZone: string,
  weekStartsOn: 0 | 1,
): Bucket[] {
  const p = zonedParts(from, timeZone);
  let y = p.year;
  let m = p.month;
  let d = p.day;
  let h = unit === "hour" ? p.hour : 0;
  if (unit === "week") d -= (p.weekday - weekStartsOn + 7) % 7;
  if (unit === "month" || unit === "year") d = 1;
  if (unit === "year") m = 1;
  const normalize = () => {
    // Date.UTC normalizes out-of-range fields (day 32 → next month, day 0 → previous month).
    const norm = new Date(Date.UTC(y, m - 1, d, h));
    y = norm.getUTCFullYear();
    m = norm.getUTCMonth() + 1;
    d = norm.getUTCDate();
    h = norm.getUTCHours();
  };
  normalize();

  const out: Bucket[] = [];
  let start = zonedToUtc(y, m, d, h, 0, timeZone);
  while (start < to && out.length < MAX_BUCKETS) {
    const key =
      unit === "hour"
        ? `${y}-${pad(m)}-${pad(d)}T${pad(h)}`
        : unit === "month"
          ? `${y}-${pad(m)}`
          : unit === "year"
            ? `${y}`
            : `${y}-${pad(m)}-${pad(d)}`;
    if (unit === "hour") h += 1;
    else if (unit === "day") d += 1;
    else if (unit === "week") d += 7;
    else if (unit === "month") m += 1;
    else y += 1;
    normalize();
    const end = zonedToUtc(y, m, d, h, 0, timeZone);
    out.push({ key, start, end });
    start = end;
  }
  return out;
}

/** Weekday (0 is Sunday) of a local-time SQL expression in ms; 1970-01-01 was a Thursday. */
export const weekdaySql = (local: string) => `((${local} / 86400000) + 4) % 7`;
export const hourSql = (local: string) => `(${local} / 3600000) % 24`;

/** Segments of constant UTC offset over a range, for hour-of-day / weekday grouping in SQL. */
export function offsetSegments(from: number, to: number, timeZone: string) {
  const offsetAt = (ms: number) => {
    const p = zonedParts(ms, timeZone);
    return (
      Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) -
      Math.floor(ms / 1000) * 1000
    );
  };
  const segments: { start: number; end: number; offset: number }[] = [];
  const hour = 3_600_000;
  let start = from;
  let offset = offsetAt(from);
  // Sample daily and refine hourly around a change: offsets only change on hour boundaries.
  for (let day = from; day < to; day += 24 * hour) {
    const next = Math.min(day + 24 * hour, to);
    if (offsetAt(next) === offset) continue;
    for (let t = Math.floor(day / hour) * hour + hour; t <= next; t += hour) {
      const at = Math.min(t, next);
      const o = offsetAt(at);
      if (o !== offset) {
        segments.push({ start, end: at, offset });
        start = at;
        offset = o;
      }
    }
  }
  segments.push({ start, end: to, offset });
  return segments;
}
