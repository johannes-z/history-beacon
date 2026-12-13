/** Lowercased and without diacritics, so "Café" matches "cafe". */
export function fold(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/** The folded words of a free-text query; quotes are ignored. */
export function searchWords(query: string): string[] {
  return fold(query).replaceAll('"', " ").split(/\s+/).filter(Boolean);
}

/** As the web app's free-text search: every word occurs somewhere in the title or URL. */
export function textMatcher(query: string): (item: { title: string; url: string }) => boolean {
  const words = searchWords(query);
  return (item) => {
    const text = fold(`${item.title}\n${item.url}`);
    return words.every((w) => text.includes(w));
  };
}
