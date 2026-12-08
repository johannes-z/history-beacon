import { describe, expect, mock, test } from "bun:test";
import { History20Regular } from "@fluentui/react-icons/svg/history";
import { Settings20Regular } from "@fluentui/react-icons/svg/settings";
import { installDom } from "../../testing/dom.ts";

installDom();
const { screen } = await import("@testing-library/react/pure");
const { userEvent } = await import("@testing-library/user-event");
const { renderRoute } = await import("../../testing/render.tsx");
const { NavRail } = await import("./NavRail.tsx");

const ITEMS = [
  { path: "/history", label: "History", icon: History20Regular },
  { path: "/settings", label: "Settings", icon: Settings20Regular, separated: true },
];

describe("NavRail", () => {
  test("links every page by name, marks the current one and keeps the global search", async () => {
    await renderRoute(
      () => (
        <NavRail
          label="Main navigation"
          toggleLabel="Toggle navigation"
          items={ITEMS}
          selected="/settings"
          onExpand={() => {}}
        />
      ),
      { path: "/settings", url: "/settings?q=github&range=7d" },
    );
    const nav = screen.getByRole("navigation", { name: "Main navigation" });
    expect(nav).toBeDefined();
    const history = screen.getByRole("link", { name: "History" });
    expect(history.getAttribute("href")).toBe("/history?q=github&range=7d");
    expect(history.getAttribute("aria-current")).toBeNull();
    expect(screen.getByRole("link", { name: "Settings" }).getAttribute("aria-current")).toBe(
      "page",
    );
  });

  test("the toggle expands the navigation", async () => {
    const onExpand = mock(() => {});
    await renderRoute(
      () => (
        <NavRail
          label="Main navigation"
          toggleLabel="Toggle navigation"
          items={ITEMS}
          selected="/history"
          onExpand={onExpand}
        />
      ),
      { path: "/history", url: "/history" },
    );
    await userEvent.setup().click(screen.getByRole("button", { name: "Toggle navigation" }));
    expect(onExpand).toHaveBeenCalledTimes(1);
  });
});
