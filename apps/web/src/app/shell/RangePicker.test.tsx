import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { installDom } from "../../testing/dom.ts";

installDom();
const { fireEvent, screen, waitFor } = await import("@testing-library/react/pure");
const { userEvent } = await import("@testing-library/user-event");
const { renderRoute, TEST_PREFERENCES } = await import("../../testing/render.tsx");
const { RangePicker } = await import("./RangePicker.tsx");

// 23:30 UTC is already the next day in Vienna.
const NOW = Date.UTC(2026, 11, 7, 23, 30);

beforeEach(() => setSystemTime(NOW));
afterEach(() => setSystemTime());

function Picker() {
  return <RangePicker fallback="30d" />;
}

async function renderPicker(url: string, timeZone = "UTC") {
  const view = await renderRoute(Picker, {
    path: "/history",
    url,
    prefs: { ...TEST_PREFERENCES, timeZone },
  });
  return { ...view, user: userEvent.setup() };
}

async function choose(user: ReturnType<typeof userEvent.setup>, option: string) {
  await user.click(screen.getByRole("button", { name: /^Date range/ }));
  await user.click(await screen.findByRole("menuitemradio", { name: option }));
}

describe("RangePicker", () => {
  test("shows the URL's range as the dates it covers, named in the label", async () => {
    await renderPicker("/history?range=7d");
    const button = screen.getByRole("button", {
      name: "Date range: Last 7 days, Nov 30, 2026 – Dec 7, 2026",
    });
    expect(button.textContent).toBe("Nov 30, 2026 – Dec 7, 2026");
  });

  test("without a range it shows the fallback and no date fields", async () => {
    await renderPicker("/history");
    expect(
      screen.getByRole("button", { name: "Date range: Last 30 days, Nov 7, 2026 – Dec 7, 2026" }),
    ).toBeTruthy();
    expect(screen.queryByLabelText("From")).toBeNull();
  });

  test("all time has no dates to show", async () => {
    await renderPicker("/history?range=all");
    expect(screen.getByRole("button", { name: "Date range: All time" }).textContent).toBe(
      "All time",
    );
  });

  test("a custom range shows both days inclusive", async () => {
    await renderPicker("/history?range=custom&from=2026-11-01&to=2026-11-30");
    expect(screen.getByRole("button", { name: /^Date range/ }).textContent).toBe(
      "Nov 1, 2026 – Nov 30, 2026",
    );
  });

  test("offers every range", async () => {
    const { user } = await renderPicker("/history");
    await user.click(screen.getByRole("button", { name: /^Date range/ }));
    expect((await screen.findAllByRole("menuitemradio")).map((o) => o.textContent)).toEqual([
      "Last 24 hours",
      "Last 7 days",
      "Last 30 days",
      "Last 90 days",
      "Last year",
      "All time",
      "Custom range",
    ]);
  });

  test("a preset range replaces custom dates and keeps the search", async () => {
    const { user, router } = await renderPicker(
      "/history?q=react&range=custom&from=2026-11-01&to=2026-11-30",
    );
    await choose(user, "Last 90 days");
    await waitFor(() => expect(router.state.location.search).toEqual({ q: "react", range: "90d" }));
    expect(screen.queryByLabelText("From")).toBeNull();
  });

  test("a custom range starts at today in the user's zone", async () => {
    const { user, router } = await renderPicker("/history?range=7d", "Europe/Vienna");
    await choose(user, "Custom range");
    await waitFor(() =>
      expect(router.state.location.search).toEqual({
        range: "custom",
        from: "2026-12-08",
        to: "2026-12-08",
      }),
    );
    expect(screen.getByLabelText("From").getAttribute("value")).toBe("2026-12-08");
  });

  test("switching back to custom keeps dates already in the URL", async () => {
    const { user, router } = await renderPicker("/history?range=all&from=2026-01-01&to=2026-01-31");
    await choose(user, "Custom range");
    await waitFor(() =>
      expect(router.state.location.search).toEqual({
        range: "custom",
        from: "2026-01-01",
        to: "2026-01-31",
      }),
    );
  });

  test("editing and clearing the dates writes them to the URL", async () => {
    const { router } = await renderPicker("/history?range=custom&from=2026-11-01&to=2026-11-30");
    fireEvent.change(screen.getByLabelText("To"), { target: { value: "2026-11-15" } });
    await waitFor(() => expect(router.state.location.search).toMatchObject({ to: "2026-11-15" }));
    fireEvent.change(screen.getByLabelText("From"), { target: { value: "" } });
    await waitFor(() =>
      expect(router.state.location.search).toEqual({ range: "custom", to: "2026-11-15" }),
    );
  });
});
