import {
  createFocusOutlineStyle,
  makeStyles,
  Skeleton,
  SkeletonItem,
  Text,
  tokens,
  useArrowNavigationGroup,
} from "@fluentui/react-components";
import { setKeyValues, WEEKDAYS, type Weekday } from "@hb/shared/search";
import { Link } from "@tanstack/react-router";
import type { KeyboardEvent } from "react";
import { api, unwrap } from "../../app/api.ts";
import { useDisplay, useT } from "../../app/display.tsx";
import { SERIES_1 } from "../../components/chart.ts";
import { ChartCard } from "./ChartCard.tsx";
import { dashboardMessages } from "./messages.ts";
import type { Metric } from "./metric.ts";
import { useStats, useStatsFilter } from "./useStatsFilter.ts";

const HOURS = Array.from({ length: 24 }, (_, h) => h);
const QUARTERS = [0, 6, 12, 18];
const LEGEND_STEPS = [0.2, 0.4, 0.6, 0.8, 1];
// Sequential ramp: one hue whose opacity grows with the value, so low values recede into either theme's surface.
const MIN_OPACITY = 0.12;
const DAY_COLUMN = 40;
// The smallest square that still reads as a cell; it fits a 390px phone, narrower cards scroll sideways.
const MIN_CELL = 10;
const SPACING = 2;
// border-spacing also runs along both outer edges: 26 gaps for 25 columns.
const MIN_TABLE_WIDTH = DAY_COLUMN + HOURS.length * MIN_CELL + (HOURS.length + 2) * SPACING;

const useStyles = makeStyles({
  scroll: { overflowX: "auto" },
  // Fixed layout: every hour gets the same width, whether its column has a label or not.
  table: {
    borderCollapse: "separate",
    borderSpacing: `${SPACING}px`,
    width: "100%",
    minWidth: `${MIN_TABLE_WIDTH}px`,
    tableLayout: "fixed",
  },
  dayColumn: { width: `${DAY_COLUMN}px` },
  // One bar per weekday row, above where the hour labels go.
  skeleton: { display: "grid", gap: "2px", paddingBottom: "20px" },
  skeletonRow: {
    display: "grid",
    gridTemplateColumns: `${DAY_COLUMN}px minmax(0, 1fr)`,
    alignItems: "center",
  },
  rowHead: {
    textAlign: "start",
    paddingInlineEnd: tokens.spacingHorizontalS,
    fontWeight: tokens.fontWeightRegular,
    color: tokens.colorNeutralForeground2,
    whiteSpace: "nowrap",
  },
  colHead: {
    fontWeight: tokens.fontWeightRegular,
    color: tokens.colorNeutralForeground3,
    fontVariantNumeric: "tabular-nums",
    textAlign: "start",
    whiteSpace: "nowrap",
  },
  cell: { padding: 0 },
  // The column's width sets the height too, so a cell is square at any card width.
  square: {
    display: "block",
    width: "100%",
    aspectRatio: "1",
    position: "relative",
    borderRadius: tokens.borderRadiusSmall,
    backgroundColor: tokens.colorNeutralBackground3,
    ":hover": {
      outlineWidth: tokens.strokeWidthThin,
      outlineStyle: "solid",
      outlineColor: tokens.colorNeutralStroke1Hover,
    },
    ...createFocusOutlineStyle({ style: { outlineRadius: tokens.borderRadiusSmall } }),
  },
  fill: {
    position: "absolute",
    inset: 0,
    borderRadius: tokens.borderRadiusSmall,
    backgroundColor: SERIES_1,
  },
  srOnly: {
    position: "absolute",
    width: "1px",
    height: "1px",
    overflow: "hidden",
    clipPath: "inset(50%)",
    whiteSpace: "nowrap",
  },
  legend: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalXS,
    color: tokens.colorNeutralForeground3,
  },
  swatch: {
    width: "14px",
    height: "10px",
    borderRadius: tokens.borderRadiusSmall,
    backgroundColor: SERIES_1,
  },
});

// Links activate on Enter only; a grid cell also answers Space, like a button.
function activateOnSpace(e: KeyboardEvent<HTMLAnchorElement>) {
  if (e.key !== " ") return;
  e.preventDefault();
  e.currentTarget.click();
}

export function Heatmap(props: { metric: Metric }) {
  const t = useT(dashboardMessages);
  const { format } = useDisplay();
  const styles = useStyles();
  const { query, historySearch } = useStatsFilter();
  const heatmap = useStats("heatmap", query, (p) => unwrap(api.stats.heatmap.get({ query: p })));
  const arrowKeys = useArrowNavigationGroup({ axis: "grid", memorizeCurrent: true });
  const weekStart = format.weekStartsOn ?? 1;
  const weekdays = [...WEEKDAYS.slice(weekStart), ...WEEKDAYS.slice(0, weekStart)].map((key) => ({
    key,
    index: WEEKDAYS.indexOf(key),
  }));
  // 1970-01-04 was a Sunday; only the weekday name is taken from it.
  const weekdayName = new Intl.DateTimeFormat(format.locale, { weekday: "short", timeZone: "UTC" });
  const nameOf = (weekday: number) => weekdayName.format(Date.UTC(1970, 0, 4 + weekday));
  const hourLabel = (h: number) => `${h}:00`;
  // The cell's visits in History: the dashboard's search and range plus the cell's weekday and hour.
  const cellSearch = (weekday: Weekday, hour: number) =>
    historySearch(
      setKeyValues(setKeyValues(query.q ?? "", "weekday", [weekday]), "hour", [String(hour)]),
    );

  return (
    <ChartCard
      title={t(`heatmap.${props.metric}`)}
      query={heatmap}
      skeleton={
        <Skeleton aria-label={t("state.loading")} className={styles.skeleton}>
          {weekdays.map((wd) => (
            <div key={wd.key} className={styles.skeletonRow}>
              <Text size={200} className={styles.rowHead}>
                {nameOf(wd.index)}
              </Text>
              <SkeletonItem size={16} />
            </div>
          ))}
        </Skeleton>
      }
      isEmpty={(d) => (props.metric === "active" ? d.active : d.visits).length === 0}
    >
      {(data) => {
        const values = new Map<string, number>();
        if (props.metric === "active")
          for (const c of data.active) values.set(`${c.weekday}:${c.hour}`, c.activeMs);
        else for (const c of data.visits) values.set(`${c.weekday}:${c.hour}`, c.visits);
        const max = Math.max(0, ...values.values());
        const display = (v: number) =>
          props.metric === "active" ? format.duration(v) : format.number(v);
        return (
          <>
            <div className={styles.scroll}>
              <table role="grid" className={styles.table} {...arrowKeys}>
                <caption className={styles.srOnly}>{t(`heatmap.${props.metric}`)}</caption>
                <colgroup>
                  <col className={styles.dayColumn} />
                </colgroup>
                <tbody>
                  {weekdays.map((wd) => (
                    <tr key={wd.key}>
                      <th scope="row" className={styles.rowHead}>
                        <Text size={200}>{nameOf(wd.index)}</Text>
                      </th>
                      {HOURS.map((h) => {
                        const v = values.get(`${wd.index}:${h}`) ?? 0;
                        const text = t("heatmap.cell", {
                          weekday: nameOf(wd.index),
                          hour: hourLabel(h),
                          value: display(v),
                        });
                        return (
                          <td key={h} className={styles.cell}>
                            <Link
                              to="/history"
                              search={cellSearch(wd.key, h)}
                              className={styles.square}
                              aria-label={text}
                              title={text}
                              onKeyDown={activateOnSpace}
                            >
                              {v > 0 && (
                                <span
                                  className={styles.fill}
                                  style={{ opacity: MIN_OPACITY + (1 - MIN_OPACITY) * (v / max) }}
                                />
                              )}
                            </Link>
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
                {/* Hour labels under the grid, as in the design deck. */}
                <tfoot>
                  <tr>
                    <td />
                    {QUARTERS.map((h) => (
                      <th key={h} scope="colgroup" colSpan={6} className={styles.colHead}>
                        <Text size={200}>{hourLabel(h)}</Text>
                      </th>
                    ))}
                  </tr>
                </tfoot>
              </table>
            </div>
            <div className={styles.legend} aria-hidden>
              <Text size={200}>{t("heatmap.less")}</Text>
              {LEGEND_STEPS.map((s) => (
                <span
                  key={s}
                  className={styles.swatch}
                  style={{ opacity: MIN_OPACITY + (1 - MIN_OPACITY) * s }}
                />
              ))}
              <Text size={200}>{t("heatmap.more")}</Text>
            </div>
          </>
        );
      }}
    </ChartCard>
  );
}
