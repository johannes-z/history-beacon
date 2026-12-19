import {
  BasicIndex,
  BTreeIndex,
  count,
  createCollection,
  eq,
  gte,
  like,
  lt,
  type Collection,
  type InitialQueryBuilder,
} from "@tanstack/db";
import { fold, searchWords } from "./search.ts";

const BATCH = 1000;

export type Entry = {
  id: string;
  url: string;
  title: string;
  host: string;
  time: number;
  /** Folded title and URL, which free-text search matches against. */
  search: string;
};

export type HistoryCollection = Collection<Entry, string>;

export const RANGES = ["today", "yesterday", "week", "month"] as const;
export type Range = (typeof RANGES)[number];

export type Filters = { text: string; host: string | null; range: Range | null };

function toEntry(item: chrome.history.HistoryItem): Entry | null {
  if (!item.url || !URL.canParse(item.url) || item.url.startsWith(chrome.runtime.getURL("")))
    return null;
  const title = item.title || item.url;
  return {
    id: item.id,
    url: item.url,
    title,
    host: new URL(item.url).hostname,
    time: item.lastVisitTime ?? 0,
    search: fold(`${title}\n${item.url}`),
  };
}

/** The whole browser history, newest first, in batches. */
async function* readHistory(signal: AbortSignal): AsyncGenerator<Entry[]> {
  let end: number | undefined;
  for (;;) {
    signal.throwIfAborted();
    const items = await chrome.history.search({
      text: "",
      startTime: 0,
      endTime: end,
      maxResults: BATCH,
    });
    const entries: Entry[] = [];
    for (const item of items) {
      end = item.lastVisitTime ?? 0;
      const entry = toEntry(item);
      if (entry) entries.push(entry);
    }
    yield entries;
    if (items.length < BATCH) return;
  }
}

/** Visits held back from the list so it doesn't shift while read, until shown. */
export type HeldVisits = {
  subscribe: (onChange: () => void) => () => void;
  count: () => number;
  show: () => void;
};

/**
 * The browser's history, one row per URL, kept current while anything subscribes to it. Visits
 * reported after it starts (new ones, or a burst the browser account syncs in) are held back.
 */
export function createHistoryCollection(): { collection: HistoryCollection; held: HeldVisits } {
  let held = new Map<string, Entry>();
  let show = () => {};
  const listeners = new Set<() => void>();
  const setHeld = (next: Map<string, Entry>) => {
    held = next;
    for (const listener of listeners) listener();
  };

  const collection = createCollection<Entry, string>({
    id: "browser-history",
    getKey: (entry) => entry.url,
    sync: {
      rowUpdateMode: "full",
      sync: ({ collection, begin, write, commit, markReady, truncate, fail }) => {
        // A page read by the initial scan may have been visited again since, so the newer visit wins.
        const upsert = (entries: Iterable<Entry>) => {
          begin();
          for (const entry of entries) {
            const known = collection.get(entry.url);
            if (!known) write({ type: "insert", value: entry });
            else if (known.time < entry.time) write({ type: "update", value: entry });
          }
          commit();
        };
        const onVisited = (item: chrome.history.HistoryItem) => {
          const entry = toEntry(item);
          const known = entry && held.get(entry.url);
          if (entry && !(known && known.time >= entry.time))
            setHeld(new Map(held).set(entry.url, entry));
        };
        const onVisitRemoved = (removed: chrome.history.RemovedResult) => {
          const urls = removed.urls ?? [];
          if (removed.allHistory) setHeld(new Map());
          else if (urls.some((url) => held.has(url)))
            setHeld(new Map([...held].filter(([url]) => !urls.includes(url))));
          begin();
          if (removed.allHistory) truncate({ markReady: false });
          else for (const url of urls) if (collection.has(url)) write({ type: "delete", key: url });
          commit();
        };
        show = () => {
          upsert(held.values());
          setHeld(new Map());
        };
        chrome.history.onVisited.addListener(onVisited);
        chrome.history.onVisitRemoved.addListener(onVisitRemoved);

        const abort = new AbortController();
        void (async () => {
          for await (const entries of readHistory(abort.signal)) upsert(entries);
          markReady();
        })().catch((err: unknown) => {
          if (!abort.signal.aborted) fail(err);
        });

        return () => {
          abort.abort();
          show = () => {};
          setHeld(new Map());
          chrome.history.onVisited.removeListener(onVisited);
          chrome.history.onVisitRemoved.removeListener(onVisitRemoved);
        };
      },
    },
  });
  // Pages are listed newest first and filtered by date range and host.
  collection.createIndex((row) => row.time, { indexType: BTreeIndex });
  collection.createIndex((row) => row.host, { indexType: BasicIndex });
  return {
    collection,
    held: {
      subscribe: (onChange) => {
        listeners.add(onChange);
        return () => {
          listeners.delete(onChange);
        };
      },
      count: () => held.size,
      show: () => show(),
    },
  };
}

function startOfDay(time: number, daysBack = 0): number {
  const day = new Date(time);
  day.setHours(0, 0, 0, 0);
  // setDate rather than subtracting milliseconds: a day around a DST change isn't 24 hours long.
  day.setDate(day.getDate() - daysBack);
  return day.getTime();
}

/** The local-time bounds of a range, `to` exclusive. */
export function rangeBounds(range: Range, now: number): { from: number; to?: number } {
  switch (range) {
    case "today":
      return { from: startOfDay(now) };
    case "yesterday":
      return { from: startOfDay(now, 1), to: startOfDay(now) };
    case "week":
      return { from: startOfDay(now, 6) };
    case "month":
      return { from: startOfDay(now, 29) };
  }
}

function matching(
  q: InitialQueryBuilder,
  history: HistoryCollection,
  filters: Filters,
  now: number,
) {
  let query = q.from({ e: history });
  // shortcut: "%" and "_" in a word act as LIKE wildcards, escape them if TanStack DB adds LIKE escapes.
  for (const word of searchWords(filters.text))
    query = query.where(({ e }) => like(e.search, `%${word}%`));
  if (filters.host !== null) {
    const host = filters.host;
    query = query.where(({ e }) => eq(e.host, host));
  }
  if (filters.range !== null) {
    const { from, to } = rangeBounds(filters.range, now);
    query = query.where(({ e }) => gte(e.time, from));
    if (to !== undefined) query = query.where(({ e }) => lt(e.time, to));
  }
  return query;
}

/** The newest `limit` pages that pass the filters. */
export function entriesQuery(
  q: InitialQueryBuilder,
  history: HistoryCollection,
  filters: Filters,
  now: number,
  limit: number,
) {
  return matching(q, history, filters, now)
    .orderBy(({ e }) => e.time, "desc")
    .orderBy(({ e }) => e.url)
    .limit(limit);
}

/** The hosts with the most pages that pass the filters other than the host filter. */
export function topHostsQuery(
  q: InitialQueryBuilder,
  history: HistoryCollection,
  filters: Filters,
  now: number,
  limit: number,
) {
  return matching(q, history, { ...filters, host: null }, now)
    .groupBy(({ e }) => e.host)
    .select(({ e }) => ({ host: e.host, pages: count(e.url) }))
    .orderBy(({ $selected }) => $selected.pages, "desc")
    .orderBy(({ $selected }) => $selected.host)
    .limit(limit);
}
