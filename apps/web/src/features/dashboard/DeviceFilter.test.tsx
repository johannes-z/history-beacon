import { describe, expect, test } from "bun:test";
import { installDom } from "../../testing/dom.ts";

installDom();
const { screen, waitFor } = await import("@testing-library/react/pure");
const { userEvent } = await import("@testing-library/user-event");
const { json, mockFetch } = await import("../../testing/fetch.ts");
const { devices } = await import("../../testing/fixtures.ts");
const { renderRoute } = await import("../../testing/render.tsx");
const { DeviceFilter } = await import("./DeviceFilter.tsx");

async function renderFilter(url: string) {
  mockFetch({ "GET /api/v1/devices": () => json(devices) });
  const view = await renderRoute(DeviceFilter, { path: "/dashboard", url });
  return { ...view, user: userEvent.setup() };
}

describe("DeviceFilter", () => {
  test("without a device term it shows all devices", async () => {
    await renderFilter("/dashboard");
    expect(screen.getByRole("button", { name: "Devices: All devices" })).toBeDefined();
  });

  test("checking devices writes device terms into the search and keeps the rest", async () => {
    const { router, user } = await renderFilter("/dashboard?q=site%3Agithub.com");
    await user.click(screen.getByRole("button", { name: /^Devices/ }));
    await user.click(await screen.findByRole("menuitemcheckbox", { name: "Work laptop" }));
    await waitFor(() =>
      expect(router.state.location.search).toEqual({
        q: 'site:github.com device:"Work laptop"',
      }),
    );
    expect(screen.getByRole("button", { name: "Devices: Work laptop" })).toBeDefined();
    await user.click(await screen.findByRole("menuitemcheckbox", { name: "Home PC" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Devices: 2 devices" })).toBeDefined(),
    );
  });

  test("all devices clears the device terms", async () => {
    const { router, user } = await renderFilter("/dashboard?q=device%3A%22Home+PC%22");
    expect(screen.getByRole("button", { name: "Devices: Home PC" })).toBeDefined();
    await user.click(screen.getByRole("button", { name: /^Devices/ }));
    await user.click(await screen.findByRole("menuitem", { name: "All devices" }));
    await waitFor(() => expect(router.state.location.search).toEqual({}));
  });
});
