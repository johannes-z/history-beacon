import { Caption1, makeStyles, mergeClasses, Text, tokens } from "@fluentui/react-components";
import { GAP_CAUSES, INTERVAL_STATES } from "@hb/shared/telemetry";
import { useState, type KeyboardEvent, type ReactNode } from "react";
import { useDisplay, useT } from "../../app/display.tsx";
import { SERIES_1, SERIES_3 } from "../../components/chart.ts";
import type { Lane, TimelineItem } from "./lanes.ts";
import { timelineMessages } from "./messages.ts";

/** Keeps very short entries visible and hoverable. */
const MIN_WIDTH_PCT = 0.25;

export const useRowStyles = makeStyles({
  row: {
    display: "grid",
    gridTemplateColumns: "160px minmax(0, 1fr)",
    columnGap: tokens.spacingHorizontalM,
    alignItems: "center",
    minHeight: "30px",
  },
  rowNarrow: { gridTemplateColumns: "72px minmax(0, 1fr)" },
  rowLabel: { color: tokens.colorNeutralForeground2 },
});

// Fills of the timeline marks, shared with the legend so both always match.
export const useMarkStyles = makeStyles({
  visit: {
    backgroundColor: tokens.colorBrandBackground2,
    border: `${tokens.strokeWidthThin} solid ${tokens.colorBrandStroke2Hover}`,
  },
  active: { backgroundColor: SERIES_1 },
  idle: { backgroundColor: SERIES_1, opacity: 0.4 },
  unfocused: { backgroundColor: tokens.colorNeutralStroke1 },
  locked: { backgroundColor: tokens.colorNeutralForeground3 },
  gap: {
    border: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralForeground4}`,
    backgroundImage: `repeating-linear-gradient(45deg, transparent 0 3px, ${tokens.colorNeutralForeground4} 3px 4px)`,
  },
  start: { backgroundColor: SERIES_3 },
  session: { backgroundColor: tokens.colorNeutralForeground3 },
});

const useStyles = makeStyles({
  heading: {
    margin: 0,
    paddingTop: tokens.spacingVerticalM,
    paddingBottom: tokens.spacingVerticalXS,
  },
  track: {
    position: "relative",
    minWidth: 0,
    backgroundColor: tokens.colorNeutralBackground2,
    borderRadius: tokens.borderRadiusSmall,
  },
  visits: { height: "24px" },
  activity: { height: "16px" },
  mark: {
    position: "absolute",
    top: 0,
    bottom: 0,
    boxSizing: "border-box",
    borderRadius: tokens.borderRadiusSmall,
    containerType: "inline-size",
    outlineStyle: "none",
    ":focus-visible": { outline: `2px solid ${tokens.colorStrokeFocus2}`, outlineOffset: "1px" },
  },
  title: {
    display: "block",
    overflow: "hidden",
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
    padding: `0 ${tokens.spacingHorizontalXS}`,
    color: tokens.colorNeutralForeground1,
    fontSize: tokens.fontSizeBase100,
    lineHeight: "22px",
    // A clipped first letter in a sliver of a block reads as noise.
    "@container (max-width: 32px)": { display: "none" },
  },
  point: {
    top: "50%",
    bottom: "auto",
    width: "8px",
    height: "8px",
    marginInlineStart: "-4px",
    marginTop: "-4px",
    borderRadius: tokens.borderRadiusCircular,
    backgroundColor: SERIES_1,
  },
  link: { cursor: "pointer" },
  start: {
    position: "absolute",
    top: "-4px",
    bottom: "-4px",
    width: "2px",
    pointerEvents: "none",
  },
  session: { position: "absolute", bottom: "-5px", height: "1px", pointerEvents: "none" },
  tooltip: {
    position: "absolute",
    top: "calc(100% + 6px)",
    zIndex: 1,
    display: "grid",
    gap: tokens.spacingVerticalXXS,
    maxWidth: "min(360px, 90vw)",
    padding: `${tokens.spacingVerticalS} ${tokens.spacingHorizontalM}`,
    backgroundColor: tokens.colorNeutralBackground1,
    color: tokens.colorNeutralForeground1,
    border: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke1}`,
    borderRadius: tokens.borderRadiusMedium,
    boxShadow: tokens.shadow16,
    pointerEvents: "none",
    overflowWrap: "anywhere",
  },
  muted: { color: tokens.colorNeutralForeground3 },
});

/** Tooltip and accessible text of an entry; with dates when the range spans several days. */
function useItemText(multiDay: boolean) {
  const t = useT(timelineMessages);
  const { format } = useDisplay();
  const stamp = multiDay ? format.dateTime : format.time;
  const endStamp = (start: number, end: number) =>
    multiDay && format.date(start) !== format.date(end) ? format.dateTime(end) : format.time(end);
  const span = (start: number, end: number | null) =>
    end === null
      ? t("item.unknownEnd", { start: stamp(start) })
      : t("item.span", {
          start: stamp(start),
          end: endStamp(start, end),
          duration: format.duration(end - start),
        });
  const page = (v: { title: string; domain: string }) =>
    `${v.title || t("item.untitled")} — ${v.domain}`;
  const stateName = (value: string) => {
    const state = INTERVAL_STATES.find((s) => s === value);
    return state ? t(`state.${state}`) : value;
  };
  return (item: TimelineItem): string[] => {
    if (item.kind === "gap") {
      const cause = GAP_CAUSES.find((c) => c === item.cause);
      return [
        `${t("legend.gap")}: ${cause ? t(`gap.${cause}`) : item.cause}`,
        span(item.start, item.end),
      ];
    }
    if (item.kind === "interval") {
      const lines = [`${stateName(item.state)}: ${span(item.start, item.end)}`];
      return item.visit ? [...lines, page(item.visit)] : lines;
    }
    if (item.kind === "segment") {
      return [
        `${stateName(item.state)}: ${span(item.start, item.end)}`,
        item.states.map((s) => `${stateName(s.state)} ${format.duration(s.ms)}`).join(" · "),
      ];
    }
    if (item.kind === "visitGroup") {
      const when =
        item.start === item.end
          ? stamp(item.start)
          : `${stamp(item.start)} – ${endStamp(item.start, item.end)}`;
      return [t("item.group", { count: item.count, domain: item.domain }), when];
    }
    const lines = [page(item.visit), span(item.start, item.end)];
    if (item.visit.source === "synced") return [...lines, t("item.synced")];
    if (item.visit.source === "import") return [...lines, t("item.imported")];
    return lines;
  };
}

type Range = { from: number; to: number };

/** What activating an entry does, or undefined when it does nothing. */
export type ActionOf = (item: TimelineItem) => (() => void) | undefined;

function percentOf(range: Range) {
  return (ms: number) =>
    ((Math.min(Math.max(ms, range.from), range.to) - range.from) / (range.to - range.from)) * 100;
}

type TrackProps = Range & {
  multiDay: boolean;
  keys: string;
  actionOf: ActionOf;
};

function Track(
  props: TrackProps & {
    items: readonly TimelineItem[];
    label: string;
    band: "visits" | "activity";
    starts: readonly number[];
    children?: ReactNode;
  },
) {
  const styles = useStyles();
  const marks = useMarkStyles();
  const textOf = useItemText(props.multiDay);
  const [hovered, setHovered] = useState<number | null>(null);
  const [rover, setRover] = useState(0);
  const { items } = props;
  const pct = percentOf(props);

  const open = (index: number) => {
    const item = items[index];
    if (item) props.actionOf(item)?.();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!(e.target instanceof HTMLElement)) return;
    const index = Number(e.target.dataset.index);
    if (Number.isNaN(index)) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      open(index);
      return;
    }
    const next =
      e.key === "ArrowRight"
        ? index + 1
        : e.key === "ArrowLeft"
          ? index - 1
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? items.length - 1
              : null;
    if (next === null || next < 0 || next >= items.length) return;
    e.preventDefault();
    e.currentTarget.querySelector<HTMLElement>(`[data-index="${next}"]`)?.focus();
  };

  const fillOf = (item: TimelineItem) => {
    if (item.kind === "visit") return item.end === null ? styles.point : marks.visit;
    if (item.kind === "visitGroup") return marks.visit;
    if (item.kind === "gap") return marks.gap;
    if (item.state === "active") return marks.active;
    if (item.state === "idle") return marks.idle;
    if (item.state === "locked") return marks.locked;
    return marks.unfocused;
  };

  const active = hovered === null ? undefined : items[hovered];
  const activeCenter = active ? (pct(active.start) + pct(active.end ?? active.start)) / 2 : 0;

  const starts = props.starts.map((start) => (
    <span
      key={start}
      aria-hidden
      className={mergeClasses(styles.start, marks.start)}
      style={{ left: `${pct(start)}%` }}
    />
  ));

  return (
    <div
      className={mergeClasses(styles.track, styles[props.band])}
      role="group"
      aria-label={`${props.label}. ${props.keys}`}
      onKeyDown={onKeyDown}
    >
      {/* Over several days a start marker is as wide as the blocks it would hide, so it goes behind them. */}
      {props.multiDay && starts}
      {items.map((item, index) => {
        const linked = props.actionOf(item) !== undefined;
        const left = pct(item.start);
        const width =
          item.end === null ? undefined : `${Math.max(MIN_WIDTH_PCT, pct(item.end) - left)}%`;
        return (
          <span
            key={item.kind === "visit" ? `v${item.visit.id}` : `${item.kind}-${index}`}
            data-index={index}
            tabIndex={index === rover ? 0 : -1}
            role={linked ? "link" : "img"}
            aria-label={textOf(item).join(". ")}
            className={mergeClasses(styles.mark, fillOf(item), linked && styles.link)}
            style={{ left: `${left}%`, width }}
            onClick={() => open(index)}
            onMouseEnter={() => setHovered(index)}
            onMouseLeave={() => setHovered(null)}
            onFocus={() => {
              setRover(index);
              setHovered(index);
            }}
            onBlur={() => setHovered(null)}
          >
            {item.kind === "visit" && item.end !== null && (
              <span aria-hidden className={styles.title}>
                {item.visit.title || item.visit.domain}
              </span>
            )}
            {item.kind === "visitGroup" && (
              <span aria-hidden className={styles.title}>
                {item.domain}
              </span>
            )}
          </span>
        );
      })}
      {props.children}
      {!props.multiDay && starts}
      {active && (
        <div
          aria-hidden
          className={styles.tooltip}
          style={{ left: `${activeCenter}%`, transform: `translateX(-${activeCenter}%)` }}
        >
          {textOf(active).map((line, i) => (
            <Text key={i} size={200} className={i === 0 ? undefined : styles.muted}>
              {line}
            </Text>
          ))}
        </div>
      )}
    </div>
  );
}

/** One browser profile: its heading, then a row of visits and a row of activity. */
export function TimelineLane(
  props: TrackProps & {
    lane: Lane;
    label: string;
    heading: ReactNode;
    narrow: boolean;
  },
) {
  const t = useT(timelineMessages);
  const styles = useStyles();
  const rows = useRowStyles();
  const marks = useMarkStyles();
  const pct = percentOf(props);
  const { lane } = props;
  const starts = lane.sessions.map((s) => s.start).filter((s) => s >= props.from);
  const rowClass = mergeClasses(rows.row, props.narrow && rows.rowNarrow);
  const track = {
    from: props.from,
    to: props.to,
    multiDay: props.multiDay,
    keys: props.keys,
    actionOf: props.actionOf,
  };
  return (
    <div>
      <Text as="h2" size={300} weight="semibold" block className={styles.heading}>
        {props.heading}
      </Text>
      <div className={rowClass}>
        <Caption1 className={rows.rowLabel}>{t("row.visits")}</Caption1>
        <Track
          {...track}
          band="visits"
          items={lane.visits}
          label={`${props.label}, ${t("row.visits")}`}
          starts={starts}
        />
      </div>
      <div className={rowClass}>
        <Caption1 className={rows.rowLabel}>{t("row.activity")}</Caption1>
        <Track
          {...track}
          band="activity"
          items={lane.activity}
          label={`${props.label}, ${t("row.activity")}`}
          starts={starts}
        >
          {lane.sessions.map((s) => {
            const left = pct(s.start);
            const end = pct(s.end ?? Math.min(Date.now(), props.to));
            return (
              <span
                key={s.start}
                aria-hidden
                className={mergeClasses(styles.session, marks.session)}
                style={{ left: `${left}%`, width: `${end - left}%` }}
              />
            );
          })}
        </Track>
      </div>
    </div>
  );
}
