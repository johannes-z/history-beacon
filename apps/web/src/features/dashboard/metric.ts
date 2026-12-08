import { useDisplay } from "../../app/display.tsx";

export const METRICS = ["visits", "active"] as const;
export type Metric = (typeof METRICS)[number];

export const UNITS = ["hour", "day", "week", "month", "year"] as const;
export type Unit = (typeof UNITS)[number];

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const UNIT_MS: Record<Unit, number> = {
  hour: HOUR,
  day: DAY,
  week: 7 * DAY,
  month: 30 * DAY,
  year: 365 * DAY,
};
const MAX_BARS = 400;

function autoUnit(span: number | null): Unit {
  if (span === null) return "month";
  if (span <= 3 * DAY) return "hour";
  if (span <= 92 * DAY) return "day";
  if (span <= 2 * 365 * DAY) return "week";
  return "month";
}

/**
 * The units that give at most MAX_BARS bars over `span` ms, and the one to use: `requested` if it
 * is among them, else one that suits the span. All time (span null) can cover years.
 */
export function unitChoice(span: number | null, requested: Unit | undefined) {
  const options: readonly Unit[] =
    span === null ? ["month", "year"] : UNITS.filter((u) => span / UNIT_MS[u] <= MAX_BARS);
  const unit = requested && options.includes(requested) ? requested : autoUnit(span);
  return { options, unit };
}

type Row = { visits: number; activeMs: number | null };

/** A row's value in the chosen measure, and the other measure as a secondary figure. */
export function useMetricValue(metric: Metric) {
  const { format } = useDisplay();
  return (row: Row) => {
    const visits = format.number(row.visits);
    const active = format.duration(row.activeMs);
    return metric === "active"
      ? { value: row.activeMs ?? 0, display: active, secondary: visits }
      : { value: row.visits, display: visits, secondary: active };
  };
}
