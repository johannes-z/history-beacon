// Chrome's own text search matches word prefixes only ("hub" misses github.com), so matching happens here.
const BATCH = 1000;

export type Entry = {
  id: string;
  url: string;
  title: string;
  host: string;
  time: number;
};

/** Lowercased and without diacritics, so "Café" matches "cafe". */
function fold(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/** As the web app's free-text search: every word occurs somewhere in the title or URL. */
export function textMatcher(query: string): (item: { title: string; url: string }) => boolean {
  const words = fold(query).replaceAll('"', " ").split(/\s+/).filter(Boolean);
  return (item) => {
    const text = fold(`${item.title}\n${item.url}`);
    return words.every((w) => text.includes(w));
  };
}

function toEntry(item: chrome.history.HistoryItem): Entry | null {
  if (!item.url || !URL.canParse(item.url) || item.url.startsWith(chrome.runtime.getURL("")))
    return null;
  return {
    id: item.id,
    url: item.url,
    title: item.title || item.url,
    host: new URL(item.url).hostname,
    time: item.lastVisitTime ?? 0,
  };
}

/** Up to `limit` matches visited before `before`, newest first; `next` resumes the scan, null at its end. */
export async function searchHistory(
  text: string,
  before: number | undefined,
  limit: number,
  signal?: AbortSignal,
): Promise<{ entries: Entry[]; next: number | null }> {
  const matches = textMatcher(text);
  const entries: Entry[] = [];
  let end = before;
  for (;;) {
    signal?.throwIfAborted();
    const items = await chrome.history.search({
      text: "",
      startTime: 0,
      endTime: end,
      maxResults: BATCH,
    });
    for (const item of items) {
      end = item.lastVisitTime ?? 0;
      const entry = toEntry(item);
      if (!entry || !matches(entry)) continue;
      entries.push(entry);
      if (entries.length === limit) return { entries, next: end };
    }
    if (items.length < BATCH) return { entries, next: null };
  }
}
