import { zonedToUtc } from "@hb/shared/format";

export const ZOOMS = ["hour", "day", "week", "month"] as const;
export type Zoom = (typeof ZOOMS)[number];

/** What the timeline is pointed at: a day in the user's zone and, for the hour zoom, its hour. */
export type Anchor = { day: string; hour: number };

/** The instants [from, to) on screen and the calendar days they cover. */
export type TimeWindow = { from: number; to: number; firstDay: string; lastDay: string };

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** Week and month draw thousands of entries at a pixel or less, so the server groups them into steps of this length. */
export const RESOLUTION: Partial<Record<Zoom, number>> = { week: 15 * MINUTE, month: HOUR };

export const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function dayParts(day: string) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) throw new Error(`Invalid day ${day}`);
  return { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) };
}

function isoOf(utcMidnight: number) {
  return new Date(utcMidnight).toISOString().slice(0, 10);
}

function addDays(day: string, delta: number): string {
  const { y, m, d } = dayParts(day);
  return isoOf(Date.UTC(y, m - 1, d + delta));
}

/** Same day of the month `delta` months away, clamped to that month's length (Jan 31 + 1 month = Feb 28). */
function addMonths(day: string, delta: number): string {
  const { y, m, d } = dayParts(day);
  const length = new Date(Date.UTC(y, m - 1 + delta + 1, 0)).getUTCDate();
  return isoOf(Date.UTC(y, m - 1 + delta, Math.min(d, length)));
}

function startOf(day: string, timeZone: string, hour = 0) {
  const { y, m, d } = dayParts(day);
  return zonedToUtc(y, m, d, hour, 0, timeZone);
}

function weekStart(day: string, weekStartsOn: 0 | 1) {
  const { y, m, d } = dayParts(day);
  const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return addDays(day, -((weekday - weekStartsOn + 7) % 7));
}

function daysWindow(firstDay: string, days: number, timeZone: string): TimeWindow {
  const lastDay = addDays(firstDay, days - 1);
  return {
    from: startOf(firstDay, timeZone),
    to: startOf(addDays(lastDay, 1), timeZone),
    firstDay,
    lastDay,
  };
}

/** Wall-clock hour, day, week or month of the anchor; a repeated DST hour lasts two, a skipped one shows the next. */
export function zoomWindow(
  zoom: Zoom,
  anchor: Anchor,
  timeZone: string,
  weekStartsOn: 0 | 1,
): TimeWindow {
  if (zoom === "hour") {
    const from = startOf(anchor.day, timeZone, anchor.hour);
    const to =
      anchor.hour === 23
        ? startOf(addDays(anchor.day, 1), timeZone)
        : startOf(anchor.day, timeZone, anchor.hour + 1);
    return { from, to: Math.max(to, from + HOUR), firstDay: anchor.day, lastDay: anchor.day };
  }
  if (zoom === "day") return daysWindow(anchor.day, 1, timeZone);
  if (zoom === "week") return daysWindow(weekStart(anchor.day, weekStartsOn), 7, timeZone);
  const { y, m } = dayParts(anchor.day);
  const length = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return daysWindow(isoOf(Date.UTC(y, m - 1, 1)), length, timeZone);
}

/** The anchor one zoom unit earlier or later, never past `today`. */
export function shiftAnchor(zoom: Zoom, anchor: Anchor, delta: -1 | 1, today: string): Anchor {
  let next: Anchor;
  if (zoom === "hour") {
    const hour = anchor.hour + delta;
    next =
      hour < 0
        ? { day: addDays(anchor.day, -1), hour: 23 }
        : hour > 23
          ? { day: addDays(anchor.day, 1), hour: 0 }
          : { day: anchor.day, hour };
  } else if (zoom === "month") {
    next = { ...anchor, day: addMonths(anchor.day, delta) };
  } else {
    next = { ...anchor, day: addDays(anchor.day, zoom === "week" ? 7 * delta : delta) };
  }
  return next.day > today ? { ...next, day: today } : next;
}

const TICK_HOURS = [0, 3, 6, 9, 12, 15, 18, 21];
// Eight time labels don't fit side by side on a phone.
const NARROW_TICK_HOURS = [0, 8, 16];

/** Instants of the time labels of the hour and day zoom. */
export function timeTicks(
  zoom: "hour" | "day",
  view: TimeWindow,
  timeZone: string,
  narrow: boolean,
): number[] {
  if (zoom === "day") {
    return (narrow ? NARROW_TICK_HOURS : TICK_HOURS).map((h) =>
      startOf(view.firstDay, timeZone, h),
    );
  }
  const step = (narrow ? 20 : 10) * MINUTE * Math.round((view.to - view.from) / HOUR);
  const ticks: number[] = [];
  for (let at = view.from; at < view.to; at += step) ticks.push(at);
  return ticks;
}

/** The calendar days of the week and month zoom, each with its own length (23 or 25 hours on DST days). */
export function dayColumns(view: TimeWindow, timeZone: string) {
  const columns: { day: string; start: number; end: number }[] = [];
  for (let day = view.firstDay; day <= view.lastDay; day = addDays(day, 1)) {
    columns.push({ day, start: startOf(day, timeZone), end: startOf(addDays(day, 1), timeZone) });
  }
  return columns;
}
