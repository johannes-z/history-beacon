import { describe, expect, test } from "bun:test";
import { installDom } from "../../testing/dom.ts";

installDom();
const { screen, waitFor, within } = await import("@testing-library/react/pure");
const { userEvent } = await import("@testing-library/user-event");
const { json, mockFetch } = await import("../../testing/fetch.ts");
const { renderRoute } = await import("../../testing/render.tsx");
const { OpenTabsPage } = await import("./OpenTabsPage.tsx");

const openTabs = {
  tracked: [],
  synced: [
    {
      id: 3,
      name: "Pixel 9",
      browser: "chrome",
      lastModified: Date.now() - 5 * 60_000,
      windows: [{ tabs: [{ url: "https://oebb.at/", title: "ÖBB", faviconUrl: null }] }],
    },
  ],
};

describe("OpenTabsPage", () => {
  test("shows every device's tabs under the page heading, whatever the search", async () => {
    mockFetch({ "GET /api/v1/tabs/open": () => json(openTabs) });
    await renderRoute(OpenTabsPage, { path: "/tabs", url: "/tabs?q=github" });
    expect(screen.getByRole("heading", { level: 1, name: "Open tabs" })).toBeDefined();
    const phone = within(await screen.findByRole("region", { name: "Pixel 9" }));
    expect(phone.getByRole("link", { name: "ÖBB" }).getAttribute("href")).toBe("https://oebb.at/");
  });

  test("Refresh loads the tabs again", async () => {
    const requests = mockFetch({ "GET /api/v1/tabs/open": () => json(openTabs) });
    await renderRoute(OpenTabsPage, { path: "/tabs", url: "/tabs" });
    await screen.findByRole("region", { name: "Pixel 9" });
    expect(requests).toHaveLength(1);
    const refresh = screen.getByRole("button", { name: "Refresh" });
    await waitFor(() => expect(refresh.hasAttribute("disabled")).toBe(false));
    await userEvent.setup().click(refresh);
    await waitFor(() => expect(requests).toHaveLength(2));
  });
});
