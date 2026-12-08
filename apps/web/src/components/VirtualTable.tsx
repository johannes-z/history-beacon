import { makeStyles, mergeClasses, tokens } from "@fluentui/react-components";
import { useVirtualizer, type VirtualItem } from "@tanstack/react-virtual";
import { useRef, type Key, type ReactNode, type Ref } from "react";

const useStyles = makeStyles({
  // The table's only scroll container, both ways: header and rows always share one width.
  scroll: { flex: 1, minHeight: 0, overflow: "auto" },
  header: {
    position: "sticky",
    top: 0,
    zIndex: 1,
    backgroundColor: tokens.colorNeutralBackground1,
  },
  row: { position: "absolute", top: 0, left: 0, width: "100%" },
  grid: { display: "grid" },
});

/** A column never narrower than `min` pixels; spare width goes to columns by their `grow` share. */
export type TableColumn = { min: number; grow?: number };

/**
 * Wraps a Fluent `Table`; give it the `scrollRef` of `useVirtualTable`. A table that is not
 * virtual needs no ref; its header sticks with `useStickyHeader`.
 */
export function TableScroll(props: {
  ref?: Ref<HTMLDivElement>;
  className?: string;
  children: ReactNode;
}) {
  const styles = useStyles();
  return (
    <div ref={props.ref} className={mergeClasses(styles.scroll, props.className)}>
      {props.children}
    </div>
  );
}

/** Props for the `TableHeader` of a table inside a `TableScroll`, so it stays in view. */
export function useStickyHeader() {
  return { className: useStyles().header };
}

/**
 * Virtual rows for a Fluent `Table` with one header row inside a `TableScroll`.
 * Spread the returned props onto the `Table`, `TableHeader`, its `TableRow`, the `TableBody`
 * and each virtual `TableRow`; screen readers get the full row count and each row's position.
 * With `columns`, use `noNativeElements`: every row lays its cells out on the same column grid,
 * and the table is as wide as the columns' minimums at least, so its `TableScroll` scrolls sideways.
 */
export function useVirtualTable(options: {
  count: number;
  estimateSize: (index: number) => number;
  getItemKey?: (index: number) => Key;
  /** Further rows may still load, so the total is unknown. */
  more?: boolean;
  columns?: readonly TableColumn[];
}) {
  const styles = useStyles();
  const sticky = useStickyHeader();
  const scrollRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: options.count,
    getScrollElement: () => scrollRef.current,
    estimateSize: options.estimateSize,
    getItemKey: options.getItemKey,
    overscan: 8,
  });
  const columns = options.columns;
  const gridTemplateColumns = columns
    ?.map((c) => (c.grow ? `minmax(${c.min}px, ${c.grow}fr)` : `${c.min}px`))
    .join(" ");
  const gridProps = {
    className: columns ? styles.grid : undefined,
    style: { gridTemplateColumns },
  };
  return {
    scrollRef,
    virtualizer,
    rows: virtualizer.getVirtualItems(),
    tableProps: {
      "aria-rowcount": options.more === true ? -1 : options.count + 1,
      style: { minWidth: columns?.reduce((sum, c) => sum + c.min, 0) },
    },
    headerProps: sticky,
    headerRowProps: { "aria-rowindex": 1, ...gridProps },
    /** For a row outside the virtual ones, such as a loading placeholder, to share the columns. */
    gridProps,
    bodyProps: { style: { height: virtualizer.getTotalSize(), position: "relative" as const } },
    rowProps: (row: VirtualItem) => ({
      ref: virtualizer.measureElement,
      "data-index": row.index,
      "aria-rowindex": row.index + 2,
      className: mergeClasses(styles.row, gridProps.className),
      style: { transform: `translateY(${row.start}px)`, gridTemplateColumns },
    }),
    /** The 1-based `aria-rowindex` of a row after the virtual ones, such as a loading placeholder. */
    rowIndexAfter: (offset: number) => options.count + 2 + offset,
  };
}
