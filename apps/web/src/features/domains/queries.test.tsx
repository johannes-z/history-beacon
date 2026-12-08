import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { installDom } from "../../testing/dom.ts";
import type { StatsFilter } from "./queries.ts";

installDom();
const { act, waitFor } = await import("@testing-library/react/pure");
const { json, mockFetch } = await import("../../testing/fetch.ts");
const { renderHookWithProviders } = await import("../../testing/render.tsx");
const { domainQuery, useAssignCategory, useCategories, useStatsFilter, useTopDomains } =
  await import("./queries.ts");

const NOW = Date.UTC(2026, 11, 7, 12, 34, 56);
const NOW_MINUTE = Date.UTC(2026, 11, 7, 12, 34);
const DAY = 86_400_000;

beforeEach(() => setSystemTime(NOW));
afterEach(() => setSystemTime());

describe("domainQuery", () => {
  test("replaces every domain and site term so a drill-down never ORs two domains", () => {
    expect(domainQuery("react site:a.com -domain:b.com domain:c.com", "github.com")).toBe(
      "react -domain:b.com domain:github.com",
    );
    expect(domainQuery(undefined, "bun.sh")).toBe("domain:bun.sh");
  });
});

describe("useStatsFilter (domains)", () => {
  const filterFor = (...args: Parameters<typeof useStatsFilter>) =>
    renderHookWithProviders(() => useStatsFilter(...args)).result.current;

  test("defaults to 30 days and leaves the end open", () => {
    expect(filterFor({})).toEqual({
      q: undefined,
      from: NOW_MINUTE - 30 * DAY,
      to: undefined,
      tz: "UTC",
    });
  });

  test("an explicit query replaces the URL's search, and empty means none", () => {
    expect(filterFor({ q: "react", range: "all" }, "domain:bun.sh")).toEqual({
      q: "domain:bun.sh",
      from: undefined,
      to: undefined,
      tz: "UTC",
    });
    expect(filterFor({ q: "", range: "all" }).q).toBeUndefined();
  });
});

const filter: StatsFilter = { q: "react", from: 1, to: 2, tz: "Europe/Vienna" };

describe("requests", () => {
  test("top domains are ranked by the chosen measure", async () => {
    const requests = mockFetch({ "GET /api/v1/stats/top-domains": () => json({ items: [] }) });
    const { result } = renderHookWithProviders(() => useTopDomains(filter, "active"));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(Object.fromEntries(requests[0]?.url.searchParams ?? [])).toEqual({
      q: "react",
      from: "1",
      to: "2",
      tz: "Europe/Vienna",
      by: "active",
      limit: "100",
    });
  });

  test("assigning a category updates the domain and refreshes domain data", async () => {
    let categoryLists = 0;
    const requests = mockFetch({
      "GET /api/v1/categories": () => {
        categoryLists++;
        return json({ items: [] });
      },
      "PUT /api/v1/domains/github.com/category": () => json({ ok: true }),
    });
    const { result } = renderHookWithProviders(() => ({
      categories: useCategories(),
      assign: useAssignCategory(),
    }));
    await waitFor(() => expect(result.current.categories.isSuccess).toBe(true));
    await act(() => result.current.assign.mutateAsync({ domain: "github.com", categoryId: 4 }));
    await act(() => result.current.assign.mutateAsync({ domain: "github.com", categoryId: null }));
    expect(requests.filter((r) => r.method === "PUT").map((r) => r.body)).toEqual([
      { categoryId: 4 },
      { categoryId: null },
    ]);
    await waitFor(() => expect(categoryLists).toBe(3));
  });
});
