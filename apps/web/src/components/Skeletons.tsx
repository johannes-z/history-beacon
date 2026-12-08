import {
  Card,
  makeStyles,
  Skeleton,
  SkeletonItem,
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
  tokens,
} from "@fluentui/react-components";
import type { CSSProperties } from "react";
import { useT } from "../app/display.tsx";
import { shellMessages } from "../app/messages.ts";
import { CHART_MARGINS } from "./chart.ts";
import { useTableStyles } from "./table.ts";

const useStyles = makeStyles({
  lines: { display: "grid", gap: tokens.spacingVerticalS },
  // Room for the y-axis labels and x-axis ticks the chart draws around its bars.
  chart: {
    display: "flex",
    alignItems: "flex-end",
    justifyContent: "space-around",
    gap: tokens.spacingHorizontalS,
    padding: `${tokens.spacingVerticalL} 0 28px ${CHART_MARGINS.left}px`,
    boxSizing: "border-box",
  },
  bar: { flex: "0 1 24px", minWidth: "4px" },
  card: { display: "grid", gap: tokens.spacingVerticalM },
  heading: { width: "30%" },
  end: { marginInlineStart: "auto" },
});

// Fixed, varied widths so placeholder text looks like text without jumping between renders.
const WIDTHS = ["72%", "48%", "86%", "60%", "40%", "78%", "54%", "66%"];
export const widthAt = (i: number) => WIDTHS[i % WIDTHS.length];

// Pixel widths: percentages inside auto-sized table cells would size the columns unlike the real content.
const TEXT_WIDTHS = [128, 96, 152, 112, 80, 136, 104, 120];
const NUMBER_WIDTHS = [56, 40, 64, 48];

/** What a column holds, so its placeholder takes the same room and alignment. */
export type SkeletonColumn = "text" | "number" | "icon" | "empty";

const textColumns = (count: number): SkeletonColumn[] =>
  Array.from({ length: count }, () => "text");

function placeholderWidth(column: SkeletonColumn, i: number): number {
  if (column === "icon") return 16;
  const widths = column === "number" ? NUMBER_WIDTHS : TEXT_WIDTHS;
  return widths[i % widths.length] ?? 0;
}

/** Placeholder rows for a table whose real header is already shown. */
export function SkeletonRows(props: {
  columns: readonly SkeletonColumn[];
  rows?: number;
  labelled?: boolean;
  /** Layout the table's real rows share, such as `useVirtualTable`'s `gridProps`. */
  rowProps?: { className?: string; style?: CSSProperties };
}) {
  const t = useT(shellMessages);
  const tables = useTableStyles();
  const styles = useStyles();
  const labelled = props.labelled ?? true;
  const labelAt = props.columns.findIndex((column) => column !== "empty");
  return Array.from({ length: props.rows ?? 8 }, (_, r) => (
    <TableRow key={r} {...props.rowProps} aria-hidden={!labelled || r > 0}>
      {props.columns.map((column, c) => (
        <TableCell key={c} className={column === "number" ? tables.numeric : undefined}>
          {column !== "empty" && (
            <Skeleton
              aria-label={labelled && r === 0 && c === labelAt ? t("state.loading") : undefined}
            >
              <SkeletonItem
                size={16}
                className={column === "number" ? styles.end : undefined}
                style={{ width: placeholderWidth(column, r + c) }}
              />
            </Skeleton>
          )}
        </TableCell>
      ))}
    </TableRow>
  ));
}

/** Placeholder table, header included, for content whose header only shows with data. */
export function SkeletonTable(props: { columns: number; rows?: number }) {
  const t = useT(shellMessages);
  return (
    <Table size="small" role="progressbar" aria-label={t("state.loading")}>
      <TableHeader>
        <TableRow>
          {Array.from({ length: props.columns }, (_, c) => (
            <TableHeaderCell key={c} aria-hidden>
              <Skeleton>
                <SkeletonItem size={12} style={{ width: widthAt(c + 3) }} />
              </Skeleton>
            </TableHeaderCell>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        <SkeletonRows
          columns={textColumns(props.columns)}
          rows={props.rows ?? 3}
          labelled={false}
        />
      </TableBody>
    </Table>
  );
}

/** Placeholder card with a heading and a table, as the settings and device cards have. */
export function SkeletonCard(props: { columns: number; rows?: number }) {
  const styles = useStyles();
  return (
    <Card className={styles.card}>
      <Skeleton aria-hidden>
        <SkeletonItem size={20} className={styles.heading} />
      </Skeleton>
      <SkeletonTable columns={props.columns} rows={props.rows} />
    </Card>
  );
}

/** Placeholder paragraph or list of short lines. */
export function SkeletonLines(props: { lines?: number; size?: 12 | 16 | 20 }) {
  const t = useT(shellMessages);
  const styles = useStyles();
  return (
    <Skeleton aria-label={t("state.loading")} className={styles.lines}>
      {Array.from({ length: props.lines ?? 3 }, (_, i) => (
        <SkeletonItem key={i} size={props.size ?? 16} style={{ width: widthAt(i) }} />
      ))}
    </Skeleton>
  );
}

const BAR_HEIGHTS = [45, 70, 30, 85, 55, 95, 40, 65, 75, 35, 60, 90, 50, 80, 25, 70];

/** Placeholder bar chart of the real chart's height, bars standing on the x axis. */
export function SkeletonChart(props: { height: number }) {
  const t = useT(shellMessages);
  const styles = useStyles();
  return (
    <Skeleton
      aria-label={t("state.loading")}
      className={styles.chart}
      style={{ height: props.height }}
    >
      {BAR_HEIGHTS.map((h, i) => (
        <SkeletonItem key={i} className={styles.bar} style={{ height: `${h}%` }} />
      ))}
    </Skeleton>
  );
}
