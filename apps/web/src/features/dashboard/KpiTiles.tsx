import {
  makeStyles,
  mergeClasses,
  Skeleton,
  SkeletonItem,
  Text,
  tokens,
} from "@fluentui/react-components";
import { api, unwrap } from "../../app/api.ts";
import { useDisplay, useT } from "../../app/display.tsx";
import { StatTile, StatTiles } from "../../components/StatTile.tsx";
import { Unavailable } from "./ChartCard.tsx";
import { dashboardMessages } from "./messages.ts";
import { useStats, useStatsFilter } from "./useStatsFilter.ts";

const DAY = 24 * 3_600_000;

const useStyles = makeStyles({
  section: { display: "grid", gap: tokens.spacingVerticalS },
  refreshing: {
    opacity: 0.6,
    transitionProperty: "opacity",
    transitionDuration: tokens.durationNormal,
  },
  up: { color: tokens.colorStatusSuccessForeground1, fontWeight: tokens.fontWeightSemibold },
  down: { color: tokens.colorStatusDangerForeground1, fontWeight: tokens.fontWeightSemibold },
  same: { fontWeight: tokens.fontWeightSemibold },
  note: { color: tokens.colorNeutralForeground3 },
  deltaPlaceholder: { width: "70%" },
});

type Summary = {
  visits: number;
  uniqueDomains: number;
  sessions: number;
  openTabMs: number | null;
  foregroundMs: number;
  activeMs: number;
};

// The deck's four time measures first, then the counts it doesn't show.
const TILES = [
  { key: "visits", value: (s: Summary) => s.visits, time: false },
  { key: "openTab", value: (s: Summary) => s.openTabMs, time: true },
  { key: "foreground", value: (s: Summary) => s.foregroundMs, time: true },
  { key: "active", value: (s: Summary) => s.activeMs, time: true },
  { key: "domains", value: (s: Summary) => s.uniqueDomains, time: false },
  { key: "sessions", value: (s: Summary) => s.sessions, time: false },
] as const;

function Delta(props: { current: number | null; previous: number | null; days: number }) {
  const t = useT(dashboardMessages);
  const { format } = useDisplay();
  const styles = useStyles();
  const { current, previous } = props;
  // Percent change is undefined against an empty previous period.
  if (current === null || previous === null || previous === 0) return null;
  const ratio = (current - previous) / previous;
  const value = format.percent(Math.abs(ratio));
  const same = value === format.percent(0);
  const [className, sign] = same
    ? [styles.same, "±"]
    : ratio > 0
      ? [styles.up, "+"]
      : [styles.down, "−"];
  return (
    <>
      <span className={className}>{`${sign}${value}`}</span>{" "}
      {t("kpi.vsPrevious", { count: props.days })}
    </>
  );
}

export function KpiTiles() {
  const t = useT(dashboardMessages);
  const { format } = useDisplay();
  const styles = useStyles();
  const { query, bounded } = useStatsFilter();
  const compare = useStats("compare", query, (p) => unwrap(api.stats.compare.get({ query: p })));
  const { data, error, isPlaceholderData } = compare;

  if (error) {
    return (
      <section aria-label={t("kpi.title")}>
        <Unavailable />
      </section>
    );
  }
  const hasPrevious =
    data !== undefined && (data.previous.visits > 0 || data.previous.activeMs > 0);
  const days = data ? Math.round((data.previousRange.to - data.previousRange.from) / DAY) : 0;

  return (
    <section
      aria-label={t("kpi.title")}
      aria-busy={isPlaceholderData}
      className={mergeClasses(styles.section, isPlaceholderData && styles.refreshing)}
    >
      <StatTiles columns={6}>
        {TILES.map((tile) => {
          const value = data && tile.value(data.current);
          let footer = null;
          if (bounded && data === undefined)
            footer = (
              <Skeleton>
                <SkeletonItem size={12} className={styles.deltaPlaceholder} />
              </Skeleton>
            );
          else if (bounded && data && hasPrevious)
            footer = (
              <Delta current={value ?? null} previous={tile.value(data.previous)} days={days} />
            );
          return (
            <StatTile
              key={tile.key}
              large
              label={t(`kpi.${tile.key}`)}
              value={
                data === undefined
                  ? undefined
                  : tile.time
                    ? format.duration(value ?? null)
                    : format.number(value ?? 0)
              }
              footer={footer}
              hint={t(`kpi.hint.${tile.key}`)}
            />
          );
        })}
      </StatTiles>
      {bounded && data && (
        <Text size={200} className={styles.note}>
          {hasPrevious
            ? t("kpi.previous", {
                from: format.date(data.previousRange.from),
                to: format.date(data.previousRange.to - 1),
              })
            : t("kpi.noPrevious")}
        </Text>
      )}
      {data && data.current.unmeasuredVisits > 0 && (
        <Text size={200} className={styles.note}>
          {t("kpi.unmeasured", { count: data.current.unmeasuredVisits })}
        </Text>
      )}
    </section>
  );
}
