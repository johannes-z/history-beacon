import { describe, expect, test } from "bun:test";
import { installDom } from "../../testing/dom.ts";
import type { RecordedRequest } from "../../testing/fetch.ts";

installDom();
const { screen, waitFor, within } = await import("@testing-library/react/pure");
const { userEvent } = await import("@testing-library/user-event");
const { Toaster } = await import("@fluentui/react-components");
const { json, mockFetch } = await import("../../testing/fetch.ts");
const { T0 } = await import("../../testing/fixtures.ts");
const { renderWithProviders } = await import("../../testing/render.tsx");
const { RetentionCard } = await import("./RetentionCard.tsx");
const { TOASTER_ID } = await import("./ui.tsx");

const DAY = 86_400_000;
type Handlers = Parameters<typeof mockFetch>[0];
type State = { days: number | null; lastRun: { at: number; deleted: number } | null };

function renderRetention(state: State, handlers: Handlers = {}) {
  const requests = mockFetch({
    "GET /api/v1/admin/retention": () => json(state),
    ...handlers,
  });
  renderWithProviders(
    <>
      <Toaster toasterId={TOASTER_ID} />
      <RetentionCard />
    </>,
  );
  return { requests, user: userEvent.setup({ delay: null }) };
}

const sent = (requests: RecordedRequest[], method: string, path: string) =>
  requests.filter((r) => r.method === method && r.url.pathname === path).map((r) => r.body);

const put = (r: RecordedRequest) => {
  const days = typeof r.body === "object" && r.body && "days" in r.body ? r.body.days : undefined;
  const deleted = days === 30 ? 1234 : 0;
  return json({ days, lastRun: { at: T0, deleted }, deleted });
};

describe("RetentionCard", () => {
  test("shows the current period, when cleanup last ran and the periods longest first", async () => {
    const { user } = renderRetention({ days: 365, lastRun: { at: T0, deleted: 12 } });
    const dropdown = await screen.findByRole("combobox", { name: "Keep history for" });
    expect(dropdown.textContent).toBe("1 year");
    expect(
      screen.getByText(
        "Last cleanup Dec 7, 2026 09:30 AM: 12 visits deleted. Cleanup runs every hour.",
      ),
    ).toBeDefined();
    await user.click(dropdown);
    expect((await screen.findAllByRole("option")).map((o) => o.textContent)).toEqual([
      "Forever",
      "5 years",
      "2 years",
      "1 year",
      "6 months",
      "3 months",
      "30 days",
    ]);
  });

  test("defaults to forever before cleanup has run", async () => {
    renderRetention({ days: null, lastRun: null });
    const dropdown = await screen.findByRole("combobox", { name: "Keep history for" });
    expect(dropdown.textContent).toBe("Forever");
    expect(screen.getByText("Cleanup hasn't run yet. It runs every hour.")).toBeDefined();
  });

  test("shortening asks with the cutoff date and count, then saves", async () => {
    const { requests, user } = renderRetention(
      { days: 365, lastRun: null },
      {
        "POST /api/v1/admin/retention/preview": () => json({ cutoff: T0 - 30 * DAY, visits: 1234 }),
        "PUT /api/v1/admin/retention": put,
      },
    );
    await user.click(await screen.findByRole("combobox", { name: "Keep history for" }));
    await user.click(await screen.findByRole("option", { name: "30 days" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Delete older history?" }));
    expect(
      dialog.getByText(
        "Visits before Nov 7, 2026 will be deleted permanently for all users: 1,234 visits right now, and more as they age.",
      ),
    ).toBeDefined();
    expect(sent(requests, "POST", "/api/v1/admin/retention/preview")).toEqual([{ days: 30 }]);
    expect(sent(requests, "PUT", "/api/v1/admin/retention")).toEqual([]);
    await user.click(dialog.getByRole("button", { name: "Delete and save" }));
    expect(await screen.findByText("Saved. 1,234 visits deleted.")).toBeDefined();
    expect(sent(requests, "PUT", "/api/v1/admin/retention")).toEqual([{ days: 30 }]);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  test("cancelling the confirmation saves nothing", async () => {
    const { requests, user } = renderRetention(
      { days: null, lastRun: null },
      {
        "POST /api/v1/admin/retention/preview": () => json({ cutoff: T0 - 1825 * DAY, visits: 0 }),
      },
    );
    await user.click(await screen.findByRole("combobox", { name: "Keep history for" }));
    await user.click(await screen.findByRole("option", { name: "5 years" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Delete older history?" }));
    await user.click(dialog.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent(requests, "PUT", "/api/v1/admin/retention")).toEqual([]);
  });

  test("a longer period or forever saves without asking", async () => {
    const { requests, user } = renderRetention(
      { days: 90, lastRun: null },
      { "PUT /api/v1/admin/retention": put },
    );
    await user.click(await screen.findByRole("combobox", { name: "Keep history for" }));
    await user.click(await screen.findByRole("option", { name: "Forever" }));
    await waitFor(() =>
      expect(sent(requests, "PUT", "/api/v1/admin/retention")).toEqual([{ days: null }]),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(sent(requests, "POST", "/api/v1/admin/retention/preview")).toEqual([]);
  });
});
