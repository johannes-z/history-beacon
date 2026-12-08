import { afterAll, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import { installDom } from "../../../testing/dom.ts";
import type { DevicesData, Profile } from "../queries.ts";

installDom();
const { screen, within } = await import("@testing-library/react/pure");
const { userEvent } = await import("@testing-library/user-event");
const { apiError, json, mockFetch } = await import("../../../testing/fetch.ts");
const { devices, me, T0 } = await import("../../../testing/fixtures.ts");
const { renderWithProviders } = await import("../../../testing/render.tsx");
const { DevicesSection } = await import("./DevicesSection.tsx");

function profile(patch: Partial<Profile>): Profile {
  return {
    id: 10,
    deviceId: 1,
    name: "Default",
    nameSource: "auto",
    detectedName: null,
    browser: "chrome",
    browserVersion: "131.0.1",
    lastSeenAt: T0,
    syncIntervalMs: 60_000,
    trackingEnabled: true,
    tracked: true,
    ...patch,
  };
}

const key = (
  id: number,
  profileId: number,
  patch: Partial<DevicesData["apiKeys"][number]> = {},
) => ({
  id,
  profileId,
  prefix: `k${id}`,
  createdAt: T0,
  expiresAt: null,
  lastUsedAt: T0,
  revokedAt: null,
  ...patch,
});

// Fetched right after T0, so a profile seen at T0 is live and one seen a day earlier isn't.
const data: DevicesData = {
  ...devices,
  profiles: [
    profile({ id: 10, name: "Default" }),
    profile({ id: 11, name: "Work", browser: "edge", lastSeenAt: T0 - 86_400_000 }),
    profile({ id: 12, name: "Old", lastSeenAt: null, trackingEnabled: false }),
    profile({
      id: 13,
      deviceId: 3,
      name: "Edge Sync",
      browser: "edge",
      tracked: false,
      syncIntervalMs: null,
    }),
  ],
  apiKeys: [
    key(1, 10, { expiresAt: Date.UTC(2027, 11, 7) }),
    key(2, 11),
    key(3, 12, { revokedAt: T0 }),
  ],
};

beforeAll(() => setSystemTime(new Date(T0 + 30_000)));
afterAll(() => setSystemTime());

function renderDevices() {
  mockFetch({
    "GET /api/v1/devices": () => json(data),
    "GET /api/v1/auth/me": () => json(me()),
  });
  renderWithProviders(<DevicesSection />);
}

/** Each profile row of a device's table as its cell texts. */
async function rows(device: string) {
  const table = await screen.findByRole("table", { name: `Browser profiles of ${device}` });
  return within(table)
    .getAllByRole("row")
    .slice(1)
    .map((r) =>
      within(r)
        .getAllByRole("cell")
        .slice(0, 5)
        .map((c) => c.textContent),
    );
}

describe("DevicesSection", () => {
  test("groups browser profiles by device with their status, last sync, interval and keys", async () => {
    renderDevices();
    expect(await rows("Work laptop")).toEqual([
      [
        "Default",
        "Chrome 131",
        "Live",
        "Dec 7, 2026 09:30 AMSyncs every 1m",
        "hb_k1…Used Dec 7, 2026 09:30 AM · Expires Dec 7, 2027",
      ],
      [
        "Work",
        "Edge 131",
        "Connected",
        "Dec 6, 2026 09:30 AMSyncs every 1m",
        "hb_k2…Used Dec 7, 2026 09:30 AM",
      ],
      [
        "Old",
        "Chrome 131",
        "DisconnectedTracking paused",
        "Never syncedSyncs every 1m",
        "hb_k3…Revoked",
      ],
    ]);
    expect(await rows("Other synced devices")).toEqual([
      ["Edge Sync", "Edge 131", "Via browser sync", "Dec 7, 2026 09:30 AM", ""],
    ]);
  });

  test("an old sign-in is asked to sign in again, without failing the page's load", async () => {
    mockFetch({
      "GET /api/v1/devices": () => json(data),
      "GET /api/v1/auth/me": () => json(me({ freshLogin: true })),
      "GET /api/v1/sync-code": () => apiError(403, "fresh_login_required"),
    });
    const { client } = renderWithProviders(<DevicesSection />);
    const user = userEvent.setup({ delay: null });
    await user.click(await screen.findByRole("button", { name: "Show sync code" }));
    expect(
      await screen.findByText("This action needs a recent sign-in with your account."),
    ).toBeDefined();
    expect(screen.getByRole("link", { name: "Sign in again" })).toBeDefined();
    expect(
      client.getQueryCache().findAll({ predicate: (q) => q.state.status === "error" }),
    ).toEqual([]);
  });

  test("a sync code that fails to load leaves a short note; the page reports the failure once", async () => {
    mockFetch({
      "GET /api/v1/devices": () => json(data),
      "GET /api/v1/auth/me": () => json(me({ freshLogin: true })),
      "GET /api/v1/sync-code": () => apiError(500, "internal"),
    });
    const { client } = renderWithProviders(<DevicesSection />);
    const user = userEvent.setup({ delay: null });
    await user.click(await screen.findByRole("button", { name: "Show sync code" }));
    expect(await screen.findByText("Not available right now.")).toBeDefined();
    expect(screen.queryByText(/Something went wrong/)).toBeNull();
    expect(
      client
        .getQueryCache()
        .findAll({ predicate: (q) => q.state.status === "error" })
        .map((q) => q.queryKey),
    ).toEqual([["settings", "sync-code"]]);
  });

  test("each device shows its detected name and can be renamed from its header", async () => {
    renderDevices();
    const laptop = within(await screen.findByRole("region", { name: "Work laptop" }));
    expect(laptop.getByText(/Detected as Chrome on Windows 11/)).toBeDefined();
    expect(laptop.getByRole("button", { name: "Rename" })).toBeDefined();
  });
});
