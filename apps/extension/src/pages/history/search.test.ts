import { describe, expect, test } from "bun:test";
import { textMatcher } from "./search.ts";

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
