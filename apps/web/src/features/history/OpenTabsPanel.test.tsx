import { describe, expect, test } from "bun:test";
import { installDom } from "../../testing/dom.ts";
import { T0 } from "../../testing/fixtures.ts";

installDom();
const { screen, within } = await import("@testing-library/react/pure");
const { json, mockFetch } = await import("../../testing/fetch.ts");
const { renderWithProviders } = await import("../../testing/render.tsx");
const { ago, OpenTabsPanel } = await import("./OpenTabsPanel.tsx");

const HOUR = 3_600_000;
const tab = (url: string, title: string, faviconUrl: string | null, front = false) => ({
  visitId: 1,
  windowId: 1,
  url,
  title,
  startedAt: T0,
  faviconUrl,
  front,
});

const profile = (
  profileId: number,
  profileName: string,
  browser: string,
  live: boolean,
  tabs: ReturnType<typeof tab>[],
) => ({
  deviceId: 1,
  deviceName: "Work laptop",
  profileId,
  profileName,
  browser,
  live,
  lastSeenAt: Date.now() - 2 * HOUR,
  windows: tabs.length ? [{ windowId: 1, tabs }] : [],
});

describe("OpenTabsPanel", () => {
  test("groups a device's browser profiles and shows each tab's favicon or initial", async () => {
    mockFetch({
      "GET /api/v1/tabs/open": () =>
        json({
          tracked: [
            profile(10, "Default", "chrome", false, [
              tab(
                "https://github.com/pulls",
                "Pull requests",
                "https://github.com/favicon.ico",
                true,
              ),
            ]),
            profile(11, "Work", "edge", false, [tab("https://sqlite.org/fts5.html", "FTS5", null)]),
          ],
          synced: [
            {
              id: 3,
              name: "Pixel 9",
              browser: "chrome",
              lastModified: Date.now() - 25 * 60_000,
              windows: [{ tabs: [{ url: "https://oebb.at/", title: "ÖBB", faviconUrl: null }] }],
            },
          ],
        }),
    });
    renderWithProviders(<OpenTabsPanel open onClose={() => {}} />);
    const laptop = within(await screen.findByRole("region", { name: "Work laptop" }));
    expect(laptop.getByText("Last sync 2h ago")).toBeDefined();
    expect(laptop.getByText("Chrome · Default · Window 1 · 1 tab")).toBeDefined();
    expect(laptop.getByText("Edge · Work · Window 1 · 1 tab")).toBeDefined();
    expect(laptop.getByText("In front")).toBeDefined();
    const icons = laptop.getAllByRole("listitem").flatMap((li) => [...li.querySelectorAll("img")]);
    expect(icons.map((i) => i.getAttribute("src"))).toEqual(["https://github.com/favicon.ico"]);
    expect(laptop.getByText("S")).toBeDefined();
    const phone = within(screen.getByRole("region", { name: "Pixel 9" }));
    expect(phone.getByText("via Chrome Sync · 25m ago")).toBeDefined();
    expect(phone.getByRole("link", { name: "ÖBB" }).getAttribute("href")).toBe("https://oebb.at/");
  });

  test("a device is live when any of its profiles is", async () => {
    mockFetch({
      "GET /api/v1/tabs/open": () =>
        json({
          tracked: [
            profile(10, "Default", "chrome", false, []),
            profile(11, "Work", "edge", true, []),
          ],
          synced: [],
        }),
    });
    renderWithProviders(<OpenTabsPanel open onClose={() => {}} />);
    const laptop = within(await screen.findByRole("region", { name: "Work laptop" }));
    expect(laptop.getByText("Live")).toBeDefined();
    expect(laptop.getByText("No open tabs")).toBeDefined();
  });

  test("a failed load leaves the error to the page and says the tabs are unavailable", async () => {
    mockFetch({ "GET /api/v1/tabs/open": () => json({ code: "db_busy" }, 500) });
    renderWithProviders(<OpenTabsPanel open onClose={() => {}} />);
    expect(await screen.findByText("Open tabs aren't available right now.")).toBeDefined();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText(/db_busy/)).toBeNull();
  });
});

describe("ago", () => {
  test("rounds down to the largest whole unit", () => {
    expect(ago(T0 - 30_000, T0, "en")).toBe("this minute");
    expect(ago(T0 - 5 * 60_000, T0, "en")).toBe("5m ago");
    expect(ago(T0 - 3 * HOUR - 59 * 60_000, T0, "de")).toBe("vor 3 Std.");
    expect(ago(T0 - 50 * HOUR, T0, "en")).toBe("2d ago");
  });
});
