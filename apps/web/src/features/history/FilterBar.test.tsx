import { describe, expect, test } from "bun:test";
import { installDom } from "../../testing/dom.ts";

installDom();
const { screen, waitFor, within } = await import("@testing-library/react/pure");
const { userEvent } = await import("@testing-library/user-event");
const { useState } = await import("react");
const { json, mockFetch } = await import("../../testing/fetch.ts");
const { devices } = await import("../../testing/fixtures.ts");
const { renderWithProviders } = await import("../../testing/render.tsx");
const { FilterChips, FilterMenus, SearchErrors } = await import("./FilterBar.tsx");

/** Menus and chips are controlled by the page's `q` search param; the harness plays the router's part. */
function Harness(props: { initial: string }) {
  const [q, setQ] = useState(props.initial);
  return (
    <>
      <FilterChips q={q} onChange={setQ} />
      <SearchErrors q={q} />
      <FilterMenus q={q} onChange={setQ} />
      <output>{q}</output>
    </>
  );
}

function renderFilterBar(initial: string, list = devices) {
  mockFetch({ "GET /api/v1/devices": () => json(list) });
  renderWithProviders(<Harness initial={initial} />);
  return userEvent.setup();
}

const query = () => screen.getByRole("status").textContent;
const chips = () =>
  within(screen.getByRole("toolbar", { name: "Active filters" }))
    .queryAllByRole("button")
    .map((b) => b.textContent);
const menuButton = (label: string) =>
  screen.getByRole("button", { name: new RegExp(`^${label}:`) });

async function open(user: ReturnType<typeof userEvent.setup>, label: string) {
  await user.click(menuButton(label));
  return within(await screen.findByRole("menu"));
}

/** The menu's items once the server's devices are in. */
async function checkedItems(user: ReturnType<typeof userEvent.setup>, label: string) {
  const menu = await open(user, label);
  await menu.findByRole("menuitemcheckbox", { name: "Other synced devices" });
  const items = menu.getAllByRole("menuitemcheckbox").map((i) => ({
    text: i.textContent,
    checked: i.getAttribute("aria-checked") === "true",
  }));
  await user.keyboard("{Escape}");
  return items;
}

async function toggle(user: ReturnType<typeof userEvent.setup>, label: string, item: string) {
  const menu = await open(user, label);
  await user.click(await menu.findByRole("menuitemcheckbox", { name: item }));
  await user.keyboard("{Escape}");
}

describe("FilterChips", () => {
  test("shows one removable chip per search term", () => {
    renderFilterBar('react site:github.com -device:"Home PC"');
    expect(chips()).toEqual(["react", "site:github.com", '-device:"Home PC"']);
    expect(
      screen.getByRole("button", { name: "site:github.com Remove filter site:github.com" }),
    ).toBeDefined();
  });

  test("removing a chip removes exactly that term from the query", async () => {
    const user = renderFilterBar("react  site:github.com   title:bun");
    await user.click(screen.getByRole("button", { name: /Remove filter site:github.com$/ }));
    expect(query()).toBe("react title:bun");
    await user.click(screen.getByRole("button", { name: /Remove filter react$/ }));
    await user.click(screen.getByRole("button", { name: /Remove filter title:bun$/ }));
    expect(query()).toBe("");
    expect(screen.queryByRole("toolbar", { name: "Active filters" })).toBeNull();
  });
});

describe("FilterMenus", () => {
  test("checking devices adds one device: term each, quoting names with spaces", async () => {
    const user = renderFilterBar("react");
    expect(menuButton("Devices").textContent).toBe("Devices: All");
    await toggle(user, "Devices", "Work laptop");
    expect(query()).toBe('react device:"Work laptop"');
    await toggle(user, "Devices", "Home PC");
    expect(query()).toBe('react device:"Work laptop" device:"Home PC"');
    expect(chips()).toContain('device:"Home PC"');
    expect(menuButton("Devices").textContent).toBe("Devices: Work laptop, Home PC");
  });

  test("device terms already in the query are checked and can be unchecked", async () => {
    const user = renderFilterBar('device:"work LAPTOP" -device:"Home PC" site:a.com');
    await waitFor(() => expect(menuButton("Devices").textContent).toBe("Devices: Work laptop"));
    expect(await checkedItems(user, "Devices")).toEqual([
      { text: "Work laptop", checked: true },
      { text: "Home PC", checked: false },
      { text: "Other synced devices", checked: false },
    ]);
    await toggle(user, "Devices", "Work laptop");
    expect(query()).toBe('-device:"Home PC" site:a.com');
  });

  test("a device the server doesn't know stays listed so it can be unchecked", async () => {
    const user = renderFilterBar('device:"Old phone" device:"Home PC" device:"Work laptop"');
    expect(menuButton("Devices").textContent).toBe("Devices: 3 selected");
    expect((await checkedItems(user, "Devices")).filter((i) => i.checked)).toEqual([
      { text: "Work laptop", checked: true },
      { text: "Home PC", checked: true },
      { text: "Old phone", checked: true },
    ]);
    await toggle(user, "Devices", "Old phone");
    expect(query()).toBe('device:"Work laptop" device:"Home PC"');
  });

  test("without devices the menu says so", async () => {
    const user = renderFilterBar("", { ...devices, devices: [] });
    const menu = await open(user, "Devices");
    expect(
      menu.getByRole("menuitem", { name: "No devices yet" }).getAttribute("aria-disabled"),
    ).toBe("true");
  });

  test("checking browsers adds browser: terms with the browser key", async () => {
    const user = renderFilterBar("");
    await toggle(user, "Browser", "Edge");
    await toggle(user, "Browser", "Brave");
    expect(query()).toBe("browser:edge browser:brave");
    expect(menuButton("Browser").textContent).toBe("Browser: Edge, Brave");
  });
});

describe("SearchErrors", () => {
  test("search errors are explained with the offending text", () => {
    renderFilterBar('browser:firefox after:2026-02-30 device:"Work');
    expect(
      screen.getByText("Unknown browser, use chrome, edge or brave: browser:firefox"),
    ).toBeDefined();
    expect(screen.getByText("Invalid date, use YYYY-MM-DD: after:2026-02-30")).toBeDefined();
    expect(screen.getByText('Missing closing quote: device:"Work')).toBeDefined();
  });
});
