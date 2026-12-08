import {
  Card,
  CardHeader,
  Link,
  makeStyles,
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
  Text,
  ToggleButton,
  tokens,
} from "@fluentui/react-components";
import {
  ResponsiveContainer,
  VerticalBarChart,
  type VerticalBarChartDataPoint,
} from "@fluentui/react-charts";
import { useId, useState, type ReactNode } from "react";
import { useT } from "../../app/display.tsx";
import { useNarrow } from "../../app/shell/useNarrow.ts";
import { BAR_LAYOUT, CHART_MARGINS, narrowTicks, SERIES_1 } from "../../components/chart.ts";
import { SkeletonChart } from "../../components/Skeletons.tsx";
import { useTableStyles } from "../../components/table.ts";
import { TableScroll, useVirtualTable, type TableColumn } from "../../components/VirtualTable.tsx";
import { domainsMessages } from "./messages.ts";

const useStyles = makeStyles({
  // Fluent charts render their hover callout inline; a clipping card squeezes it into the card and scrolls it.
  card: { minWidth: 0, overflow: "visible" },
  actions: {
    display: "flex",
    flexWrap: "wrap",
    gap: tokens.spacingHorizontalS,
    alignItems: "center",
  },
  table: { maxHeight: "320px" },
  muted: { color: tokens.colorNeutralForeground3 },
});

export type BarDatum = {
  label: string;
  value: number;
  valueText: string;
  calloutText: string;
  /** Opens the bar's visits; the table view offers it as a link. */
  onSelect?: () => void;
};

const TABLE_COLUMNS: readonly TableColumn[] = [{ min: 140, grow: 1 }, { min: 124 }];

function BarTable(props: {
  data: readonly BarDatum[];
  labelledBy: string;
  categoryLabel: string;
  valueLabel: string;
}) {
  const styles = useStyles();
  const tables = useTableStyles();
  const virtual = useVirtualTable({
    count: props.data.length,
    estimateSize: () => 35,
    getItemKey: (i) => props.data[i]?.label ?? i,
    columns: TABLE_COLUMNS,
  });
  return (
    <TableScroll ref={virtual.scrollRef} className={styles.table}>
      <Table
        noNativeElements
        size="small"
        aria-labelledby={props.labelledBy}
        {...virtual.tableProps}
      >
        <TableHeader {...virtual.headerProps}>
          <TableRow {...virtual.headerRowProps}>
            <TableHeaderCell>{props.categoryLabel}</TableHeaderCell>
            <TableHeaderCell className={tables.numeric}>{props.valueLabel}</TableHeaderCell>
          </TableRow>
        </TableHeader>
        <TableBody {...virtual.bodyProps}>
          {virtual.rows.map((row) => {
            const d = props.data[row.index];
            if (!d) return null;
            return (
              <TableRow key={row.key} {...virtual.rowProps(row)}>
                <TableCell>
                  {d.onSelect ? (
                    <Link as="button" onClick={d.onSelect}>
                      {d.label}
                    </Link>
                  ) : (
                    d.label
                  )}
                </TableCell>
                <TableCell className={tables.numeric}>{d.valueText}</TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </TableScroll>
  );
}

/** Single-series bar chart with a table view of the same rows; one hue, so no legend. */
export function BarChartCard(props: {
  title: string;
  categoryLabel: string;
  valueLabel: string;
  /** Undefined while loading. */
  data: readonly BarDatum[] | undefined;
  formatTick: (value: number) => string;
  action?: ReactNode;
}) {
  const t = useT(domainsMessages);
  const styles = useStyles();
  const narrow = useNarrow();
  const titleId = useId();
  const [asTable, setAsTable] = useState(false);
  const data = props.data ?? [];
  const points: VerticalBarChartDataPoint[] = data.map((d) => ({
    x: d.label,
    y: d.value,
    xAxisCalloutData: d.label,
    yAxisCalloutData: d.calloutText,
    onClick: d.onSelect,
  }));
  const empty = data.every((d) => d.value === 0);
  const height = narrow ? 220 : 280;
  const actions = (
    <div className={styles.actions}>
      {props.action}
      <ToggleButton checked={asTable} onClick={() => setAsTable(!asTable)}>
        {asTable ? t("detail.chart.showChart") : t("detail.chart.showTable")}
      </ToggleButton>
    </div>
  );
  return (
    <Card className={styles.card} aria-labelledby={titleId}>
      <CardHeader
        header={
          <Text as="h2" weight="semibold" size={400} id={titleId}>
            {props.title}
          </Text>
        }
        action={narrow ? undefined : actions}
      />
      {/* A phone has no room beside the title; the controls get their own row. */}
      {narrow && actions}
      {props.data === undefined ? (
        <SkeletonChart height={height} />
      ) : empty ? (
        <Text className={styles.muted}>{t("detail.chart.empty")}</Text>
      ) : asTable ? (
        <BarTable
          data={data}
          labelledBy={titleId}
          categoryLabel={props.categoryLabel}
          valueLabel={props.valueLabel}
        />
      ) : (
        <ResponsiveContainer height={height}>
          <VerticalBarChart
            data={points}
            useSingleColor
            colors={[SERIES_1]}
            hideLegend
            hideLabels
            roundCorners
            hideTickOverlap
            {...BAR_LAYOUT}
            margins={CHART_MARGINS}
            yAxisTickFormat={props.formatTick}
            chartTitle={props.title}
            tickValues={narrowTicks(
              data.map((d) => d.label),
              narrow ? 4 : 6,
            )}
          />
        </ResponsiveContainer>
      )}
    </Card>
  );
}
