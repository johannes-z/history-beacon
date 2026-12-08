import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { installDom } from "../../testing/dom.ts";

installDom();
const { screen, waitFor, within } = await import("@testing-library/react/pure");
const { userEvent } = await import("@testing-library/user-event");
const { json, mockFetch } = await import("../../testing/fetch.ts");
const { renderRoute } = await import("../../testing/render.tsx");
const { Heatmap } = await import("./Heatmap.tsx");

const NOW = Date.UTC(2026, 11, 7, 12, 0);

beforeEach(() => setSystemTime(NOW));
afterEach(() => setSystemTime());

async function renderHeatmap(url: string) {
  const requests = mockFetch({
    "GET /api/v1/stats/heatmap": () =>
      json({
        visits: [
          { weekday: 1, hour: 14, visits: 3 },
          { weekday: 0, hour: 0, visits: 1 },
        ],
        active: [],
      }),
  });
  const view = await renderRoute(() => <Heatmap metric="visits" />, { path: "/dashboard", url });
  await screen.findByRole("link", { name: "Mon 14:00: 3" });
  return { ...view, requests, user: userEvent.setup() };
}

describe("Heatmap", () => {
  test("every weekday and hour is a named link to its visits in History", async () => {
    await renderHeatmap("/dashboard?range=7d&q=device%3Alaptop");
    const grid = screen.getByRole("grid", { name: "When you browse · visits" });
    expect(within(grid).getAllByRole("link")).toHaveLength(7 * 24);
    expect(screen.getByRole("link", { name: "Tue 3:00: 0" })).toBeDefined();
    const href = screen.getByRole("link", { name: "Mon 14:00: 3" }).getAttribute("href") ?? "";
    const params = new URL(href, location.origin).searchParams;
    expect(Object.fromEntries(params)).toEqual({
      q: "device:laptop weekday:mon hour:14",
      range: "7d",
    });
  });

  test("a click opens History with the dashboard's range and the cell's weekday and hour", async () => {
    const { router, user } = await renderHeatmap(
      "/dashboard?range=custom&from=2026-11-01&to=2026-11-30&q=weekday%3Afri",
    );
    await user.click(screen.getByRole("link", { name: "Mon 14:00: 3" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/history"));
    expect(router.state.location.search).toEqual({
      q: "weekday:mon hour:14",
      range: "custom",
      from: "2026-11-01",
      to: "2026-11-30",
    });
  });

  test.each(["{Enter}", " "])("%p on a focused cell opens it", async (key) => {
    const { router, user } = await renderHeatmap("/dashboard?range=30d");
    screen.getByRole("link", { name: "Sun 0:00: 1" }).focus();
    await user.keyboard(key);
    await waitFor(() => expect(router.state.location.pathname).toBe("/history"));
    expect(router.state.location.search).toEqual({ q: "weekday:sun hour:0", range: "30d" });
  });
});
