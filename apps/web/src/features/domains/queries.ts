import { setKeyValues } from "@hb/shared/search";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, unwrap } from "../../app/api.ts";
import { useDisplay } from "../../app/display.tsx";
import { resolveRange, type GlobalSearch } from "../../app/search.ts";

export type StatsFilter = {
  q: string | undefined;
  from: number | undefined;
  to: number | undefined;
  tz: string;
};
export type RankBy = "visits" | "active";
export const TREND_UNITS = ["day", "week", "month"] as const;

export function useStatsFilter(search: GlobalSearch, q = search.q): StatsFilter {
  const { format } = useDisplay();
  // Rounded to the minute so the query key stays stable between renders.
  const now = Math.floor(Date.now() / 60_000) * 60_000;
  const range = resolveRange(search, "30d", format.timeZone, now);
  return { q: q || undefined, from: range.from, to: range.to, tz: format.timeZone };
}

export function useTopDomains(filter: StatsFilter, by: RankBy) {
  return useQuery({
    queryKey: ["domains", "top", filter, by],
    queryFn: () => unwrap(api.stats["top-domains"].get({ query: { ...filter, by, limit: 100 } })),
  });
}

export function useSummary(filter: StatsFilter) {
  return useQuery({
    queryKey: ["domains", "summary", filter],
    queryFn: () => unwrap(api.stats.summary.get({ query: filter })),
  });
}

export function useCategories() {
  return useQuery({
    queryKey: ["domains", "categories"],
    queryFn: () => unwrap(api.categories.get()),
  });
}

export type Category = { id: number; name: string };

export function useAssignCategory() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { domain: string; categoryId: number | null }) =>
      unwrap(api.domains({ name: v.domain }).category.put({ categoryId: v.categoryId })),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["domains"] }),
  });
}

/** `domain:<name>` replacing any domain/site terms, so a drill-down never ORs two domains. */
export function domainQuery(q: string | undefined, domain: string): string {
  return setKeyValues(q ?? "", "domain", [domain]);
}
