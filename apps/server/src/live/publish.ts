import type { LiveKind, WebServerMessage, WebWatch } from "@hb/shared/live";
import type { AppContext } from "../context.ts";
import { filterOf } from "../history/filters.ts";
import { listVisits, visitDetail } from "../history/query.ts";
import { openTabs } from "../history/tabs.ts";

export type LiveChanges = {
  /** Kinds of data that changed: aggregates over them go stale. */
  kinds: readonly LiveKind[];
  /** Visits inserted or updated. */
  changed?: readonly number[];
  removed?: readonly number[];
  /** Hosts whose icon changed. */
  iconHosts?: readonly number[];
};

function iconsOf(ctx: AppContext, userId: number, hostIds: readonly number[]) {
  return ctx.db
    .query<{ host: string; faviconUrl: string }, [number, string]>(
      `SELECT h.hostname AS host, hi.url AS faviconUrl FROM host_icons hi JOIN hosts h ON h.id = hi.host_id
       WHERE hi.user_id = ? AND hi.host_id IN (SELECT value FROM json_each(?))`,
    )
    .all(userId, JSON.stringify(hostIds));
}

function rowsFor(
  ctx: AppContext,
  userId: number,
  list: WebWatch["lists"][number],
  changed: readonly number[],
): WebServerMessage {
  const { items } = listVisits(ctx.db, {
    filter: filterOf(userId, list),
    sort: list.sort,
    dir: list.dir,
    group: list.group,
    limit: changed.length,
    cursor: null,
    ids: changed,
  });
  const matched = new Set(items.map((v) => v.id));
  return {
    type: "rows",
    list: list.id,
    upserted: items,
    dropped: changed.filter((id) => !matched.has(id)),
  };
}

/** Pushes a committed change to the user's web sessions, each only the data it shows. */
export function publishChanges(ctx: AppContext, userId: number, c: LiveChanges) {
  const kinds = [...new Set(c.kinds)];
  const removed = [...new Set(c.removed)];
  const gone = new Set(removed);
  const changed = [...new Set(c.changed)].filter((id) => !gone.has(id));
  const icons = c.iconHosts?.length ? iconsOf(ctx, userId, c.iconHosts) : [];

  ctx.live.publish(userId, (watch) => {
    const out: WebServerMessage[] = [];
    if (kinds.length) out.push({ type: "stale", kinds });
    if (removed.length) out.push({ type: "removed", ids: removed });
    if (icons.length) out.push({ type: "icons", icons });
    if (changed.length)
      for (const list of watch.lists) out.push(rowsFor(ctx, userId, list, changed));
    if (watch.visitId !== null && changed.includes(watch.visitId)) {
      const detail = visitDetail(ctx.db, userId, watch.visitId);
      if (detail) out.push({ type: "visit", detail });
    }
    // Every kind shows in open tabs: visits, the tab in front (activity), names (devices), synced tabs.
    if (watch.tabs && kinds.length)
      out.push({ type: "tabs", tabs: openTabs(ctx.db, userId, ctx.now()) });
    return out;
  });
}
