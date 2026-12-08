import { makeStyles, tokens } from "@fluentui/react-components";
import { literals } from "@hb/shared/telemetry";
import { Type } from "@sinclair/typebox";
import { useNavigate } from "@tanstack/react-router";
import { useT } from "../../app/display.tsx";
import { PageHeader } from "../../components/PageHeader.tsx";
import { Segmented } from "../../components/Segmented.tsx";
import { DeviceFilter } from "./DeviceFilter.tsx";
import { Categories, Devices, NewVsReturning } from "./Breakdowns.tsx";
import { Heatmap } from "./Heatmap.tsx";
import { KpiTiles } from "./KpiTiles.tsx";
import { dashboardMessages } from "./messages.ts";
import { METRICS, unitChoice, UNITS } from "./metric.ts";
import { SeriesChart } from "./SeriesChart.tsx";
import { TopDomains, TopSites } from "./TopLists.tsx";
import { useStatsFilter } from "./useStatsFilter.ts";

/** Route search params of this page, merged with the global ones (q, range, from, to). */
export const dashboardSearch = Type.Object({
  granularity: Type.Optional(literals(UNITS)),
  metric: Type.Optional(literals(METRICS)),
});

const useStyles = makeStyles({
  page: { display: "grid", gap: tokens.spacingVerticalL },
  actions: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: tokens.spacingHorizontalM,
  },
  grid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 440px), 1fr))",
    gap: tokens.spacingHorizontalL,
  },
});

export function DashboardPage() {
  const t = useT(dashboardMessages);
  const styles = useStyles();
  const navigate = useNavigate({ from: "/dashboard" });
  const { search, query } = useStatsFilter();
  const metric = search.metric ?? "visits";
  const span = query.from === undefined ? null : query.to - query.from;
  const { options, unit } = unitChoice(span, search.granularity);

  return (
    <div className={styles.page}>
      <PageHeader
        title={t("title")}
        actions={
          <div className={styles.actions}>
            <Segmented
              aria-label={t("metric.label")}
              value={metric}
              options={METRICS.map((m) => ({ value: m, label: t(`metric.${m}`) }))}
              onChange={(next) =>
                void navigate({
                  search: (prev) => ({ ...prev, metric: next === "visits" ? undefined : next }),
                })
              }
            />
            <Segmented
              aria-label={t("unit.label")}
              value={unit}
              options={options.map((u) => ({ value: u, label: t(`unit.${u}`) }))}
              onChange={(granularity) =>
                void navigate({ search: (prev) => ({ ...prev, granularity }) })
              }
            />
            <DeviceFilter />
          </div>
        }
      />
      <KpiTiles />
      <SeriesChart metric={metric} unit={unit} />
      <div className={styles.grid}>
        <Heatmap metric={metric} />
        <TopDomains metric={metric} />
        <Devices metric={metric} />
        <NewVsReturning />
        <TopSites metric={metric} />
        <Categories metric={metric} />
      </div>
    </div>
  );
}
