import {
  Caption1,
  makeStyles,
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
  ToggleButton,
  tokens,
} from "@fluentui/react-components";
import { ResponsiveContainer, VerticalBarChart } from "@fluentui/react-charts";
import { isoDay, type Formatter } from "@hb/shared/format";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { api, unwrap } from "../../app/api.ts";
import { useDisplay, useT } from "../../app/display.tsx";
import { SkeletonChart } from "../../components/Skeletons.tsx";
import { useTableStyles } from "../../components/table.ts";
import { TableScroll, useVirtualTable, type TableColumn } from "../../components/VirtualTable.tsx";
import { useNarrow } from "../../app/shell/useNarrow.ts";
import { BAR_LAYOUT, CHART_MARGINS, narrowTicks, SERIES_1 } from "../../components/chart.ts";
import { ChartCard } from "./ChartCard.tsx";
import { dashboardMessages } from "./messages.ts";
import type { Metric, Unit } from "./metric.ts";
import { useStats, useStatsFilter } from "./useStatsFilter.ts";

type Bucket = { key: string; start: number; end: number; visits: number; activeMs: number };

function axisLabels(unit: Unit, buckets: readonly Bucket[], format: Formatter): string[] {
  const { locale, timeZone } = format;
  const short =
    unit === "hour"
      ? new Intl.DateTimeFormat(locale, { timeZone, weekday: "short" })
      : unit === "year"
        ? new Intl.DateTimeFormat(locale, { timeZone, year: "numeric" })
        : unit === "month"
          ? new Intl.DateTimeFormat(locale, { timeZone, month: "short", year: "2-digit" })
          : new Intl.DateTimeFormat(locale, { timeZone, month: "short", day: "numeric" });
  const labels = buckets.map((b) =>
    unit === "hour" ? `${short.format(b.start)} ${format.time(b.start)}` : short.format(b.start),
  );
  // The chart's band axis needs unique labels; a range over a year repeats short day labels.
  if (new Set(labels).size === labels.length) return labels;
  return buckets.map((b) => (unit === "hour" ? format.dateTime(b.start) : format.date(b.start)));
}

function periodLabel(unit: Unit, b: Bucket, format: Formatter): string {
  if (unit === "hour") return format.dateTime(b.start);
  if (unit === "day") return format.date(b.start);
  if (unit === "week") return `${format.date(b.start)} – ${format.date(b.end - 1)}`;
  const opts: Intl.DateTimeFormatOptions =
    unit === "month" ? { month: "long", year: "numeric" } : { year: "numeric" };
  return new Intl.DateTimeFormat(format.locale, { timeZone: format.timeZone, ...opts }).format(
    b.start,
  );
}

const useStyles = makeStyles({
  hint: { color: tokens.colorNeutralForeground3 },
  table: { maxHeight: "320px" },
});

const TABLE_COLUMNS: readonly TableColumn[] = [{ min: 140, grow: 1 }, { min: 124 }];

function SeriesTable(props: {
  label: string;
  buckets: readonly Bucket[];
  valueLabel: string;
  period: (b: Bucket) => string;
  value: (b: Bucket) => string;
}) {
  const t = useT(dashboardMessages);
  const styles = useStyles();
  const tables = useTableStyles();
  const virtual = useVirtualTable({
    count: props.buckets.length,
    estimateSize: () => 35,
    // Not `key`: the API client revives the ISO string as a Date, and the virtualizer needs a primitive.
    getItemKey: (i) => props.buckets[i]?.start ?? i,
    columns: TABLE_COLUMNS,
  });
  return (
    <TableScroll ref={virtual.scrollRef} className={styles.table}>
      <Table noNativeElements size="small" aria-label={props.label} {...virtual.tableProps}>
        <TableHeader {...virtual.headerProps}>
          <TableRow {...virtual.headerRowProps}>
            <TableHeaderCell>{t("series.period")}</TableHeaderCell>
            <TableHeaderCell className={tables.numeric}>{props.valueLabel}</TableHeaderCell>
          </TableRow>
        </TableHeader>
        <TableBody {...virtual.bodyProps}>
          {virtual.rows.map((row) => {
            const b = props.buckets[row.index];
            if (!b) return null;
            return (
              <TableRow key={row.key} {...virtual.rowProps(row)}>
                <TableCell>{props.period(b)}</TableCell>
                <TableCell className={tables.numeric}>{props.value(b)}</TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </TableScroll>
  );
}

export function SeriesChart(props: { metric: Metric; unit: Unit }) {
  const t = useT(dashboardMessages);
  const { format } = useDisplay();
  const styles = useStyles();
  const narrow = useNarrow();
  const navigate = useNavigate();
  const [asTable, setAsTable] = useState(false);
  const { query, search } = useStatsFilter();
  const params = { ...query, unit: props.unit, weekStartsOn: format.weekStartsOn ?? undefined };
  const series = useStats("series", params, (p) => unwrap(api.stats.series.get({ query: p })));
  const title = t(`series.${props.metric}`, { unit: t(`unitPer.${props.unit}`) });
  const height = narrow ? 220 : 260;

  const valueOf = (b: Bucket) => (props.metric === "active" ? b.activeMs : b.visits);
  const display = (v: number) =>
    props.metric === "active" ? format.duration(v) : format.number(v);
  const drill = (b: Bucket) =>
    void navigate({
      to: "/history",
      search: {
        q: search.q,
        range: "custom",
        from: isoDay(b.start, format.timeZone),
        to: isoDay(b.end - 1, format.timeZone),
      },
    });

  return (
    <ChartCard
      title={title}
      query={series}
      action={
        <ToggleButton size="small" checked={asTable} onClick={() => setAsTable(!asTable)}>
          {asTable ? t("series.showChart") : t("series.showTable")}
        </ToggleButton>
      }
      wide
      skeleton={<SkeletonChart height={height} />}
      isEmpty={(d) => d.items.every((b) => b.visits === 0 && b.activeMs === 0)}
    >
      {(data) => {
        const items = data.items;
        if (asTable) {
          return (
            <SeriesTable
              label={title}
              buckets={items}
              valueLabel={t(`metric.${props.metric}`)}
              period={(b) => periodLabel(data.unit, b, format)}
              value={(b) => display(valueOf(b))}
            />
          );
        }
        const labels = axisLabels(data.unit, items, format);
        return (
          <>
            <Caption1 className={styles.hint}>{t("series.hint")}</Caption1>
            <ResponsiveContainer height={height}>
              <VerticalBarChart
                chartTitle={title}
                data={items.map((b, i) => ({
                  x: labels[i] ?? b.key,
                  y: valueOf(b),
                  xAxisCalloutData: periodLabel(data.unit, b, format),
                  yAxisCalloutData: display(valueOf(b)),
                  legend: t(`metric.${props.metric}`),
                  onClick: () => drill(b),
                }))}
                useSingleColor
                colors={[SERIES_1]}
                hideLegend
                hideLabels
                roundCorners
                {...BAR_LAYOUT}
                margins={CHART_MARGINS}
                yAxisTickFormat={(v: number) => display(v)}
                tickValues={narrowTicks(labels, narrow ? 4 : 6)}
              />
            </ResponsiveContainer>
          </>
        );
      }}
    </ChartCard>
  );
}
