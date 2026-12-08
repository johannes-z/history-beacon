import { makeStyles, tableHeaderCellClassNames, tokens } from "@fluentui/react-components";

/** Fluent tables default to equal fixed-width columns, which wraps dates and numbers mid-value. */
export const useTableStyles = makeStyles({
  // Column labels stay on one line; the cells below may wrap instead.
  table: { tableLayout: "auto", "& th": { whiteSpace: "nowrap" } },
  // `justifyContent` aligns the cells of `noNativeElements` tables, which lay out with flexbox.
  numeric: {
    textAlign: "end",
    justifyContent: "flex-end",
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
    [`& .${tableHeaderCellClassNames.button}`]: { justifyContent: "flex-end" },
  },
  nowrap: { whiteSpace: "nowrap" },
  // Lines stacked in one cell of a `noNativeElements` table, whose cells lay out in a row.
  stack: { minWidth: 0, overflowWrap: "anywhere" },
  // A site's icon beside its name or page.
  site: {
    display: "grid",
    gridTemplateColumns: "auto minmax(0, 1fr)",
    alignItems: "center",
    columnGap: tokens.spacingHorizontalS,
    minWidth: 0,
    overflowWrap: "anywhere",
  },
});
