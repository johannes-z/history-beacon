import {
  Caption1,
  makeStyles,
  Skeleton,
  SkeletonItem,
  Subtitle2,
  Text,
  tokens,
} from "@fluentui/react-components";
import { DonutChart, ResponsiveContainer } from "@fluentui/react-charts";
import { setKeyValues } from "@hb/shared/search";
import { BROWSERS } from "@hb/shared/telemetry";
import { RouterLink } from "../../components/RouterLink.ts";
import { Segmented } from "../../components/Segmented.tsx";
import { useState } from "react";
import { api, unwrap } from "../../app/api.ts";
import { useDisplay, useT } from "../../app/display.tsx";
import { SERIES_1, SERIES_2, SERIES_3, SERIES_OTHER } from "../../components/chart.ts";
import { BarList, BarListSkeleton } from "./BarList.tsx";
import { ChartCard, Unavailable } from "./ChartCard.tsx";
import { dashboardMessages } from "./messages.ts";
import { useMetricValue, type Metric } from "./metric.ts";
import { useStats, useStatsFilter } from "./useStatsFilter.ts";

/** The server orders by visits; the active-time view re-ranks by its own measure. */
function ranked<T extends { visits: number; activeMs: number | null }>(
  rows: readonly T[],
  metric: Metric,
): T[] {
  return metric === "active"
    ? rows.toSorted((a, b) => (b.activeMs ?? 0) - (a.activeMs ?? 0))
    : [...rows];
}

const SERIES = [SERIES_1, SERIES_2, SERIES_3] as const;

const PIE_SIZE = 160;

const useShareStyles = makeStyles({
  // Pie beside its legend; on a narrow card the legend wraps below.
  layout: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "center",
    gap: tokens.spacingHorizontalXL,
  },
  pie: { flexShrink: 0, width: `${PIE_SIZE}px`, height: `${PIE_SIZE}px` },
  legend: {
    flex: "1 1 240px",
    minWidth: 0,
    listStyleType: "none",
    margin: 0,
    padding: 0,
    display: "grid",
    gridTemplateColumns: "auto minmax(0, 1fr) auto auto",
    columnGap: tokens.spacingHorizontalS,
    rowGap: tokens.spacingVerticalXS,
    alignItems: "center",
  },
  entry: {
    display: "grid",
    gridColumn: "1 / -1",
    gridTemplateColumns: "subgrid",
    alignItems: "center",
  },
  swatch: { width: "10px", height: "10px", borderRadius: tokens.borderRadiusSmall },
  name: { minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  share: { fontWeight: tokens.fontWeightSemibold, fontVariantNumeric: "tabular-nums" },
  value: {
    minWidth: "64px",
    textAlign: "end",
    fontVariantNumeric: "tabular-nums",
    color: tokens.colorNeutralForeground3,
  },
});

export function Devices(props: { metric: Metric }) {
  const t = useT(dashboardMessages);
  const { format } = useDisplay();
  const styles = useShareStyles();
  const valueOf = useMetricValue(props.metric);
  const [by, setBy] = useState<"device" | "browser">("device");
  const { query, historySearch } = useStatsFilter();
  const devices = useStats("devices", { ...query, by }, (p) =>
    unwrap(api.stats.devices.get({ query: p })),
  );
  const browserName = (key: string) => {
    const browser = BROWSERS.find((b) => b === key);
    return browser ? t(`browser.${browser}`) : key;
  };
  const nameOf = (label: string) => (by === "browser" ? browserName(label) : label);
  const action = (
    <Segmented
      aria-label={t("devices.by")}
      value={by}
      options={[
        { value: "device", label: t("devices.byDevice") },
        { value: "browser", label: t("devices.byBrowser") },
      ]}
      onChange={setBy}
    />
  );
  return (
    <ChartCard
      title={t(`devices.${props.metric}.${by}`)}
      query={devices}
      action={action}
      skeleton={<BarListSkeleton rows={3} />}
      isEmpty={(d) => d.items.every((row) => valueOf(row).value === 0)}
    >
      {(data) => {
        const rows = ranked(data.items, props.metric).map((row) => ({ row, ...valueOf(row) }));
        const total = rows.reduce((sum, r) => sum + r.value, 0);
        const named = rows.slice(0, SERIES.length);
        const rest = rows.slice(SERIES.length).reduce((sum, r) => sum + r.value, 0);
        const parts = [
          ...named.map((r, i) => ({
            legend: nameOf(r.row.label),
            data: r.value,
            color: SERIES[i],
          })),
          { legend: t("devices.other"), data: rest, color: SERIES_OTHER },
        ]
          .filter((p) => p.data > 0)
          .map((p) => ({ ...p, yAxisCalloutData: format.percent(p.data / total) }));
        return (
          <div className={styles.layout}>
            {/* No chartTitle: DonutChart reserves 36px for it even with the legend hidden, shrinking the pie inside its box. */}
            <div
              role="group"
              aria-label={t(`devices.${props.metric}.${by}`)}
              className={styles.pie}
            >
              {/* Not fixed width/height props: a slice finds its callout anchor only when the chart re-renders after mount, which measuring the box triggers. */}
              <ResponsiveContainer>
                <DonutChart data={{ chartData: parts }} innerRadius={0} hideLegend hideLabels />
              </ResponsiveContainer>
            </div>
            <ul className={styles.legend}>
              {rows.map((r, i) => {
                const name = nameOf(r.row.label);
                const q = setKeyValues(query.q ?? "", by, [
                  by === "browser" ? r.row.key : r.row.label,
                ]);
                return (
                  <li key={String(r.row.key)} className={styles.entry}>
                    <span
                      aria-hidden
                      className={styles.swatch}
                      style={{ backgroundColor: SERIES[i] ?? SERIES_OTHER }}
                    />
                    <span className={styles.name}>
                      <RouterLink to="/history" search={historySearch(q)}>
                        {name}
                      </RouterLink>
                    </span>
                    <Text className={styles.share}>
                      {format.percent(total > 0 ? r.value / total : 0)}
                    </Text>
                    <Text className={styles.value}>{r.display}</Text>
                  </li>
                );
              })}
            </ul>
          </div>
        );
      }}
    </ChartCard>
  );
}

export function Categories(props: { metric: Metric }) {
  const t = useT(dashboardMessages);
  const valueOf = useMetricValue(props.metric);
  const { query, historySearch } = useStatsFilter();
  const categories = useStats("categories", query, (p) =>
    unwrap(api.stats.categories.get({ query: p })),
  );
  return (
    <ChartCard
      title={t("categories.title")}
      query={categories}
      skeleton={<BarListSkeleton rows={5} />}
      isEmpty={(d) => d.items.length === 0}
    >
      {(data) => (
        <BarList
          items={ranked(data.items, props.metric).map((row) => ({
            key: String(row.categoryId ?? "none"),
            label:
              row.name === null ? (
                t("categories.none")
              ) : (
                <RouterLink
                  to="/history"
                  search={historySearch(setKeyValues(query.q ?? "", "category", [row.name]))}
                >
                  {row.name}
                </RouterLink>
              ),
            ...valueOf(row),
          }))}
        />
      )}
    </ChartCard>
  );
}

const useSplitStyles = makeStyles({
  figures: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))",
    gap: tokens.spacingHorizontalM,
  },
  figure: { display: "grid", gap: tokens.spacingVerticalXXS },
  muted: { color: tokens.colorNeutralForeground3 },
  section: { display: "grid", gap: tokens.spacingVerticalS, marginTop: tokens.spacingVerticalS },
  keyPlaceholder: { width: "80px" },
  figurePlaceholder: { width: "96px" },
});

const REVISIT_BUCKETS = ["1", "2-3", "4-10", "11+"] as const;

/** New vs. returning domains, then how often pages were revisited; two queries, one card. */
export function NewVsReturning() {
  const t = useT(dashboardMessages);
  const { format } = useDisplay();
  const styles = useSplitStyles();
  const { query } = useStatsFilter();
  const split = useStats("new-vs-returning", query, (p) =>
    unwrap(api.stats["new-vs-returning"].get({ query: p })),
  );
  return (
    <ChartCard
      title={t("newReturning.title")}
      query={split}
      skeleton={
        <Skeleton aria-label={t("state.loading")} className={styles.figures}>
          {[0, 1].map((i) => (
            <div key={i} className={styles.figure}>
              <SkeletonItem size={12} className={styles.keyPlaceholder} />
              <SkeletonItem size={28} className={styles.figurePlaceholder} />
            </div>
          ))}
        </Skeleton>
      }
      isEmpty={(d) => d.newDomains + d.returningDomains === 0}
    >
      {(data) => {
        const total = data.newDomains + data.returningDomains;
        const figures = [
          { key: "new", label: t("newReturning.new"), value: data.newDomains },
          { key: "returning", label: t("newReturning.returning"), value: data.returningDomains },
        ];
        return (
          <>
            <div className={styles.figures}>
              {figures.map((f) => (
                <div key={f.key} className={styles.figure}>
                  <Caption1 className={styles.muted}>{f.label}</Caption1>
                  <Text size={500} weight="semibold">
                    {format.number(f.value)}{" "}
                    <Text size={200} weight="regular" className={styles.muted}>
                      {format.percent(f.value / total)}
                    </Text>
                  </Text>
                </div>
              ))}
            </div>
            <Caption1 className={styles.muted}>{t("newReturning.hint")}</Caption1>
            <Revisits />
          </>
        );
      }}
    </ChartCard>
  );
}

function Revisits() {
  const t = useT(dashboardMessages);
  const styles = useSplitStyles();
  const { query } = useStatsFilter();
  const revisits = useStats("revisits", query, (p) => unwrap(api.stats.revisits.get({ query: p })));
  const { data, error } = revisits;
  let body;
  if (error) body = <Unavailable />;
  else if (data === undefined) body = <BarListSkeleton rows={REVISIT_BUCKETS.length} />;
  else
    body = (
      <BarList
        items={REVISIT_BUCKETS.map((bucket) => {
          const urls = data.items.find((i) => i.bucket === bucket)?.urls ?? 0;
          return {
            key: bucket,
            label: t(`revisits.${bucket}`),
            value: urls,
            display: t("revisits.urls", { count: urls }),
          };
        })}
      />
    );
  return (
    <section className={styles.section} aria-label={t("revisits.title")}>
      <Subtitle2 as="h3">{t("revisits.title")}</Subtitle2>
      {body}
      <Caption1 className={styles.muted}>{t("revisits.hint")}</Caption1>
    </section>
  );
}
