import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useSearch } from "@tanstack/react-router";
import { useDisplay } from "../../app/display.tsx";
import { resolveRange } from "../../app/search.ts";

const MINUTE = 60_000;

/** `from` undefined is all time: the server starts it at the first visit. */
type StatsQuery = {
  q: string | undefined;
  from: number | undefined;
  to: number;
  tz: string;
};

/** The dashboard's filter as stats query params, plus helpers to drill into History with the same range. */
export function useStatsFilter() {
  const search = useSearch({ from: "/dashboard" });
  const { format } = useDisplay();
  // Rounded to the minute so query keys stay stable across renders.
  const now = Math.floor(Date.now() / MINUTE) * MINUTE;
  const range = resolveRange(search, "30d", format.timeZone, now);
  const query: StatsQuery = {
    q: search.q,
    from: range.from,
    to: range.to ?? now,
    tz: format.timeZone,
  };
  const historySearch = (q: string | undefined) => ({
    q: q || undefined,
    range: range.key,
    from: search.from,
    to: search.to,
  });
  return { search, query, bounded: range.from !== undefined, historySearch };
}

/** One dashboard card's data; keeps the previous result on screen while a new range loads. */
export function useStats<P extends StatsQuery, T>(
  name: string,
  params: P,
  fetch: (params: P) => Promise<T>,
) {
  return useQuery({
    queryKey: ["stats", name, params],
    queryFn: () => fetch(params),
    placeholderData: keepPreviousData,
  });
}
