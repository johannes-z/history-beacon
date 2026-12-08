import {
  Body1,
  Button,
  Caption1,
  Card,
  makeStyles,
  mergeClasses,
  Skeleton,
  SkeletonItem,
  Text,
  tokens,
  typographyStyles,
} from "@fluentui/react-components";
import { ChevronDown16Regular } from "@fluentui/react-icons/svg/chevron-down";
import { ChevronRight16Regular } from "@fluentui/react-icons/svg/chevron-right";
import { isoDay } from "@hb/shared/format";
import { Type } from "@sinclair/typebox";
import { useQuery } from "@tanstack/react-query";
import { useSearch } from "@tanstack/react-router";
import { Fragment, useState } from "react";
import { api, unwrap } from "../../app/api.ts";
import { useDisplay, useT } from "../../app/display.tsx";
import { globalOnly, resolveRange } from "../../app/search.ts";
import { useNarrow } from "../../app/shell/useNarrow.ts";
import { PageHeader } from "../../components/PageHeader.tsx";
import { widthAt } from "../../components/Skeletons.tsx";
import { ActivityBar } from "./ActivityBar.tsx";
import { sessionsMessages } from "./messages.ts";
import { SessionVisits } from "./SessionVisits.tsx";
import { RouterLink } from "../../components/RouterLink.ts";

/** Route search params of this page, merged with the global ones (q, range, from, to). */
export const sessionsSearch = Type.Object({});

const SESSION_LIMIT = 200;

const oneLine = {
  minWidth: 0,
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
} as const;

const useStyles = makeStyles({
  page: { display: "grid", gap: tokens.spacingVerticalM, alignContent: "start", minWidth: 0 },
  list: {
    margin: 0,
    padding: 0,
    listStyleType: "none",
    display: "grid",
    gap: tokens.spacingVerticalS,
  },
  // Chevron | when | activity and domains | figures, as the deck's session cards.
  row: {
    display: "grid",
    gridTemplateColumns: "auto minmax(150px, 200px) minmax(0, 1fr) minmax(220px, 300px)",
    alignItems: "center",
    columnGap: tokens.spacingHorizontalL,
    rowGap: tokens.spacingVerticalS,
  },
  // Phones stack activity and figures under the time, past the chevron.
  narrowRow: { gridTemplateColumns: "auto minmax(0, 1fr)" },
  stacked: { gridColumn: "2" },
  when: { display: "grid", minWidth: 0 },
  activity: { display: "grid", gap: tokens.spacingVerticalXS, minWidth: 0 },
  domains: { ...oneLine, display: "block", color: tokens.colorNeutralForeground2 },
  caption: { ...oneLine, display: "block", color: tokens.colorNeutralForeground3 },
  figures: {
    display: "grid",
    gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
    gap: tokens.spacingHorizontalS,
    margin: 0,
  },
  figure: { display: "grid", margin: 0, minWidth: 0 },
  label: { ...typographyStyles.caption1, color: tokens.colorNeutralForeground3 },
  value: { ...typographyStyles.body1Strong, margin: 0, fontVariantNumeric: "tabular-nums" },
  skeleton: { display: "grid", gap: tokens.spacingVerticalS },
});

function useDeviceNames() {
  return useQuery({
    queryKey: ["sessions", "devices"],
    queryFn: () => unwrap(api.devices.get()),
    select: (d) => {
      const deviceName = new Map(d.devices.map((dv) => [dv.id, dv.name]));
      return new Map(d.profiles.map((p) => [p.id, deviceName.get(p.deviceId)]));
    },
  });
}

/** A session card's shape while the list loads. */
function SessionSkeleton(props: { index: number }) {
  const t = useT(sessionsMessages);
  const styles = useStyles();
  return (
    <Card aria-hidden={props.index > 0}>
      <Skeleton
        className={styles.skeleton}
        aria-label={props.index === 0 ? t("state.loading") : undefined}
      >
        <SkeletonItem size={16} style={{ width: widthAt(props.index) }} />
        <SkeletonItem size={12} style={{ width: widthAt(props.index + 3) }} />
      </Skeleton>
    </Card>
  );
}

export function SessionsPage() {
  const t = useT(sessionsMessages);
  const { format, prefs } = useDisplay();
  const styles = useStyles();
  const narrow = useNarrow();
  const search = useSearch({ from: "/sessions" });
  // Rounded to the minute so the query key stays stable between renders.
  const now = Math.floor(Date.now() / 60_000) * 60_000;
  const range = resolveRange(search, "30d", format.timeZone, now);
  const query = { q: search.q || undefined, from: range.from, to: range.to, tz: format.timeZone };
  const sessions = useQuery({
    queryKey: ["sessions", "list", query],
    queryFn: () => unwrap(api.stats.sessions.get({ query: { ...query, limit: SESSION_LIMIT } })),
  });
  const deviceNames = useDeviceNames();
  const [expanded, setExpanded] = useState<ReadonlySet<number>>(new Set());
  const toggle = (start: number) => {
    const next = new Set(expanded);
    if (!next.delete(start)) next.add(start);
    setExpanded(next);
  };

  const items = sessions.data?.items ?? [];
  const devicesOf = (profileIds: readonly number[]) => {
    const names = deviceNames.data;
    if (!names) return "";
    return [...new Set(profileIds.map((id) => names.get(id) ?? t("sessions.unknownDevice")))].join(
      ", ",
    );
  };
  const endText = (start: number, end: number) =>
    isoDay(start, format.timeZone) === isoDay(end, format.timeZone)
      ? format.time(end)
      : format.dateTime(end);
  const stacked = narrow ? styles.stacked : undefined;

  return (
    <section className={styles.page} aria-labelledby="sessions-title">
      <PageHeader
        id="sessions-title"
        title={t("sessions.title")}
        description={t("sessions.caption", { count: prefs.sessionGapMinutes })}
      />
      {sessions.isError ? null : sessions.isSuccess && items.length === 0 ? (
        <Card>
          <Body1>{t("sessions.empty")}</Body1>
        </Card>
      ) : (
        <ul
          className={styles.list}
          aria-label={t("sessions.listLabel")}
          aria-busy={sessions.isPending}
        >
          {sessions.isPending &&
            [0, 1, 2, 3, 4].map((i) => (
              <li key={i}>
                <SessionSkeleton index={i} />
              </li>
            ))}
          {items.map((s) => {
            const open = expanded.has(s.start);
            const startText = format.dateTime(s.start);
            const detailId = `session-${s.start}`;
            const devices = devicesOf(s.profileIds);
            return (
              <li key={s.start}>
                <Card>
                  <div className={mergeClasses(styles.row, narrow && styles.narrowRow)}>
                    <Button
                      size="small"
                      appearance="subtle"
                      icon={open ? <ChevronDown16Regular /> : <ChevronRight16Regular />}
                      aria-expanded={open}
                      aria-controls={open ? detailId : undefined}
                      aria-label={t(open ? "sessions.collapse" : "sessions.expand", {
                        start: startText,
                      })}
                      onClick={() => toggle(s.start)}
                    />
                    <div className={styles.when}>
                      <Text weight="semibold">{format.date(s.start)}</Text>
                      <Caption1 className={styles.caption} title={devices}>
                        {format.time(s.start)} – {endText(s.start, s.end)}
                        {devices && ` · ${devices}`}
                      </Caption1>
                    </div>
                    <div className={mergeClasses(styles.activity, stacked)}>
                      <ActivityBar
                        start={s.start}
                        end={s.end}
                        foregroundMs={s.foregroundMs}
                        activeMs={s.activeMs}
                      />
                      <Caption1 className={styles.domains} title={s.topDomains.join(", ")}>
                        {s.topDomains.map((domain, i) => (
                          <Fragment key={domain}>
                            {i > 0 && " · "}
                            <RouterLink
                              to="/domains/$domain"
                              params={{ domain }}
                              search={(prev) => globalOnly(prev)}
                            >
                              {domain}
                            </RouterLink>
                          </Fragment>
                        ))}
                      </Caption1>
                    </div>
                    <dl className={mergeClasses(styles.figures, stacked)}>
                      {[
                        [t("sessions.col.duration"), format.duration(s.end - s.start)],
                        [t("sessions.col.active"), format.duration(s.activeMs)],
                        [t("sessions.col.visits"), format.number(s.visits)],
                      ].map(([label, value]) => (
                        <div key={label} className={styles.figure}>
                          <dt className={styles.label}>{label}</dt>
                          <dd className={styles.value}>{value}</dd>
                        </div>
                      ))}
                    </dl>
                  </div>
                  {open && (
                    <div id={detailId}>
                      <SessionVisits start={s.start} end={s.end} search={search} narrow={narrow} />
                    </div>
                  )}
                </Card>
              </li>
            );
          })}
        </ul>
      )}
      {items.length === SESSION_LIMIT && (
        <Caption1>{t("sessions.truncated", { count: SESSION_LIMIT })}</Caption1>
      )}
    </section>
  );
}
