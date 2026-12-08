import type { Dir, Group, Sort } from "@hb/shared/visits";
import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect } from "react";
import { api, ApiError, unwrap } from "../../app/api.ts";
import { useLive } from "../../app/live/context.ts";

export { DIRS, GROUPS, SORTS, type Group, type Sort } from "@hb/shared/visits";

/** The filter shared by the list, bulk delete and export: search string plus resolved date range. */
export type VisitFilter = {
  q: string;
  from: number | undefined;
  to: number | undefined;
  tz: string;
};
export type ListOrder = { sort: Sort; dir: Dir; group: Group };

const PAGE_SIZE = 100;

const visitsKey = (filter: VisitFilter, order: ListOrder) => ["visits", filter, order] as const;
export const visitKey = (id: number) => ["visit", id] as const;
export const OPEN_TABS_KEY = ["tabs", "open"] as const;

/** The loaded pages stay current: the live channel pushes changed and removed rows into them. */
export function useVisits(filter: VisitFilter, order: ListOrder) {
  const live = useLive();
  const { q, from, to, tz } = filter;
  const { sort, dir, group } = order;
  useEffect(
    () =>
      live.watchList(visitsKey({ q, from, to, tz }, { sort, dir, group }), {
        q,
        from,
        to,
        tz,
        sort,
        dir,
        group,
      }),
    [live, q, from, to, tz, sort, dir, group],
  );
  return useInfiniteQuery({
    queryKey: visitsKey(filter, order),
    queryFn: async ({ pageParam }) => {
      try {
        return await unwrap(
          api.visits.get({
            query: {
              q: filter.q || undefined,
              from: filter.from,
              to: filter.to,
              tz: filter.tz,
              ...order,
              limit: PAGE_SIZE,
              cursor: pageParam || undefined,
            },
          }),
        );
      } catch (err) {
        // An invalid search matches nothing; the search bar already explains its errors.
        if (err instanceof ApiError && err.code === "search_syntax")
          return { items: [], nextCursor: null };
        throw err;
      }
    },
    initialPageParam: "",
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  });
}

export type Visit = NonNullable<
  ReturnType<typeof useVisits>["data"]
>["pages"][number]["items"][number];

/** `null` when the visit doesn't exist (any more): an answer, not a failure. Kept current by the live channel. */
export function useVisit(id: number) {
  const live = useLive();
  useEffect(() => live.watchVisit(id), [live, id]);
  return useQuery({
    queryKey: visitKey(id),
    queryFn: async () => {
      try {
        return await unwrap(api.visits({ id }).get());
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) return null;
        throw err;
      }
    },
  });
}

export function useDevices() {
  return useQuery({
    queryKey: ["devices"],
    queryFn: () => unwrap(api.devices.get()),
    staleTime: 60_000,
  });
}

/** Kept current by the live channel while enabled. */
export function useOpenTabs(enabled: boolean) {
  const live = useLive();
  useEffect(() => (enabled ? live.watchTabs() : undefined), [live, enabled]);
  return useQuery({
    queryKey: OPEN_TABS_KEY,
    queryFn: () => unwrap(api.tabs.open.get()),
    enabled,
    // Profiles sync about once a minute; refreshing as often keeps the Live badge honest.
    refetchInterval: 60_000,
  });
}

export type DeleteTarget = { kind: "ids"; ids: number[] } | { kind: "filter"; filter: VisitFilter };

export function useDeleteVisits() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (target: DeleteTarget) =>
      unwrap(
        target.kind === "ids"
          ? api.visits.delete({ ids: target.ids })
          : api.visits.delete(
              { q: target.filter.q || undefined, from: target.filter.from, to: target.filter.to },
              { query: { tz: target.filter.tz } },
            ),
      ),
    // Every view (dashboard, timeline, domains…) aggregates visits, so all cached data may be stale.
    onSuccess: () => qc.invalidateQueries(),
  });
}
