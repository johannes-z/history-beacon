import { describe, expect, test } from "bun:test";
import { installDom } from "../../testing/dom.ts";
import type { ListOrder, VisitFilter } from "./queries.ts";

installDom();
const { act, waitFor } = await import("@testing-library/react/pure");
const { ApiError } = await import("../../app/api.ts");
const { json, mockFetch } = await import("../../testing/fetch.ts");
const { visit } = await import("../../testing/fixtures.ts");
const { renderHookWithProviders } = await import("../../testing/render.tsx");
const { useDeleteVisits, useOpenTabs, useVisit, useVisits } = await import("./queries.ts");

const filter: VisitFilter = { q: "site:github.com", from: 1000, to: 2000, tz: "Europe/Vienna" };
const order: ListOrder = { sort: "active", dir: "asc", group: "domain" };
const params = (url: URL) => Object.fromEntries(url.searchParams);

describe("useVisits", () => {
  test("maps the filter and order to the list request and pages with the cursor", async () => {
    const requests = mockFetch({
      "GET /api/v1/visits": (r) =>
        r.url.searchParams.has("cursor")
          ? json({ items: [visit({ id: 2 })], nextCursor: null })
          : json({ items: [visit({ id: 1 })], nextCursor: "c1" }),
    });
    const { result } = renderHookWithProviders(() => useVisits(filter, order));
    await waitFor(() => expect(result.current.hasNextPage).toBe(true));
    expect(params(requests[0]?.url ?? new URL("http://x"))).toEqual({
      q: "site:github.com",
      from: "1000",
      to: "2000",
      tz: "Europe/Vienna",
      sort: "active",
      dir: "asc",
      group: "domain",
      limit: "100",
    });

    await act(() => result.current.fetchNextPage());
    await waitFor(() => expect(result.current.hasNextPage).toBe(false));
    expect(requests[1]?.url.searchParams.get("cursor")).toBe("c1");
    expect(result.current.data?.pages.flatMap((p) => p.items.map((v) => v.id))).toEqual([1, 2]);
  });

  test("an empty search and an open range send no q, from or to", async () => {
    const requests = mockFetch({
      "GET /api/v1/visits": () => json({ items: [], nextCursor: null }),
    });
    const { result } = renderHookWithProviders(() =>
      useVisits(
        { q: "", from: undefined, to: undefined, tz: "UTC" },
        { sort: "time", dir: "desc", group: "none" },
      ),
    );
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(params(requests[0]?.url ?? new URL("http://x"))).toEqual({
      tz: "UTC",
      sort: "time",
      dir: "desc",
      group: "none",
      limit: "100",
    });
  });

  test("a server error surfaces as an ApiError with its code", async () => {
    mockFetch({ "GET /api/v1/visits": () => json({ code: "db_busy" }, 500) });
    const { result } = renderHookWithProviders(() => useVisits(filter, order));
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error).toBeInstanceOf(ApiError);
    expect(result.current.error).toMatchObject({ status: 500, code: "db_busy" });
  });

  test("an unreadable search matches nothing instead of failing", async () => {
    mockFetch({ "GET /api/v1/visits": () => json({ code: "search_syntax" }, 400) });
    const { result } = renderHookWithProviders(() => useVisits(filter, order));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data?.pages).toEqual([{ items: [], nextCursor: null }]);
  });
});

describe("useVisit and useOpenTabs", () => {
  test("loads one visit by id", async () => {
    const requests = mockFetch({
      "GET /api/v1/visits/42": () =>
        json({ visit: visit({ id: 42 }), titles: [], intervals: [], openerVisitId: null }),
    });
    const { result } = renderHookWithProviders(() => useVisit(42));
    await waitFor(() => expect(result.current.data?.visit.id).toBe(42));
    expect(requests).toHaveLength(1);
  });

  test("a visit that no longer exists is null, not an error", async () => {
    mockFetch({ "GET /api/v1/visits/42": () => json({ code: "not_found" }, 404) });
    const { result } = renderHookWithProviders(() => useVisit(42));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toBeNull();
  });

  test("open tabs are only requested while the panel is open", () => {
    const requests = mockFetch({});
    renderHookWithProviders(() => useOpenTabs(false));
    expect(requests).toHaveLength(0);
  });
});

describe("useDeleteVisits", () => {
  test("deletes selected ids", async () => {
    const requests = mockFetch({ "DELETE /api/v1/visits": () => json({ deleted: 2 }) });
    const { result } = renderHookWithProviders(() => useDeleteVisits());
    await act(() => result.current.mutateAsync({ kind: "ids", ids: [3, 4] }));
    expect(requests.map((r) => [r.method, r.body])).toEqual([["DELETE", { ids: [3, 4] }]]);
    await waitFor(() => expect(result.current.data).toEqual({ deleted: 2 }));
  });

  test("deletes by filter with the time zone as a query param", async () => {
    const requests = mockFetch({ "DELETE /api/v1/visits": () => json({ deleted: 10 }) });
    const { result } = renderHookWithProviders(() => useDeleteVisits());
    await act(() => result.current.mutateAsync({ kind: "filter", filter }));
    expect(requests[0]?.body).toEqual({ q: "site:github.com", from: 1000, to: 2000 });
    expect(requests[0]?.url.searchParams.get("tz")).toBe("Europe/Vienna");
  });

  test("deleting everything sends an empty filter", async () => {
    const requests = mockFetch({ "DELETE /api/v1/visits": () => json({ deleted: 99 }) });
    const { result } = renderHookWithProviders(() => useDeleteVisits());
    const everything = { q: "", from: undefined, to: undefined, tz: "UTC" };
    await act(() => result.current.mutateAsync({ kind: "filter", filter: everything }));
    expect(requests[0]?.body).toEqual({});
  });

  test("a successful delete refreshes the loaded history", async () => {
    let lists = 0;
    mockFetch({
      "GET /api/v1/visits": () => {
        lists++;
        return json({ items: [], nextCursor: null });
      },
      "DELETE /api/v1/visits": () => json({ deleted: 1 }),
    });
    const { result } = renderHookWithProviders(() => ({
      list: useVisits(filter, order),
      remove: useDeleteVisits(),
    }));
    await waitFor(() => expect(result.current.list.isSuccess).toBe(true));
    await act(() => result.current.remove.mutateAsync({ kind: "ids", ids: [1] }));
    await waitFor(() => expect(lists).toBe(2));
  });
});
