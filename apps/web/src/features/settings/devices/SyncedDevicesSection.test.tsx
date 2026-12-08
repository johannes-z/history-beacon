import { describe, expect, test } from "bun:test";
import { installDom } from "../../../testing/dom.ts";
import type { RecordedRequest } from "../../../testing/fetch.ts";
import type { DevicesData, SyncedDevice } from "../queries.ts";

installDom();
const { screen, waitFor, within } = await import("@testing-library/react/pure");
const { userEvent } = await import("@testing-library/user-event");
const { Toaster } = await import("@fluentui/react-components");
const { json, mockFetch } = await import("../../../testing/fetch.ts");
const { devices, T0 } = await import("../../../testing/fixtures.ts");
const { renderWithProviders } = await import("../../../testing/render.tsx");
const { SyncedDevicesSection } = await import("./SyncedDevicesSection.tsx");
const { TOASTER_ID } = await import("../ui.tsx");

function synced(patch: Partial<SyncedDevice>): SyncedDevice {
  return {
    id: 1,
    syncName: "Pixel 9 Pro",
    displayName: null,
    browser: "chrome",
    lastModified: T0,
    linkedDeviceId: null,
    hidden: false,
    tabCount: 3,
    suggestedDeviceId: null,
    sameNameDeviceId: null,
    ...patch,
  };
}

const data: DevicesData = {
  ...devices,
  syncedDevices: [
    synced({ id: 1 }),
    synced({ id: 2, syncName: "DESKTOP-7Q2K", suggestedDeviceId: 2, tabCount: 1 }),
    synced({ id: 3, syncName: "LAPTOP-1", displayName: "Old laptop", linkedDeviceId: 1 }),
    synced({ id: 4, syncName: "iPad", hidden: true }),
    synced({ id: 5, syncName: "HOME PC", sameNameDeviceId: 2, suggestedDeviceId: 2 }),
  ],
};

function renderSynced(initial: DevicesData = data) {
  const requests = mockFetch({
    "GET /api/v1/devices": () => json(initial),
    "PUT /api/v1/synced-devices/1": () => json({ ok: true }),
    "PUT /api/v1/synced-devices/2": () => json({ ok: true }),
    "PUT /api/v1/synced-devices/4": () => json({ ok: true }),
  });
  renderWithProviders(
    <>
      <Toaster toasterId={TOASTER_ID} />
      <SyncedDevicesSection />
    </>,
  );
  return { requests, user: userEvent.setup({ delay: null }) };
}

const puts = (requests: RecordedRequest[], id: number) =>
  requests
    .filter((r) => r.method === "PUT" && r.url.pathname === `/api/v1/synced-devices/${id}`)
    .map((r) => r.body);

async function row(name: string) {
  const table = await screen.findByRole("table", { name: "Synced devices" });
  const found = within(table)
    .getAllByRole("row")
    .find((r) => r.textContent?.includes(name));
  if (!found) throw new Error(`No row ${name}`);
  return within(found);
}

describe("SyncedDevicesSection", () => {
  test("lists each synced device with its browser, tabs and status", async () => {
    renderSynced();
    const table = await screen.findByRole("table", { name: "Synced devices" });
    expect(
      within(table)
        .getAllByRole("row")
        .slice(1)
        .map((r) =>
          within(r)
            .getAllByRole("cell")
            .slice(0, 4)
            .map((c) => c.textContent),
        ),
    ).toEqual([
      ["Pixel 9 Pro", "Chrome3 open tabs", "Dec 7, 2026 09:30 AM", "Shown in open tabs"],
      ["DESKTOP-7Q2K", "Chrome1 open tab", "Dec 7, 2026 09:30 AM", "Its open tabs match Home PC"],
      [
        "Old laptopSync name: LAPTOP-1",
        "Chrome3 open tabs",
        "Dec 7, 2026 09:30 AM",
        "Linked to Work laptop",
      ],
      ["iPad", "Chrome3 open tabs", "Dec 7, 2026 09:30 AM", "Hidden"],
      ["HOME PC", "Chrome3 open tabs", "Dec 7, 2026 09:30 AM", "Same name as Home PC: tabs hidden"],
    ]);
  });

  test("the empty state says how to get synced devices", async () => {
    renderSynced(devices);
    expect(await screen.findByText(/No synced devices yet/)).toBeDefined();
  });

  test("a suggested device links with one click", async () => {
    const { requests, user } = renderSynced();
    const desktop = await row("DESKTOP-7Q2K");
    await user.click(desktop.getByRole("button", { name: "Link" }));
    await waitFor(() => expect(puts(requests, 2)).toEqual([{ linkedDeviceId: 2 }]));
  });

  test("links a device chosen in the dialog", async () => {
    const { requests, user } = renderSynced();
    const pixel = await row("Pixel 9 Pro");
    await user.click(pixel.getByRole("button", { name: "Link to device…" }));
    const dialog = within(
      await screen.findByRole("dialog", { name: "Link Pixel 9 Pro to a device" }),
    );
    await user.click(dialog.getByRole("combobox", { name: /Linked to/ }));
    await user.click(await screen.findByRole("option", { name: "Work laptop" }));
    await user.click(dialog.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(puts(requests, 1)).toEqual([{ linkedDeviceId: 1 }]));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  test("hiding and showing again go through the row's menu", async () => {
    const { requests, user } = renderSynced();
    await user.click((await row("Pixel 9 Pro")).getByRole("button", { name: "More actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Hide" }));
    await user.click((await row("iPad")).getByRole("button", { name: "More actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Show again" }));
    await waitFor(() => expect(puts(requests, 1)).toEqual([{ hidden: true }]));
    await waitFor(() => expect(puts(requests, 4)).toEqual([{ hidden: false }]));
  });
});
