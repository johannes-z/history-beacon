import { describe, expect, test } from "bun:test";
import { fakeHeights, installDom } from "../../testing/dom.ts";

installDom();
fakeHeights({ clientHeight: 400, offsetHeight: 44 });
const { screen, waitFor, within } = await import("@testing-library/react/pure");
const { userEvent } = await import("@testing-library/user-event");
const { json, mockFetch } = await import("../../testing/fetch.ts");
const { devices, T0, visit } = await import("../../testing/fixtures.ts");
const { renderRoute } = await import("../../testing/render.tsx");
const { SessionsPage } = await import("./SessionsPage.tsx");
const { activityShares } = await import("./ActivityBar.tsx");

const MIN = 60_000;
const session = {
  start: T0,
  end: T0 + 60 * MIN,
  foregroundMs: 45 * MIN,
  activeMs: 30 * MIN,
  profileIds: [10],
  visits: 2,
  topDomains: ["github.com", "bun.sh"],
};

async function renderSessions(items: (typeof session)[]) {
  mockFetch({
    "GET /api/v1/stats/sessions": () => json({ items }),
    "GET /api/v1/devices": () =>
      json({
        ...devices,
        profiles: [{ id: 10, deviceId: 1, name: "Default", browser: "chrome", createdAt: T0 }],
      }),
    "GET /api/v1/visits": () =>
      json({ items: [visit({ id: 1 }), visit({ id: 2, title: "Bun docs" })], nextCursor: null }),
  });
  await renderRoute(SessionsPage, { path: "/sessions", url: "/sessions" });
  return userEvent.setup();
}

describe("activityShares", () => {
  test("splits the length into active, idle and away time", () => {
    expect(activityShares(session)).toEqual({ active: 30 * MIN, idle: 15 * MIN, away: 15 * MIN });
  });

  test("never reports negative shares for inconsistent figures", () => {
    expect(
      activityShares({ start: 0, end: MIN, foregroundMs: 2 * MIN, activeMs: 3 * MIN }),
    ).toEqual({ active: 3 * MIN, idle: 0, away: 0 });
  });
});

describe("SessionsPage", () => {
  test("each session shows its time, devices, activity, domains and figures", async () => {
    await renderSessions([session]);
    const list = await screen.findByRole("list", {
      name: "Browsing sessions in the selected period",
    });
    const card = await within(list).findByText(/09:30 AM – 10:30 AM · Work laptop/);
    expect(card).toBeDefined();
    expect(
      screen.getByRole("img", { name: "30m active, 15m idle, 15m away from the browser" }),
    ).toBeDefined();
    expect(screen.getByRole("link", { name: "github.com" }).getAttribute("href")).toBe(
      "/domains/github.com",
    );
    const figures = Object.fromEntries(
      screen.getAllByRole("term").map((dt) => [dt.textContent, dt.nextElementSibling?.textContent]),
    );
    expect(figures).toEqual({ Duration: "1h", "Est. active time": "30m", Visits: "2" });
  });

  test("the chevron shows and hides the session's visits", async () => {
    const user = await renderSessions([session]);
    const show = await screen.findByRole("button", {
      name: "Show visits of the session starting Dec 7, 2026 09:30 AM",
    });
    expect(show.getAttribute("aria-expanded")).toBe("false");
    await user.click(show);
    const hide = screen.getByRole("button", { name: /^Hide visits of the session/ });
    expect(hide.getAttribute("aria-expanded")).toBe("true");
    const controlled = document.getElementById(hide.getAttribute("aria-controls") ?? "");
    expect(controlled).not.toBeNull();
    await waitFor(() => expect(screen.getByRole("link", { name: "Bun docs" })).toBeDefined());
    const history = screen.getByRole("link", {
      name: "Show the visits of the session starting Dec 7, 2026 09:30 AM in History",
    });
    expect(history.textContent).toBe("Open in History");
    const href = new URL(history.getAttribute("href") ?? "", "http://localhost");
    expect(href.pathname).toBe("/history");
    expect(href.searchParams.get("q")).toBe("after:2026-12-07T09:30 before:2026-12-07T10:31");
    await user.click(hide);
    expect(screen.queryByRole("link", { name: "Bun docs" })).toBeNull();
  });

  test("an empty period says so", async () => {
    await renderSessions([]);
    expect(await screen.findByText("No browsing sessions in this period.")).toBeDefined();
  });
});
