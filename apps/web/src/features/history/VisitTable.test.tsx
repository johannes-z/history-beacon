import { afterEach, describe, expect, mock, test } from "bun:test";
import type { RowSelectionState } from "@tanstack/react-table";
import { useState } from "react";
import { fakeHeights, installDom } from "../../testing/dom.ts";
import { T0, visit } from "../../testing/fixtures.ts";

installDom();
fakeHeights({ clientHeight: 600, offsetHeight: 52 });
const { cleanup, screen, within } = await import("@testing-library/react/pure");
const { userEvent } = await import("@testing-library/user-event");
const { renderRoute } = await import("../../testing/render.tsx");
const { useDisplay, useT } = await import("../../app/display.tsx");
const { buildItems } = await import("./listItems.ts");
const { historyMessages } = await import("./messages.ts");
const { VisitTable } = await import("./VisitTable.tsx");

// Two visits to github.com form a host group; the third stands alone.
const VISITS = [
  visit({ id: 1, startedAt: T0 }),
  visit({ id: 2, startedAt: T0 - 60_000, title: "oven-sh/bun issues" }),
  visit({ id: 3, startedAt: T0 - 120_000, host: "bun.sh", domain: "bun.sh", title: "Bun" }),
];

function History(props: { placeholderRows?: number; onNearEnd?: () => void }) {
  const t = useT(historyMessages);
  const { format } = useDisplay();
  const [selection, setSelection] = useState<RowSelectionState>({});
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  return (
    <VisitTable
      visits={VISITS}
      items={buildItems(VISITS, "none", format, t, expanded)}
      selection={selection}
      onSelectionChange={setSelection}
      onSelect={(ids, selected) =>
        setSelection((s) => {
          const others = Object.entries(s).filter(([id]) => !ids.includes(Number(id)));
          const chosen = selected ? ids.map((id) => [String(id), true] as const) : [];
          return Object.fromEntries([...others, ...chosen]);
        })
      }
      onToggleGroup={(key) =>
        setExpanded((e) =>
          e.has(key) ? new Set([...e].filter((k) => k !== key)) : new Set([...e, key]),
        )
      }
      order={{ sort: "time", dir: "desc", group: "none" }}
      onSort={() => {}}
      onNearEnd={props.onNearEnd ?? (() => {})}
      placeholderRows={props.placeholderRows ?? 0}
    />
  );
}

const render = (props: Parameters<typeof History>[0] = {}) =>
  renderRoute(() => <History {...props} />, { path: "/history", url: "/history" });

const rowIndexes = () =>
  within(screen.getByRole("table", { name: "Visits" }))
    .getAllByRole("row")
    .map((r) => r.getAttribute("aria-rowindex"));

afterEach(cleanup);

describe("VisitTable", () => {
  test("counts the header and every row for screen readers", async () => {
    await render();
    expect(screen.getByRole("table", { name: "Visits" }).getAttribute("aria-rowcount")).toBe("3");
    expect(rowIndexes()).toEqual(["1", "2", "3"]);
  });

  test("expanding a group adds its visits as rows and updates the count", async () => {
    await render();
    await userEvent.setup().click(screen.getByRole("button", { name: /^Show the 2 visits/ }));
    const table = screen.getByRole("table", { name: "Visits" });
    expect(table.getAttribute("aria-rowcount")).toBe("5");
    expect(rowIndexes()).toEqual(["1", "2", "3", "4", "5"]);
    const collapse = screen.getByRole("button", { name: /^Hide the 2 visits/ });
    expect(collapse.getAttribute("aria-expanded")).toBe("true");
    expect(collapse.getAttribute("aria-controls")).toBe("visit-row-1 visit-row-2");
  });

  test("selecting a group selects its visits, and the header checkbox all of them", async () => {
    await render();
    const user = userEvent.setup();
    await user.click(screen.getByRole("checkbox", { name: "Select the 2 visits to github.com" }));
    await user.click(screen.getByRole("button", { name: /^Show the 2 visits/ }));
    const selected = screen
      .getAllByRole("row")
      .filter((r) => r.getAttribute("aria-selected") === "true");
    expect(selected.length).toBe(3);
    await user.click(screen.getByRole("checkbox", { name: "Select all loaded visits" }));
    expect(screen.getByRole("checkbox", { name: "Select Bun" })).toHaveProperty("checked", true);
  });

  test("while more visits load, the total is unknown and the loading row comes last", async () => {
    await render({ placeholderRows: 3 });
    expect(screen.getByRole("table", { name: "Visits" }).getAttribute("aria-rowcount")).toBe("-1");
    expect(rowIndexes()).toEqual(["1", "2", "3", "4"]);
  });

  test("asks for more visits when the end of the list is rendered", async () => {
    const onNearEnd = mock(() => {});
    await render({ onNearEnd });
    expect(onNearEnd).toHaveBeenCalled();
  });
});
