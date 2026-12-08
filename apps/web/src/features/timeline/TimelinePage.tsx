import {
  Button,
  Caption1,
  Card,
  Input,
  makeStyles,
  MessageBar,
  MessageBarBody,
  mergeClasses,
  Skeleton,
  SkeletonItem,
  Text,
  Toolbar,
  tokens,
  Tooltip,
} from "@fluentui/react-components";
import { ChevronLeft20Regular } from "@fluentui/react-icons/svg/chevron-left";
import { ChevronRight20Regular } from "@fluentui/react-icons/svg/chevron-right";
import { isoDay, zonedParts, type Formatter } from "@hb/shared/format";
import { setKeyValues } from "@hb/shared/search";
import { literals } from "@hb/shared/telemetry";
import { Type } from "@sinclair/typebox";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { api, unwrap } from "../../app/api.ts";
import { useDisplay, useT } from "../../app/display.tsx";
import { PageHeader } from "../../components/PageHeader.tsx";
import { RouterLink } from "../../components/RouterLink.ts";
import { Segmented } from "../../components/Segmented.tsx";
import { useNarrow } from "../../app/shell/useNarrow.ts";
import { buildLanes, type Lane } from "./lanes.ts";
import { timelineMessages } from "./messages.ts";
import {
  dayColumns,
  DAY_PATTERN,
  RESOLUTION,
  shiftAnchor,
  timeTicks,
  zoomWindow,
  ZOOMS,
  type Anchor,
  type TimeWindow,
  type Zoom,
} from "./range.ts";
import { widthAt } from "../../components/Skeletons.tsx";
import { TimelineLane, useMarkStyles, useRowStyles, type ActionOf } from "./TimelineLane.tsx";

/** Route search params of this page, merged with the global ones (q, range, from, to). */
export const timelineSearch = Type.Object({
  /** YYYY-MM-DD in the user's time zone; the hour, week or month shown contains it. */
  day: Type.Optional(Type.String({ pattern: DAY_PATTERN.source })),
  /** Defaults to day. */
  zoom: Type.Optional(literals(ZOOMS)),
  /** Hour of `day` for the hour zoom; defaults to the current hour today and to noon otherwise. */
  hour: Type.Optional(Type.Integer({ minimum: 0, maximum: 23 })),
});

const DEFAULT_HOUR = 12;

const useStyles = makeStyles({
  page: { display: "grid", gap: tokens.spacingVerticalL, alignContent: "start", minWidth: 0 },
  actions: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: tokens.spacingHorizontalM,
  },
  toolbar: { flexWrap: "wrap", gap: tokens.spacingHorizontalS },
  card: { overflow: "visible" },
  axis: {
    position: "relative",
    height: "16px",
    paddingBottom: tokens.spacingVerticalXS,
    borderBottom: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
  },
  tick: {
    position: "absolute",
    color: tokens.colorNeutralForeground3,
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
  },
  legend: {
    display: "flex",
    flexWrap: "wrap",
    columnGap: tokens.spacingHorizontalL,
    rowGap: tokens.spacingVerticalXS,
    color: tokens.colorNeutralForeground2,
    listStyleType: "none",
    margin: 0,
    padding: 0,
  },
  legendItem: { display: "flex", alignItems: "center", gap: tokens.spacingHorizontalSNudge },
  swatch: {
    width: "14px",
    height: "10px",
    boxSizing: "border-box",
    borderRadius: tokens.borderRadiusSmall,
  },
  startSwatch: { width: "2px", height: "12px" },
  sessionSwatch: { height: "1px" },
  muted: { color: tokens.colorNeutralForeground3 },
  headingPlaceholder: {
    width: "200px",
    marginTop: tokens.spacingVerticalM,
    marginBottom: tokens.spacingVerticalXS,
  },
  visitsPlaceholder: { height: "24px" },
  activityPlaceholder: { height: "16px" },
});

function Legend() {
  const t = useT(timelineMessages);
  const styles = useStyles();
  const marks = useMarkStyles();
  const items = [
    { key: "legend.active", mark: marks.active },
    { key: "legend.idle", mark: marks.idle },
    { key: "legend.unfocused", mark: marks.unfocused },
    { key: "legend.locked", mark: marks.locked },
    { key: "legend.noData", mark: marks.gap },
    { key: "legend.start", mark: mergeClasses(marks.start, styles.startSwatch) },
    { key: "legend.session", mark: mergeClasses(marks.session, styles.sessionSwatch) },
  ] as const;
  return (
    <ul className={styles.legend} aria-label={t("legend.label")}>
      {items.map((item) => (
        <li key={item.key} className={styles.legendItem}>
          <span aria-hidden className={mergeClasses(styles.swatch, item.mark)} />
          <Caption1>{t(item.key)}</Caption1>
        </li>
      ))}
    </ul>
  );
}

type Tick = { key: number; at: number; label: string; centered: boolean };

/** Minutes for an hour, hours for a day, weekdays for a week and dates for a month. */
function axisTicks(zoom: Zoom, view: TimeWindow, format: Formatter, narrow: boolean): Tick[] {
  if (zoom === "hour" || zoom === "day") {
    return timeTicks(zoom, view, format.timeZone, narrow).map((at) => ({
      key: at,
      at,
      label: format.time(at),
      centered: false,
    }));
  }
  const { locale, timeZone } = format;
  const weekday = new Intl.DateTimeFormat(locale, {
    timeZone,
    weekday: narrow ? "narrow" : "short",
  });
  const date = new Intl.DateTimeFormat(locale, { timeZone, day: "numeric" });
  const label = (ms: number) =>
    zoom === "month"
      ? date.format(ms)
      : narrow
        ? weekday.format(ms)
        : `${weekday.format(ms)} ${date.format(ms)}`;
  // A phone has room for about five dates side by side.
  const every = zoom === "month" && narrow ? 7 : 1;
  return dayColumns(view, timeZone)
    .filter((_, i) => i % every === 0)
    .map((c) => ({
      key: c.start,
      at: (c.start + c.end) / 2,
      label: label(c.start),
      centered: true,
    }));
}

/** The range on screen in words, as the deck shows the day ("Monday, December 7, 2026"). */
function windowLabel(
  zoom: Zoom,
  view: TimeWindow,
  format: Formatter,
  chosenDateFormat: boolean,
): string {
  const { locale, timeZone } = format;
  const last = view.to - 1;
  if (zoom === "hour")
    return `${format.date(view.from)}, ${format.time(view.from)} – ${format.time(view.to)}`;
  if (chosenDateFormat)
    return zoom === "day"
      ? format.date(view.from)
      : `${format.date(view.from)} – ${format.date(last)}`;
  if (zoom === "day")
    return new Intl.DateTimeFormat(locale, { timeZone, dateStyle: "full" }).format(view.from);
  if (zoom === "week")
    return new Intl.DateTimeFormat(locale, { timeZone, dateStyle: "medium" }).formatRange(
      view.from,
      last,
    );
  return new Intl.DateTimeFormat(locale, { timeZone, month: "long", year: "numeric" }).format(
    view.from,
  );
}

export function TimelinePage() {
  const t = useT(timelineMessages);
  const { format, prefs } = useDisplay();
  const styles = useStyles();
  const rows = useRowStyles();
  const narrow = useNarrow();
  const search = useSearch({ from: "/timeline" });
  const navigate = useNavigate({ from: "/timeline" });
  const tz = format.timeZone;
  const now = Date.now();
  const today = isoDay(now, tz);
  const zoom = search.zoom ?? "day";
  const day = search.day ?? (search.range === "custom" && search.to ? search.to : today);
  const anchor: Anchor = {
    day,
    hour: search.hour ?? (day === today ? zonedParts(now, tz).hour : DEFAULT_HOUR),
  };
  const view = zoomWindow(zoom, anchor, tz, format.weekStartsOn ?? 1);
  const resolution = RESOLUTION[zoom];
  const ticks = axisTicks(zoom, view, format, narrow);
  const rowClass = mergeClasses(rows.row, narrow && rows.rowNarrow);
  const showsNow = view.from <= now && now < view.to;

  const timeline = useQuery({
    queryKey: ["timeline", view.from, view.to, resolution, search.q, tz],
    queryFn: () =>
      unwrap(
        api.stats.timeline.get({
          query: { q: search.q, from: view.from, to: view.to, tz, resolution },
        }),
      ),
    placeholderData: keepPreviousData,
  });
  const devices = useQuery({
    queryKey: ["timeline", "devices"],
    queryFn: () => unwrap(api.devices.get()),
  });

  const goTo = (target: Anchor | null, nextZoom: Zoom = zoom) =>
    void navigate({
      search: (prev) => ({
        ...prev,
        zoom: nextZoom === "day" ? undefined : nextZoom,
        day: target === null || target.day === today ? undefined : target.day,
        hour: target === null || nextZoom !== "hour" ? undefined : target.hour,
      }),
    });
  const daysSearch = (q: string | undefined) => ({
    q: q || undefined,
    range: "custom" as const,
    from: view.firstDay,
    to: view.lastDay,
  });
  const laneLabel = (lane: Lane) =>
    lane.profile && lane.device
      ? t("lane.label", { device: lane.device.name, profile: lane.profile.name })
      : t("lane.unknown", { id: lane.profileId });
  const openDomain = (domain: string) => () =>
    void navigate({
      to: "/domains/$domain",
      params: { domain },
      search: daysSearch(search.q),
    });
  const openDay = (at: number) => () => goTo({ day: isoDay(at, tz), hour: 0 }, "day");
  const actionOf: ActionOf = (item) => {
    if (item.kind === "visit") return openDomain(item.visit.domain);
    if (item.kind === "interval") return item.visit && openDomain(item.visit.domain);
    if (item.kind === "visitGroup" || item.kind === "segment") return openDay(item.start);
    return undefined;
  };

  const axis = (
    <div className={rowClass} aria-hidden>
      <span />
      <div className={styles.axis}>
        {ticks.map((tick) => {
          const at = ((tick.at - view.from) / (view.to - view.from)) * 100;
          return (
            <Caption1
              key={tick.key}
              className={styles.tick}
              style={{ left: `${at}%`, transform: `translateX(-${tick.centered ? 50 : at}%)` }}
            >
              {tick.label}
            </Caption1>
          );
        })}
      </div>
    </div>
  );

  const error = timeline.error ?? devices.error;
  let body: ReactNode;
  if (error) {
    body = (
      <Card>
        <Text className={styles.muted}>{t("state.unavailable")}</Text>
      </Card>
    );
  } else if (!timeline.data || !devices.data) {
    body = (
      <Card>
        <Skeleton aria-label={t("state.loading")}>
          {axis}
          {[0, 1].map((i) => (
            <div key={i}>
              <SkeletonItem size={16} className={styles.headingPlaceholder} />
              <div className={rowClass}>
                <SkeletonItem size={12} style={{ width: widthAt(i) }} />
                <SkeletonItem className={styles.visitsPlaceholder} />
              </div>
              <div className={rowClass}>
                <SkeletonItem size={12} style={{ width: widthAt(i + 2) }} />
                <SkeletonItem className={styles.activityPlaceholder} />
              </div>
            </div>
          ))}
        </Skeleton>
      </Card>
    );
  } else {
    const data = timeline.data;
    const lanes = buildLanes(data, devices.data.devices, devices.data.profiles);
    body =
      lanes.length === 0 ? (
        <Card>
          <Text className={styles.muted}>{t(`state.empty.${zoom}`)}</Text>
        </Card>
      ) : (
        <>
          {data.detail === "visits" && data.truncated && (
            <MessageBar intent="warning">
              <MessageBarBody>{t("state.truncated", { count: data.visits.length })}</MessageBarBody>
            </MessageBar>
          )}
          <Card className={styles.card}>
            <div>
              {axis}
              {lanes.map((lane) => {
                const label = laneLabel(lane);
                const deviceQuery = lane.device
                  ? setKeyValues(search.q ?? "", "device", [lane.device.name])
                  : search.q;
                return (
                  <TimelineLane
                    key={lane.profileId}
                    lane={lane}
                    label={label}
                    heading={
                      <RouterLink to="/history" search={daysSearch(deviceQuery)}>
                        {label}
                      </RouterLink>
                    }
                    narrow={narrow}
                    from={view.from}
                    to={view.to}
                    multiDay={zoom === "week" || zoom === "month"}
                    keys={t(data.detail === "grouped" ? "lane.keysGrouped" : "lane.keys")}
                    actionOf={actionOf}
                  />
                );
              })}
            </div>
          </Card>
        </>
      );
  }

  return (
    <div className={styles.page}>
      <PageHeader
        title={t("title")}
        description={
          <span aria-live="polite">
            {windowLabel(zoom, view, format, prefs.dateStyle !== "region")}
          </span>
        }
        actions={
          <div className={styles.actions}>
            <Toolbar className={styles.toolbar} aria-label={t("nav.day")}>
              <Tooltip content={t(`nav.previous.${zoom}`)} relationship="label">
                <Button
                  appearance="subtle"
                  icon={<ChevronLeft20Regular />}
                  onClick={() => goTo(shiftAnchor(zoom, anchor, -1, today))}
                />
              </Tooltip>
              <Input
                type="date"
                aria-label={t("nav.day")}
                value={day}
                max={today}
                onChange={(_, data) => {
                  if (DAY_PATTERN.test(data.value)) goTo({ ...anchor, day: data.value });
                }}
              />
              <Tooltip content={t(`nav.next.${zoom}`)} relationship="label">
                <Button
                  appearance="subtle"
                  icon={<ChevronRight20Regular />}
                  disabled={view.to > now}
                  onClick={() => goTo(shiftAnchor(zoom, anchor, 1, today))}
                />
              </Tooltip>
              <Button disabled={showsNow} onClick={() => goTo(null)}>
                {t("nav.today")}
              </Button>
              <RouterLink to="/history" search={daysSearch(search.q)}>
                {t(`nav.history.${zoom}`)}
              </RouterLink>
            </Toolbar>
            <Segmented
              aria-label={t("zoom.label")}
              value={zoom}
              options={ZOOMS.map((z) => ({ value: z, label: t(`zoom.${z}`) }))}
              onChange={(next) => goTo(anchor, next)}
            />
          </div>
        }
      />
      <Legend />
      {body}
    </div>
  );
}
