import { describe, expect, test } from "bun:test";
import { installDom } from "../../testing/dom.ts";

installDom();
const { screen, within } = await import("@testing-library/react/pure");
const { apiError, json, mockFetch } = await import("../../testing/fetch.ts");
const { me, T0 } = await import("../../testing/fixtures.ts");
const { renderWithProviders } = await import("../../testing/render.tsx");
const { SessionsSection } = await import("./SessionsSection.tsx");

const DAY = 86_400_000;
const session = (id: string, patch: { label: string; authMethod: string; current: boolean }) => ({
  id,
  createdAt: T0,
  lastSeenAt: T0,
  expiresAt: T0 + 90 * DAY,
  ...patch,
});

describe("SessionsSection", () => {
  test("a failed load leaves a short note instead of an error bar of its own", async () => {
    mockFetch({
      "GET /api/v1/web-sessions": () => apiError(500, "internal"),
      "GET /api/v1/auth/me": () => json(me()),
    });
    renderWithProviders(<SessionsSection />);
    expect(await screen.findByText("Not available right now.")).toBeDefined();
    expect(screen.queryByText(/Something went wrong/)).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
  });

  test("each session shows its browser, sign-in method and last activity, with its dates as a caption", async () => {
    mockFetch({
      "GET /api/v1/web-sessions": () =>
        json({
          items: [
            session("a", { label: "Chrome on Windows", authMethod: "dev", current: true }),
            session("b", { label: "Chrome on Android", authMethod: "sync_code", current: false }),
          ],
        }),
      "GET /api/v1/auth/me": () => json(me()),
    });
    renderWithProviders(<SessionsSection />);
    const table = await screen.findByRole("table", { name: "Web sessions" });
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((c) => c.textContent),
    ).toEqual(["Signed in on", "Signed in with", "Last active", "Actions"]);
    const rows = within(table).getAllByRole("row").slice(1);
    expect(
      rows.map((r) =>
        within(r)
          .getAllByRole("cell")
          .map((c) => c.textContent),
      ),
    ).toEqual([
      [
        "Chrome on WindowsThis sessionSigned in Dec 7, 2026 09:30 AM · Expires Mar 7, 2027 09:30 AM",
        "Development login",
        "Dec 7, 2026 09:30 AM",
        "",
      ],
      [
        "Chrome on AndroidSigned in Dec 7, 2026 09:30 AM · Expires Mar 7, 2027 09:30 AM",
        "Sync code",
        "Dec 7, 2026 09:30 AM",
        "Sign out",
      ],
    ]);
  });
});
