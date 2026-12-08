import { describe, expect, test, afterEach } from "bun:test";
import { fakeHeights, installDom } from "../testing/dom.ts";

installDom();
fakeHeights({ clientHeight: 400, offsetHeight: 40 });
const { cleanup, render, screen, within } = await import("@testing-library/react/pure");
const { Table, TableBody, TableCell, TableHeader, TableHeaderCell, TableRow } =
  await import("@fluentui/react-components");
const { TableScroll, useStickyHeader, useVirtualTable } = await import("./VirtualTable.tsx");

const NAMES = Array.from({ length: 500 }, (_, i) => `Row ${i + 1}`);

function Names(props: { more?: boolean }) {
  const virtual = useVirtualTable({
    count: NAMES.length,
    estimateSize: () => 40,
    more: props.more,
  });
  return (
    <TableScroll ref={virtual.scrollRef}>
      <Table aria-label="Names" {...virtual.tableProps}>
        <TableHeader {...virtual.headerProps}>
          <TableRow {...virtual.headerRowProps}>
            <TableHeaderCell>Name</TableHeaderCell>
          </TableRow>
        </TableHeader>
        <TableBody {...virtual.bodyProps}>
          {virtual.rows.map((row) => (
            <TableRow key={row.key} {...virtual.rowProps(row)}>
              <TableCell>{NAMES[row.index]}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableScroll>
  );
}

afterEach(cleanup);

describe("useVirtualTable", () => {
  test("renders a window of the rows, each with its position among all of them", () => {
    render(<Names />);
    const table = screen.getByRole("table", { name: "Names" });
    expect(table.getAttribute("aria-rowcount")).toBe("501");
    const rows = within(table).getAllByRole("row");
    expect(rows.length).toBeLessThan(NAMES.length);
    expect(rows[0]?.getAttribute("aria-rowindex")).toBe("1");
    expect(rows[0]?.textContent).toBe("Name");
    expect(rows[1]?.getAttribute("aria-rowindex")).toBe("2");
    expect(rows[1]?.textContent).toBe("Row 1");
    expect(rows.at(-1)?.getAttribute("aria-rowindex")).toBe(String(rows.length));
  });

  test("the row count is unknown while more rows may load", () => {
    render(<Names more />);
    expect(screen.getByRole("table").getAttribute("aria-rowcount")).toBe("-1");
  });

  test("with columns, the header, virtual and placeholder rows share one column grid", () => {
    render(<Grid />);
    const table = screen.getByRole("table", { name: "Grid" });
    expect(table.style.minWidth).toBe("200px");
    const rows = within(table).getAllByRole("row");
    expect(rows.length).toBeGreaterThan(2);
    for (const row of rows) expect(row.style.gridTemplateColumns).toBe("minmax(120px, 2fr) 80px");
  });
});

function Grid() {
  const virtual = useVirtualTable({
    count: NAMES.length,
    estimateSize: () => 40,
    more: true,
    columns: [{ min: 120, grow: 2 }, { min: 80 }],
  });
  return (
    <TableScroll ref={virtual.scrollRef}>
      <Table noNativeElements aria-label="Grid" {...virtual.tableProps}>
        <TableHeader {...virtual.headerProps}>
          <TableRow {...virtual.headerRowProps}>
            <TableHeaderCell>Name</TableHeaderCell>
            <TableHeaderCell>Length</TableHeaderCell>
          </TableRow>
        </TableHeader>
        <TableBody {...virtual.bodyProps}>
          {virtual.rows.map((row) => (
            <TableRow key={row.key} {...virtual.rowProps(row)}>
              <TableCell>{NAMES[row.index]}</TableCell>
              <TableCell>{NAMES[row.index]?.length}</TableCell>
            </TableRow>
          ))}
        </TableBody>
        <TableBody>
          <TableRow {...virtual.gridProps} aria-rowindex={virtual.rowIndexAfter(0)}>
            <TableCell>Loading</TableCell>
            <TableCell />
          </TableRow>
        </TableBody>
      </Table>
    </TableScroll>
  );
}

describe("TableScroll", () => {
  test("a table that is not virtual keeps its header in view", () => {
    function Plain() {
      const sticky = useStickyHeader();
      return (
        <TableScroll>
          <Table aria-label="Plain">
            <TableHeader {...sticky}>
              <TableRow>
                <TableHeaderCell>Name</TableHeaderCell>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow>
                <TableCell>Row 1</TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </TableScroll>
      );
    }
    render(<Plain />);
    const header = screen.getByRole("columnheader", { name: "Name" }).closest("thead");
    expect(header && getComputedStyle(header).position).toBe("sticky");
  });
});
