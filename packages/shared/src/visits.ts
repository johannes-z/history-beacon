import { Type, type Static, type TSchema } from "@sinclair/typebox";
import { literals } from "./telemetry.ts";

export const SORTS = ["time", "duration", "active", "foreground", "title", "domain"] as const;
export type Sort = (typeof SORTS)[number];
export const DIRS = ["desc", "asc"] as const;
export type Dir = (typeof DIRS)[number];
export const GROUPS = ["none", "date", "domain", "device", "session"] as const;
export type Group = (typeof GROUPS)[number];

const Nullable = <T extends TSchema>(t: T) => Type.Union([t, Type.Null()]);

export const VisitRow = Type.Object({
  id: Type.Integer(),
  startedAt: Type.Number(),
  endedAt: Nullable(Type.Number()),
  durationMs: Nullable(Type.Number()),
  foregroundMs: Nullable(Type.Number()),
  activeMs: Nullable(Type.Number()),
  url: Type.String(),
  title: Type.String(),
  host: Type.String(),
  domain: Type.String(),
  deviceId: Type.Integer(),
  deviceName: Type.String(),
  profileId: Type.Integer(),
  profileName: Type.String(),
  browser: Type.String(),
  sessionId: Nullable(Type.Integer()),
  transition: Type.String(),
  qualifiers: Type.Array(Type.String()),
  source: Type.String(),
  endReason: Nullable(Type.String()),
  faviconUrl: Nullable(Type.String()),
  groupKey: Nullable(Type.String()),
});
export type VisitRow = Static<typeof VisitRow>;

/** A row's values in the list's ORDER BY: group (when grouped by a column), sort value, id. */
const OrderKey = Type.Array(Type.Union([Type.String(), Type.Number(), Type.Null()]), {
  maxItems: 3,
});
export type OrderKey = Static<typeof OrderKey>;

export const ListedVisit = Type.Composite([VisitRow, Type.Object({ order: OrderKey })]);
export type ListedVisit = Static<typeof ListedVisit>;

export const VisitDetail = Type.Object({
  visit: VisitRow,
  openerVisitId: Nullable(Type.Integer()),
  titles: Type.Array(Type.Object({ title: Type.String(), observedAt: Type.Number() })),
  intervals: Type.Array(
    Type.Object({ start: Type.Number(), end: Type.Number(), state: Type.String() }),
  ),
});
export type VisitDetail = Static<typeof VisitDetail>;

const TrackedTab = Type.Object({
  visitId: Type.Integer(),
  windowId: Nullable(Type.Integer()),
  url: Type.String(),
  title: Type.String(),
  startedAt: Type.Number(),
  faviconUrl: Nullable(Type.String()),
  front: Type.Boolean(),
});

export const OpenTabs = Type.Object({
  tracked: Type.Array(
    Type.Object({
      deviceId: Type.Integer(),
      deviceName: Type.String(),
      profileId: Type.Integer(),
      profileName: Type.String(),
      browser: Type.String(),
      live: Type.Boolean(),
      lastSeenAt: Nullable(Type.Number()),
      windows: Type.Array(
        Type.Object({ windowId: Nullable(Type.Integer()), tabs: Type.Array(TrackedTab) }),
      ),
    }),
  ),
  synced: Type.Array(
    Type.Object({
      id: Type.Integer(),
      name: Type.String(),
      browser: Type.String(),
      lastModified: Type.Number(),
      windows: Type.Array(
        Type.Object({
          tabs: Type.Array(
            Type.Object({
              url: Type.String(),
              title: Type.String(),
              faviconUrl: Nullable(Type.String()),
            }),
          ),
        }),
      ),
    }),
  ),
});
export type OpenTabs = Static<typeof OpenTabs>;

/** A history list as the web app requests it: the live channel pushes its changed rows. */
export const ListSpec = Type.Object({
  q: Type.String({ maxLength: 2000 }),
  from: Type.Optional(Type.Number()),
  to: Type.Optional(Type.Number()),
  tz: Type.String({ maxLength: 64 }),
  sort: literals(SORTS),
  dir: literals(DIRS),
  group: literals(GROUPS),
});
export type ListSpec = Static<typeof ListSpec>;

/** Columns of the list's ORDER BY besides the id; a column group sorts ascending before the sort. */
export function orderDirs(o: { dir: Dir; group: Group }): Dir[] {
  const grouped = o.group !== "none" && o.group !== "date";
  return [...(grouped ? (["asc"] as const) : []), o.dir, o.dir];
}

// SQLite orders NULL before numbers before text.
const rank = (v: string | number | null) => (v === null ? 0 : typeof v === "number" ? 1 : 2);

/** Compares two rows' order keys like the list's ORDER BY: negative when `a` comes first. */
export function compareOrder(a: OrderKey, b: OrderKey, dirs: readonly Dir[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? null;
    const y = b[i] ?? null;
    const c = rank(x) - rank(y) || (x === y ? 0 : x !== null && y !== null && x < y ? -1 : 1);
    if (c !== 0) return dirs[i] === "desc" ? -c : c;
  }
  return 0;
}

const toBase64Url = (bytes: Uint8Array) =>
  btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(""))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");

/** A page cursor is the order key of the page's last row, so pushed rows can be placed against it. */
export function encodeCursor(key: OrderKey): string {
  return toBase64Url(new TextEncoder().encode(JSON.stringify(key)));
}

export function decodeCursor(cursor: string): OrderKey {
  let binary: string;
  try {
    binary = atob(cursor.replaceAll("-", "+").replaceAll("_", "/"));
  } catch (err) {
    if (err instanceof DOMException) throw new RangeError("invalid cursor", { cause: err });
    throw err;
  }
  const parsed: unknown = JSON.parse(
    new TextDecoder().decode(Uint8Array.from(binary, (c) => c.charCodeAt(0))),
  );
  if (
    !Array.isArray(parsed) ||
    parsed.length > 3 ||
    parsed.some((v) => v !== null && typeof v !== "string" && typeof v !== "number")
  ) {
    throw new RangeError("invalid cursor");
  }
  return parsed;
}
