import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import type { api } from "../../app/api.ts";
import { installDom } from "../../testing/dom.ts";

installDom();
const { screen, waitFor, within } = await import("@testing-library/react/pure");
const { userEvent } = await import("@testing-library/user-event");
const { apiError, json, mockFetch } = await import("../../testing/fetch.ts");
const { renderRoute } = await import("../../testing/render.tsx");
const { PageError } = await import("../../app/shell/PageError.tsx");
const { KpiTiles } = await import("./KpiTiles.tsx");

type Compare = NonNullable<Awaited<ReturnType<typeof api.stats.compare.get>>["data"]>;
type Summary = Compare["current"];

const NOW = Date.UTC(2026, 11, 7, 12, 34, 56);
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

const summary = (patch: Partial<Summary> = {}): Summary => ({
  visits: 1234,
  uniqueUrls: 300,
  uniqueDomains: 56,
  sessions: 7,
  openTabMs: 4_320_000,
  foregroundMs: 3_600_000,
  activeMs: 1_800_000,
  measuredVisits: 1234,
  unmeasuredVisits: 0,
  avgVisitActiveMs: 1_459,
  medianVisitActiveMs: 900,
  avgDailyActiveMs: 1_800_000,
  activeDays: 1,
  ...patch,
});

const compare = (patch: Partial<Compare> = {}): Compare => ({
  current: summary(),
  previous: summary({ visits: 1000, openTabMs: 4_320_000, foregroundMs: 7_200_000, activeMs: 0 }),
  previousRange: { from: Date.UTC(2026, 10, 23), to: Date.UTC(2026, 10, 30) },
  ...patch,
});

beforeEach(() => setSystemTime(NOW));
afterEach(() => setSystemTime());

function renderTiles(url: string) {
  return renderRoute(KpiTiles, { path: "/dashboard", url });
}

/** The tile whose label is `label`, as the user reads it: label, value and change. */
function tile(label: string) {
  const labelEl = screen.getByText(label, { selector: "span" });
  const card = labelEl.closest(".fui-Card");
  if (!(card instanceof HTMLElement)) throw new Error(`No tile for ${label}`);
  return card.textContent;
}

describe("KpiTiles", () => {
  test("labels each figure and formats counts and durations", async () => {
    mockFetch({ "GET /api/v1/stats/compare": () => json(compare()) });
    await renderTiles("/dashboard?range=all");
    expect(await screen.findByText("1,234")).toBeDefined();
    expect(tile("Visits")).toBe("Visits1,234Page loads and in-page navigations");
    expect(tile("Domains")).toBe("Domains56Different sites visited");
    expect(tile("Activity sessions")).toBe(
      "Activity sessions7Stretches of browsing between pauses",
    );
    expect(tile("Open-tab time")).toBe("Open-tab time1h 12mSum of visit durations, all tabs");
    expect(tile("Foreground time")).toBe("Foreground time1hTab visible in the focused window");
    expect(tile("Est. active time")).toBe("Est. active time30mForeground without idle periods");
  });

  test("an unknown open-tab time shows a dash", async () => {
    mockFetch({
      "GET /api/v1/stats/compare": () => json(compare({ current: summary({ openTabMs: null }) })),
    });
    await renderTiles("/dashboard?range=all");
    await screen.findByText("1,234");
    expect(tile("Open-tab time")).toBe("Open-tab time—Sum of visit durations, all tabs");
  });

  test.each([
    [
      1,
      "1 visit has no measured duration (imported, synced or still open) and isn't part of the time totals.",
    ],
    [
      3,
      "3 visits have no measured duration (imported, synced or still open) and aren't part of the time totals.",
    ],
  ])("notes %i synced, imported or open visits without a duration", async (count, note) => {
    mockFetch({
      "GET /api/v1/stats/compare": () =>
        json(compare({ current: summary({ unmeasuredVisits: count }) })),
    });
    await renderTiles("/dashboard?range=all");
    expect(await screen.findByText(note)).toBeDefined();
  });

  test("no note when every visit was measured, and no comparison for all time", async () => {
    mockFetch({ "GET /api/v1/stats/compare": () => json(compare()) });
    await renderTiles("/dashboard?range=all");
    await screen.findByText("1,234");
    expect(screen.queryByText(/no measured duration/)).toBeNull();
    expect(screen.queryByText(/^Compared with/)).toBeNull();
    expect(screen.queryByText(/vs previous/)).toBeNull();
  });

  test("a bounded range compares with the previous period", async () => {
    mockFetch({ "GET /api/v1/stats/compare": () => json(compare()) });
    await renderTiles("/dashboard?range=7d");
    expect(await screen.findByText("Compared with Nov 23, 2026 – Nov 29, 2026.")).toBeDefined();
    expect(tile("Visits")).toBe(
      "Visits1,234+23% vs previous 7 daysPage loads and in-page navigations",
    );
    expect(tile("Open-tab time")).toBe(
      "Open-tab time1h 12m±0% vs previous 7 daysSum of visit durations, all tabs",
    );
    expect(tile("Foreground time")).toBe(
      "Foreground time1h−50% vs previous 7 daysTab visible in the focused window",
    );
    // Against an empty previous period a percentage means nothing.
    expect(tile("Est. active time")).toBe("Est. active time30mForeground without idle periods");
  });

  test("an empty previous period says so", async () => {
    mockFetch({
      "GET /api/v1/stats/compare": () =>
        json(compare({ previous: summary({ visits: 0, activeMs: 0 }) })),
    });
    await renderTiles("/dashboard?range=30d");
    expect(
      await screen.findByText("No data in the previous period to compare with."),
    ).toBeDefined();
  });

  test("requests the URL's range up to now, in the user's zone, with the search", async () => {
    const requests = mockFetch({ "GET /api/v1/stats/compare": () => json(compare()) });
    await renderTiles("/dashboard?range=7d&q=site%3Agithub.com");
    await screen.findByText("1,234");
    const now = Math.floor(NOW / MINUTE) * MINUTE;
    expect(Object.fromEntries(requests[0]?.url.searchParams ?? [])).toEqual({
      q: "site:github.com",
      from: String(now - 7 * DAY),
      to: String(now),
      tz: "UTC",
    });
  });

  test("without a range the dashboard shows the last 30 days", async () => {
    const requests = mockFetch({ "GET /api/v1/stats/compare": () => json(compare()) });
    await renderTiles("/dashboard");
    await screen.findByText("1,234");
    const now = Math.floor(NOW / MINUTE) * MINUTE;
    expect(requests[0]?.url.searchParams.get("from")).toBe(String(now - 30 * DAY));
  });

  test("a failure marks the tiles unavailable and the page error retries it", async () => {
    let calls = 0;
    mockFetch({
      "GET /api/v1/stats/compare": () =>
        ++calls === 1 ? apiError(500, "db_busy") : json(compare()),
    });
    await renderRoute(
      () => (
        <>
          <PageError />
          <KpiTiles />
        </>
      ),
      { path: "/dashboard", url: "/dashboard?range=all" },
    );
    expect(await screen.findByText("Not available right now.")).toBeDefined();
    const error = screen.getByText("Some data couldn't be loaded (db_busy).");
    const bar = error.closest(".fui-MessageBar");
    if (!(bar instanceof HTMLElement)) throw new Error("no message bar");
    await userEvent.setup().click(within(bar).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.getByText("1,234")).toBeDefined());
  });
});
