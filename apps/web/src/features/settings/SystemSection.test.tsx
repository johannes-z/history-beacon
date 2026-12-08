import { describe, expect, test } from "bun:test";
import { installDom } from "../../testing/dom.ts";

installDom();
const { screen, within } = await import("@testing-library/react/pure");
const { json, mockFetch } = await import("../../testing/fetch.ts");
const { me } = await import("../../testing/fixtures.ts");
const { renderWithProviders } = await import("../../testing/render.tsx");
const { SystemSection } = await import("./SystemSection.tsx");
const { AdminSection } = await import("./AdminSection.tsx");

const admin = (freshLogin: boolean) =>
  me({ user: { id: 1, email: null, name: "Root", isAdmin: true }, freshLogin });

const metrics = {
  database: {
    sizeBytes: 1_540_000,
    freeBytes: 4096,
    walBytes: 0,
    schemaVersion: 5,
    sqliteVersion: "3.54.1",
  },
  runtime: { bunVersion: "1.4.6", uptimeMs: 4_320_000 },
  tables: [
    { name: "visits", rows: 12_345 },
    { name: "users", rows: 2 },
  ],
};

describe("SystemSection", () => {
  test("shows the database size, versions and the rows of every table", async () => {
    mockFetch({
      "GET /api/v1/auth/me": () => json(admin(true)),
      "GET /api/v1/admin/metrics": () => json(metrics),
    });
    renderWithProviders(<SystemSection />);
    expect(await screen.findByText("1.5 MB")).toBeDefined();
    expect(screen.getByText("3.54.1")).toBeDefined();
    expect(screen.getByText("1h 12m")).toBeDefined();
    const table = screen.getByRole("table", { name: "Tables" });
    expect(
      within(table)
        .getAllByRole("row")
        .slice(1)
        .map((r) => r.textContent),
    ).toEqual(["visits12,345", "users2"]);
  });
});

describe("admin sections without a recent sign-in", () => {
  // Unmocked admin requests reject: none may be sent before the user signs in again.
  for (const [name, Section] of [
    ["Administration", AdminSection],
    ["System", SystemSection],
  ] as const) {
    test(`${name} asks to sign in again instead of loading`, async () => {
      const requests = mockFetch({ "GET /api/v1/auth/me": () => json(admin(false)) });
      renderWithProviders(<Section />);
      expect(
        await screen.findByText("Administration needs a recent sign-in with your account."),
      ).toBeDefined();
      expect(screen.getByRole("link", { name: "Sign in again" })).toBeDefined();
      expect(requests.filter((r) => r.url.pathname.startsWith("/api/v1/admin"))).toEqual([]);
    });
  }
});
