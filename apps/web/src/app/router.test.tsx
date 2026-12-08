import { describe, expect, test } from "bun:test";
import { installDom } from "../testing/dom.ts";

installDom();
const { router } = await import("./router.tsx");

/** Opens a URL the way a bookmark would and returns the validated search of the page it lands on. */
async function open(href: string) {
  await router.navigate({ href });
  const leaf = router.state.matches.at(-1);
  return { pathname: router.state.location.pathname, search: leaf?.search };
}

describe("bookmarkable URL state", () => {
  test("History's search, range, order, panel and dialog survive a round trip", async () => {
    const search = {
      q: 'device:"Work laptop" site:github.com -title:draft',
      range: "custom",
      from: "2026-11-01",
      to: "2026-11-30",
      sort: "duration",
      dir: "asc",
      group: "device",
      tabs: true,
      visit: 42,
    } as const;
    const { href } = router.buildLocation({ to: "/history", search });
    expect(await open(href)).toEqual({ pathname: "/history", search });
  });

  test("the dashboard keeps its granularity and metric", async () => {
    const search = { range: "90d", granularity: "week", metric: "active" } as const;
    const { href } = router.buildLocation({ to: "/dashboard", search });
    expect(await open(href)).toEqual({ pathname: "/dashboard", search });
  });

  test("a domain page keeps its sort and trend unit", async () => {
    const search = { sort: "visits", dir: "desc", unit: "month" } as const;
    const { href } = router.buildLocation({
      to: "/domains/$domain",
      params: { domain: "github.com" },
      search,
    });
    expect(await open(href)).toEqual({ pathname: "/domains/github.com", search });
  });

  test("open tabs is a page of its own and keeps the global search", async () => {
    expect(await open("/tabs?q=github&range=7d")).toEqual({
      pathname: "/tabs",
      search: { q: "github", range: "7d" },
    });
    expect(router.state.matches.at(-1)?.routeId).toBe("/tabs");
  });

  test("the timeline keeps its day", async () => {
    expect(await open("/timeline?day=2026-12-07&range=7d")).toEqual({
      pathname: "/timeline",
      search: { day: "2026-12-07", range: "7d" },
    });
  });

  test("the timeline keeps its zoom and hour", async () => {
    expect(await open("/timeline?day=2026-12-07&zoom=hour&hour=9")).toEqual({
      pathname: "/timeline",
      search: { day: "2026-12-07", zoom: "hour", hour: 9 },
    });
  });

  test("a numeric-looking search stays a search string", async () => {
    expect((await open("/history?q=2026")).search).toEqual({ q: "2026" });
  });
});

test("the join page keeps a same-origin return path", async () => {
  expect((await open("/join?returnTo=%2Fdashboard%3Frange%3D7d")).search).toEqual({
    returnTo: "/dashboard?range=7d",
  });
});

test.each(["//evil.example", "/\\evil.example", "https://evil.example"])(
  "the join page drops a return path to another origin: %s",
  async (returnTo) => {
    expect((await open(`/join?returnTo=${encodeURIComponent(returnTo)}`)).search).toEqual({});
  },
);

test("an invalid param doesn't survive validation through the raw URL", async () => {
  expect((await open("/history?range=2w&q=bun")).search).toEqual({ q: "bun" });
});

test("the root redirects to History and keeps the search", async () => {
  expect(await open("/?q=bun&range=7d")).toEqual({
    pathname: "/history",
    search: { q: "bun", range: "7d" },
  });
});

test("an unknown section of settings still opens the settings page", async () => {
  expect((await open("/settings/nope")).pathname).toBe("/settings/nope");
});
