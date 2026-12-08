import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { installDom } from "../../testing/dom.ts";

installDom();
const { screen } = await import("@testing-library/react/pure");
const { json, mockFetch } = await import("../../testing/fetch.ts");
const { renderRoute } = await import("../../testing/render.tsx");
const { TopSites } = await import("./TopLists.tsx");

const NOW = Date.UTC(2026, 11, 7, 12, 34, 56);
const ICON = "data:image/png;base64,iVBORw0KGgo=";

beforeEach(() => setSystemTime(NOW));
afterEach(() => setSystemTime());

describe("TopSites", () => {
  test("ranks sites by host, names them by host and links each to its History", async () => {
    const requests = mockFetch({
      "GET /api/v1/stats/top-hosts": () =>
        json({
          items: [
            { host: "web.telegram.org", visits: 42, activeMs: 600_000, faviconUrl: ICON },
            { host: "mail.google.com", visits: 7, activeMs: null, faviconUrl: null },
          ],
        }),
    });
    await renderRoute(() => <TopSites metric="visits" />, {
      path: "/dashboard",
      url: "/dashboard?range=7d&q=-title%3Aspam",
    });
    const telegram = await screen.findByRole("link", { name: "web.telegram.org" });
    const href = new URL(telegram.getAttribute("href") ?? "", "http://app.test");
    expect(href.pathname).toBe("/history");
    expect(href.searchParams.get("q")).toBe("-title:spam host:web.telegram.org");
    expect(href.searchParams.get("range")).toBe("7d");
    expect(screen.getByRole("link", { name: "mail.google.com" })).toBeDefined();
    expect(screen.getByText("Top sites")).toBeDefined();
    // The favicon where one is known, the site's initial where none is.
    expect([...document.querySelectorAll("img")].map((i) => i.getAttribute("src"))).toEqual([ICON]);
    expect(screen.getByText("M")).toBeDefined();
    expect(requests[0]?.url.searchParams.get("by")).toBe("visits");
  });
});
