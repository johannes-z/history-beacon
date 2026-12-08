import { Type, type Static } from "@sinclair/typebox";

/** Server-wide retention periods in days an admin can choose, longest first. */
export const RetentionPeriod = Type.Union([
  Type.Literal(1825),
  Type.Literal(730),
  Type.Literal(365),
  Type.Literal(180),
  Type.Literal(90),
  Type.Literal(30),
]);
export const RETENTION_DAYS = RetentionPeriod.anyOf.map((s) => s.const);
/** `null` keeps history forever. */
export type RetentionDays = Static<typeof RetentionPeriod> | null;

export function isRetentionDays(value: number | null): value is RetentionDays {
  return value === null || RETENTION_DAYS.some((d) => d === value);
}

/** Whether going from `from` to `to` deletes history that `from` would keep. */
export function shortensRetention(from: RetentionDays, to: RetentionDays): boolean {
  return to !== null && (from === null || to < from);
}
