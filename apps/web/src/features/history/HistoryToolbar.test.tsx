import { describe, expect, mock, test } from "bun:test";
import type { HistoryColumn } from "@hb/shared/preferences";
import { installDom } from "../../testing/dom.ts";
import type { ListOrder, VisitFilter } from "./queries.ts";

installDom();
const { screen, within } = await import("@testing-library/react/pure");
const { userEvent } = await import("@testing-library/user-event");
const { useState } = await import("react");
const { json, mockFetch } = await import("../../testing/fetch.ts");
const { devices } = await import("../../testing/fixtures.ts");
const { renderWithProviders, TEST_PREFERENCES } = await import("../../testing/render.tsx");
const { HistoryToolbar } = await import("./HistoryToolbar.tsx");

const filter: VisitFilter = {
  q: 'device:"Work laptop"',
  from: 1000,
  to: 2000,
  tz: "Europe/Vienna",
};

type Options = {
  filter?: VisitFilter;
  selectedCount?: number;
  columns?: HistoryColumn[] | null;
  compact?: boolean;
};

function renderToolbar(options: Options = {}) {
  mockFetch({ "GET /api/v1/devices": () => json(devices) });
  const onColumnsChange = mock((columns: HistoryColumn[]) => columns);
  const onDeleteSelected = mock(() => {});
  const onDeleteMatching = mock(() => {});
  const onQueryChange = mock((q: string) => q);
  function Harness() {
    const [order, setOrder] = useState<ListOrder>({ sort: "time", dir: "desc", group: "none" });
    const [tabs, setTabs] = useState(false);
    return (
      <>
        <HistoryToolbar
          filter={options.filter ?? filter}
          onQueryChange={onQueryChange}
          order={order}
          onOrderChange={(patch) => setOrder({ ...order, ...patch })}
          onColumnsChange={options.columns === null ? undefined : onColumnsChange}
          selectedCount={options.selectedCount ?? 0}
          onDeleteSelected={onDeleteSelected}
          onDeleteMatching={onDeleteMatching}
          tabsOpen={tabs}
          onTabsToggle={() => setTabs(!tabs)}
          compact={options.compact ?? false}
          narrow={false}
        />
        <output>{JSON.stringify(order)}</output>
      </>
    );
  }
  const prefs = { ...TEST_PREFERENCES, columns: options.columns ?? TEST_PREFERENCES.columns };
  renderWithProviders(<Harness />, { prefs });
  return {
    user: userEvent.setup(),
    onColumnsChange,
    onDeleteSelected,
    onDeleteMatching,
    onQueryChange,
  };
}

const order = () => JSON.parse(screen.getByRole("status").textContent ?? "");
const menuButton = (label: string) =>
  screen.getByRole("button", { name: new RegExp(`^${label}:`) });

async function choose(user: ReturnType<typeof userEvent.setup>, menu: string, item: string) {
  await user.click(menuButton(menu));
  await user.click(await screen.findByRole("menuitemradio", { name: item }));
}

describe("HistoryToolbar", () => {
  test("the deck's order: filters, grouping and view options, actions, then the open-tabs toggle", () => {
    renderToolbar({ selectedCount: 2 });
    const toolbar = within(screen.getByRole("toolbar", { name: "History actions" }));
    expect(toolbar.getAllByRole("button").map((b) => b.textContent)).toEqual([
      "Devices: Work laptop",
      "Browser: All",
      "Group by: None",
      "Sort by: Time",
      "Columns",
      "Export",
      "Delete selected",
      "Delete all matching",
      "Open tabs",
    ]);
    expect(toolbar.getByText("2 selected")).toBeDefined();
  });

  test("sorting, direction and grouping change the list order", async () => {
    const { user } = renderToolbar();
    await choose(user, "Sort by", "Active time");
    await choose(user, "Sort by", "Ascending");
    await choose(user, "Group by", "Domain");
    expect(order()).toEqual({ sort: "active", dir: "asc", group: "domain" });
    expect(menuButton("Sort by").textContent).toBe("Sort by: Active time");
    expect(menuButton("Sort by").getAttribute("title")).toBe("Ascending");
    expect(menuButton("Group by").textContent).toBe("Group by: Domain");
  });

  test("every sort, direction and grouping is offered, the current ones checked", async () => {
    const { user } = renderToolbar();
    await user.click(menuButton("Sort by"));
    const radios = await screen.findAllByRole("menuitemradio");
    expect(radios.map((o) => o.textContent)).toEqual([
      "Time",
      "Open time",
      "Active time",
      "Foreground time",
      "Title",
      "Domain",
      "Descending",
      "Ascending",
    ]);
    expect(
      radios.filter((r) => r.getAttribute("aria-checked") === "true").map((r) => r.textContent),
    ).toEqual(["Time", "Descending"]);
    await user.keyboard("{Escape}");
    await user.click(menuButton("Group by"));
    expect((await screen.findAllByRole("menuitemradio")).map((o) => o.textContent)).toEqual([
      "No grouping",
      "Date",
      "Domain",
      "Device",
      "Session",
    ]);
  });

  test("device and browser menus edit the search", async () => {
    const { user, onQueryChange } = renderToolbar();
    await user.click(menuButton("Browser"));
    await user.click(await screen.findByRole("menuitemcheckbox", { name: "Edge" }));
    expect(onQueryChange).toHaveBeenLastCalledWith('device:"Work laptop" browser:edge');
  });

  test("deleting selected visits needs a selection", async () => {
    const none = renderToolbar();
    expect(screen.getByRole("button", { name: "Delete selected" }).hasAttribute("disabled")).toBe(
      true,
    );
    expect(screen.queryByText(/^\d+ selected$/)).toBeNull();
    await none.user.click(screen.getByRole("button", { name: "Delete all matching" }));
    expect(none.onDeleteMatching).toHaveBeenCalledTimes(1);
  });

  test("with a selection, its size is shown and delete selected is enabled", async () => {
    const { user, onDeleteSelected } = renderToolbar({ selectedCount: 3 });
    expect(screen.getByText("3 selected")).toBeDefined();
    await user.click(screen.getByRole("button", { name: "Delete selected" }));
    expect(onDeleteSelected).toHaveBeenCalledTimes(1);
  });

  test("the open-tabs toggle shows whether the panel is open", async () => {
    const { user } = renderToolbar();
    const toggle = screen.getByRole("button", { name: "Open tabs" });
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    await user.click(toggle);
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
  });

  test("export links download the current filter as JSON or CSV", async () => {
    const { user } = renderToolbar();
    await user.click(screen.getByRole("button", { name: "Export" }));
    const menu = within(await screen.findByRole("menu"));
    const href = (name: string) =>
      new URL(menu.getByRole("menuitem", { name }).getAttribute("href") ?? "", location.origin);
    const json = href("JSON");
    expect(json.pathname).toBe("/api/v1/visits/export");
    expect(Object.fromEntries(json.searchParams)).toEqual({
      format: "json",
      q: 'device:"Work laptop"',
      from: "1000",
      to: "2000",
      tz: "Europe/Vienna",
    });
    expect(href("CSV").searchParams.get("format")).toBe("csv");
  });

  test("an empty search and open range export everything in the user's zone", async () => {
    const { user } = renderToolbar({
      filter: { q: "", from: undefined, to: undefined, tz: "UTC" },
    });
    await user.click(screen.getByRole("button", { name: "Export" }));
    const item = await screen.findByRole("menuitem", { name: "CSV" });
    expect(item.getAttribute("href")).toBe("/api/v1/visits/export?format=csv&tz=UTC");
  });

  test("the columns menu saves the visible columns in table order", async () => {
    const { user, onColumnsChange } = renderToolbar({ columns: ["time", "title", "device"] });
    await user.click(screen.getByRole("button", { name: "Columns" }));
    const checked = (await screen.findAllByRole("menuitemcheckbox"))
      .filter((i) => i.getAttribute("aria-checked") === "true")
      .map((i) => i.textContent);
    expect(checked).toEqual(["Time", "Title", "Device"]);
    await user.click(screen.getByRole("menuitemcheckbox", { name: "URL" }));
    expect(onColumnsChange).toHaveBeenLastCalledWith(["time", "title", "url", "device"]);
  });

  test("the last visible column can't be hidden", async () => {
    const { user } = renderToolbar({ columns: ["title"] });
    await user.click(screen.getByRole("button", { name: "Columns" }));
    const title = await screen.findByRole("menuitemcheckbox", { name: "Title" });
    expect(title.getAttribute("aria-disabled")).toBe("true");
    expect(
      screen.getByRole("menuitemcheckbox", { name: "Time" }).getAttribute("aria-disabled"),
    ).not.toBe("true");
  });

  test("the card layout has no columns menu", () => {
    renderToolbar({ columns: null });
    expect(screen.queryByRole("button", { name: "Columns" })).toBeNull();
  });

  test("compact toolbars keep the action labels as accessible names and tooltips", () => {
    renderToolbar({ compact: true, selectedCount: 2 });
    const remove = screen.getByRole("button", { name: "Delete selected" });
    expect(remove.textContent).toBe("");
    expect(remove.getAttribute("title")).toBe("Delete selected");
    expect(screen.getByRole("button", { name: "Export" }).getAttribute("title")).toBe("Export");
    expect(screen.getByRole("button", { name: "Open tabs" }).getAttribute("title")).toBe(
      "Open tabs",
    );
    expect(menuButton("Group by").textContent).toBe("Group by: None");
  });
});
