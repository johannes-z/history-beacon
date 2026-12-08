import { describe, expect, test } from "bun:test";
import { installChrome } from "../../testing/fakes.ts";
import { searchHistory, textMatcher } from "./search.ts";

const T0 = Date.UTC(2026, 11, 8, 12);

/** chrome.history.search for an empty text: newest first, endTime exclusive, at most maxResults. */
function installHistory(items: { url: string; title: string }[]) {
  const rows = items.map((item, i) => ({ id: String(i), ...item, lastVisitTime: T0 - i * 1000 }));
  const calls: number[] = [];
  installChrome({
    runtime: { getURL: (path: string) => `chrome-extension://ext/${path}` },
    history: {
      search: async (q: { endTime?: number; maxResults: number }) => {
        calls.push(q.maxResults);
        return rows.filter((r) => r.lastVisitTime < (q.endTime ?? Infinity)).slice(0, q.maxResults);
      },
    },
  });
  return calls;
}

const urls = (r: { entries: { url: string }[] }) => r.entries.map((e) => e.url);

describe("textMatcher", () => {
  const page = (title: string, url: string) => ({ title, url });

  test("a word matches anywhere in the title or URL, so a shorter word matches at least as much", () => {
    const pages = [
      page("oven-sh/bun", "https://github.com/oven-sh/bun"),
      page("Using GitHub Actions", "https://docs.test/actions"),
      page("A legit page", "https://example.test/legit"),
      page("Mirror", "https://mygithubmirror.test/"),
      page("News", "https://news.test/"),
    ];
    const titles = (q: string) => pages.filter(textMatcher(q)).map((p) => p.title);
    expect(titles("github")).toEqual(["oven-sh/bun", "Using GitHub Actions", "Mirror"]);
    expect(titles("git")).toEqual([
      "oven-sh/bun",
      "Using GitHub Actions",
      "A legit page",
      "Mirror",
    ]);
    expect(titles("hub")).toEqual(["oven-sh/bun", "Using GitHub Actions", "Mirror"]);
  });

  test("case and diacritics are ignored", () => {
    expect(textMatcher("cafe")(page("Café Central", "https://cafe.test/"))).toBe(true);
    expect(textMatcher("CAFÉ")(page("Cafe", "https://x.test/"))).toBe(true);
  });

  test("every word must match; quotes are ignored; an empty query matches everything", () => {
    const bun = page("Bun runtime", "https://bun.sh/");
    expect(textMatcher("bun sh")(bun)).toBe(true);
    expect(textMatcher('"bun" deno')(bun)).toBe(false);
    expect(textMatcher("  ")(bun)).toBe(true);
  });
});

describe("searchHistory", () => {
  test("reads past the first batch until a page of matches is found, and resumes where it stopped", async () => {
    const items = Array.from({ length: 2500 }, (_, i) => ({
      url: i % 1000 === 999 ? `https://github.com/${i}` : `https://other.test/${i}`,
      title: `Page ${i}`,
    }));
    const calls = installHistory(items);
    const first = await searchHistory("hub", undefined, 2);
    expect(urls(first)).toEqual(["https://github.com/999", "https://github.com/1999"]);
    expect(calls).toHaveLength(2);
    const rest = await searchHistory("hub", first.next ?? undefined, 2);
    expect(urls(rest)).toEqual([]);
    expect(rest.next).toBeNull();
  });

  test("an empty text lists everything in pages, without the extension's own pages", async () => {
    installHistory([
      { url: "https://a.test/", title: "A" },
      { url: "chrome-extension://ext/history.html", title: "History" },
      { url: "https://b.test/", title: "B" },
      { url: "https://c.test/", title: "C" },
    ]);
    const first = await searchHistory("", undefined, 2);
    expect(urls(first)).toEqual(["https://a.test/", "https://b.test/"]);
    const second = await searchHistory("", first.next ?? undefined, 2);
    expect(urls(second)).toEqual(["https://c.test/"]);
    expect(second.next).toBeNull();
  });

  test("an aborted search stops before reading", async () => {
    installHistory([{ url: "https://a.test/", title: "A" }]);
    const abort = new AbortController();
    abort.abort();
    await expect(searchHistory("a", undefined, 1, abort.signal)).rejects.toThrow();
  });
});
