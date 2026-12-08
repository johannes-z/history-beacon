import type { LiveKind } from "@hb/shared/live";
import {
  compareOrder,
  decodeCursor,
  orderDirs,
  type Dir,
  type Group,
  type ListedVisit,
  type VisitDetail,
} from "@hb/shared/visits";
import type { InfiniteData, QueryClient, QueryKey } from "@tanstack/react-query";

type Page = { items: ListedVisit[]; nextCursor: string | null };
export type VisitPages = InfiniteData<Page, string>;

const LISTS: QueryKey = ["visits"];
const DETAILS: QueryKey = ["visit"];

function insertRow(pages: Page[], row: ListedVisit, dirs: readonly Dir[]) {
  for (const page of pages) {
    const i = page.items.findIndex((v) => compareOrder(row.order, v.order, dirs) < 0);
    if (i !== -1) {
      page.items.splice(i, 0, row);
      return;
    }
  }
  pages.at(-1)?.items.push(row);
}

/** Places changed rows in the loaded pages; one after the last page's cursor is left to the next page. */
export function placeRows(
  data: VisitPages,
  rows: readonly ListedVisit[],
  dropped: readonly number[],
  order: { dir: Dir; group: Group },
): VisitPages {
  const dirs = orderDirs(order);
  const cursor = data.pages.at(-1)?.nextCursor ?? null;
  const end = cursor === null ? null : decodeCursor(cursor);
  const gone = new Set([...dropped, ...rows.map((r) => r.id)]);
  const pages = data.pages.map((p) => ({ ...p, items: p.items.filter((v) => !gone.has(v.id)) }));
  for (const row of rows) {
    if (end === null || compareOrder(row.order, end, dirs) <= 0) insertRow(pages, row, dirs);
  }
  return { ...data, pages };
}

const withoutIds = (data: VisitPages, gone: ReadonlySet<number>): VisitPages => ({
  ...data,
  pages: data.pages.map((p) => ({ ...p, items: p.items.filter((v) => !gone.has(v.id)) })),
});

/** Removes deleted visits from every loaded list; an open detail shows them as gone. */
export function removeVisits(qc: QueryClient, ids: readonly number[]) {
  const gone = new Set(ids);
  qc.setQueriesData<VisitPages>({ queryKey: LISTS }, (data) => data && withoutIds(data, gone));
  qc.setQueriesData<VisitDetail | null>({ queryKey: DETAILS }, (data) =>
    data && gone.has(data.visit.id) ? null : data,
  );
}

/** A host's new icon replaces the old one in every loaded list and detail. */
export function patchIcons(
  qc: QueryClient,
  icons: readonly { host: string; faviconUrl: string }[],
) {
  const byHost = new Map(icons.map((i) => [i.host, i.faviconUrl]));
  const patch = <T extends { host: string; faviconUrl: string | null }>(v: T): T => {
    const faviconUrl = byHost.get(v.host);
    return faviconUrl === undefined ? v : { ...v, faviconUrl };
  };
  qc.setQueriesData<VisitPages>(
    { queryKey: LISTS },
    (data) =>
      data && {
        ...data,
        pages: data.pages.map((p) => ({ ...p, items: p.items.map(patch) })),
      },
  );
  qc.setQueriesData<VisitDetail | null>(
    { queryKey: DETAILS },
    (data) => data && { ...data, visit: patch(data.visit) },
  );
}

/** Aggregates the server computes; pushed changes only mark them stale. */
const STALE_KEYS: Record<LiveKind, QueryKey[]> = {
  visits: [["stats"], ["domains"], ["sessions"], ["timeline"]],
  activity: [["stats"], ["domains"], ["sessions"], ["timeline"]],
  devices: [["devices"], ["settings", "devices"], ["sessions", "devices"], ["timeline", "devices"]],
  tabs: [],
};

type Visibility = { readonly hidden: boolean } & Pick<
  EventTarget,
  "addEventListener" | "removeEventListener"
>;
type RefresherOptions = { windowMs: number; doc: Visibility };

/** Aggregates on screen refresh at most once per window and never while hidden, so live activity can't flood the server. */
export function createStaleRefresher(
  qc: QueryClient,
  opts: RefresherOptions = { windowMs: 60_000, doc: document },
) {
  const pending = new Map<string, QueryKey>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastAt = Number.NEGATIVE_INFINITY;

  const refresh = () => {
    timer = null;
    lastAt = Date.now();
    const keys = [...pending.values()];
    pending.clear();
    for (const queryKey of keys) void qc.refetchQueries({ queryKey, type: "active", stale: true });
  };

  const schedule = () => {
    if (timer || pending.size === 0 || opts.doc.hidden) return;
    timer = setTimeout(refresh, Math.max(0, lastAt + opts.windowMs - Date.now()));
  };

  const onVisibility = () => {
    if (opts.doc.hidden || pending.size === 0) return;
    if (timer) clearTimeout(timer);
    refresh();
  };
  opts.doc.addEventListener("visibilitychange", onVisibility);

  return {
    add(kinds: readonly LiveKind[]) {
      for (const kind of kinds)
        for (const queryKey of STALE_KEYS[kind]) {
          void qc.invalidateQueries({ queryKey, refetchType: "none" });
          pending.set(JSON.stringify(queryKey), queryKey);
        }
      schedule();
    },
    dispose() {
      if (timer) clearTimeout(timer);
      timer = null;
      opts.doc.removeEventListener("visibilitychange", onVisibility);
    },
  };
}
