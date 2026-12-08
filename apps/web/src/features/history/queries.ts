import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { api, ApiError, unwrap } from "../../app/api.ts";

export const SORTS = ["time", "duration", "active", "foreground", "title", "domain"] as const;
export type Sort = (typeof SORTS)[number];
export const DIRS = ["desc", "asc"] as const;
type Dir = (typeof DIRS)[number];
export const GROUPS = ["none", "date", "domain", "device", "session"] as const;
export type Group = (typeof GROUPS)[number];

/** The filter shared by the list, bulk delete and export: search string plus resolved date range. */
export type VisitFilter = {
  q: string;
  from: number | undefined;
  to: number | undefined;
  tz: string;
};
export type ListOrder = { sort: Sort; dir: Dir; group: Group };

const PAGE_SIZE = 100;

export function useVisits(filter: VisitFilter, order: ListOrder) {
  return useInfiniteQuery({
    queryKey: ["visits", filter, order],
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

/** `null` when the visit doesn't exist (any more): an answer, not a failure. */
export function useVisit(id: number) {
  return useQuery({
    queryKey: ["visit", id],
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

export function useOpenTabs(enabled: boolean) {
  return useQuery({
    queryKey: ["tabs", "open"],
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
