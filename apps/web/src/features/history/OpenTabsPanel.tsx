import {
  Badge,
  Button,
  Caption1,
  Drawer,
  DrawerBody,
  DrawerHeader,
  DrawerHeaderTitle,
  makeStyles,
  mergeClasses,
  Subtitle2,
  Text,
  tokens,
} from "@fluentui/react-components";
import { ArrowClockwise20Regular } from "@fluentui/react-icons/svg/arrow-clockwise";
import { ArrowSync20Regular } from "@fluentui/react-icons/svg/arrow-sync";
import { Desktop20Regular } from "@fluentui/react-icons/svg/desktop";
import { Dismiss20Regular } from "@fluentui/react-icons/svg/dismiss";
import { BROWSERS } from "@hb/shared/telemetry";
import type { ReactNode } from "react";
import { useDisplay, useT } from "../../app/display.tsx";
import { useRoomForPanel } from "../../app/shell/useNarrow.ts";
import { SiteIcon } from "../../components/SiteIcon.tsx";
import { SkeletonLines } from "../../components/Skeletons.tsx";
import { oneOf, PageLink } from "./cells.tsx";
import { displayTitle } from "./listItems.ts";
import { historyMessages } from "./messages.ts";
import { useOpenTabs } from "./queries.ts";

const truncate = {
  minWidth: 0,
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
} as const;

const useStyles = makeStyles({
  // Flush with the top bar and the window's edges, as in the deck: cancels the shell's content padding.
  inline: {
    alignSelf: "stretch",
    marginTop: `calc(-1 * ${tokens.spacingVerticalXL})`,
    marginBottom: `calc(-1 * ${tokens.spacingVerticalXXXL})`,
    marginRight: `calc(-1 * ${tokens.spacingHorizontalXXL})`,
  },
  // minmax(0, …): long titles truncate inside the panel instead of widening its column.
  body: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gap: tokens.spacingVerticalL,
    alignContent: "start",
  },
  device: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gap: tokens.spacingVerticalXXS,
  },
  heading: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
    color: tokens.colorNeutralForeground2,
    "& > svg": { flexShrink: 0 },
  },
  name: { ...truncate, flexGrow: 1, color: tokens.colorNeutralForeground1 },
  // Window and tab lines are indented under the device name, past its icon.
  window: {
    display: "block",
    paddingInlineStart: "28px",
    paddingTop: tokens.spacingVerticalSNudge,
  },
  tabs: { margin: 0, padding: 0, listStyleType: "none", display: "grid" },
  tab: {
    display: "grid",
    gridTemplateColumns: "20px minmax(0, 1fr) auto",
    alignItems: "center",
    columnGap: tokens.spacingHorizontalS,
    padding: `${tokens.spacingVerticalXS} ${tokens.spacingHorizontalSNudge} ${tokens.spacingVerticalXS} 28px`,
  },
  lines: { display: "grid", minWidth: 0 },
  line: { ...truncate, display: "block" },
  muted: { color: tokens.colorNeutralForeground3 },
  front: { color: tokens.colorBrandForeground1, fontWeight: tokens.fontWeightSemibold },
});

type Tab = { url: string; title: string; faviconUrl: string | null; front?: boolean };
type TabWindow = { label: string; tabs: Tab[] };

function hostOf(url: string): string {
  return URL.canParse(url) ? new URL(url).host : url;
}

const AGO_UNITS = [
  ["day", 86_400_000],
  ["hour", 3_600_000],
  ["minute", 60_000],
] as const;

/** Narrow relative time ("3d ago"), short enough for a status badge beside the device name. */
export function ago(ms: number, now: number, locale: string): string {
  const elapsed = Math.max(0, now - ms);
  const format = new Intl.RelativeTimeFormat(locale, { style: "narrow", numeric: "auto" });
  for (const [unit, size] of AGO_UNITS)
    if (elapsed >= size) return format.format(-Math.floor(elapsed / size), unit);
  return format.format(0, "minute");
}

function Windows(props: { windows: TabWindow[] }) {
  const t = useT(historyMessages);
  const styles = useStyles();
  if (props.windows.length === 0)
    return <Caption1 className={styles.window}>{t("tabs.noTabs")}</Caption1>;
  return props.windows.map((w, i) => (
    <div key={i}>
      <Caption1 className={styles.window}>
        {w.label} · {t("tabs.count", { count: w.tabs.length })}
      </Caption1>
      <ul className={styles.tabs}>
        {w.tabs.map((tab, j) => {
          const host = hostOf(tab.url);
          return (
            <li key={j} className={styles.tab}>
              <SiteIcon host={host} src={tab.faviconUrl} />
              <span className={styles.lines}>
                <PageLink url={tab.url} appearance="subtle" className={styles.line}>
                  {displayTitle(tab)}
                </PageLink>
                <Caption1 className={mergeClasses(styles.line, styles.muted)}>{host}</Caption1>
              </span>
              {tab.front && <Caption1 className={styles.front}>{t("tabs.front")}</Caption1>}
            </li>
          );
        })}
      </ul>
    </div>
  ));
}

function Device(props: { label: string; icon: ReactNode; status: ReactNode; children: ReactNode }) {
  const styles = useStyles();
  return (
    <section className={styles.device} aria-label={props.label}>
      <div className={styles.heading}>
        {props.icon}
        <Text weight="semibold" className={styles.name} title={props.label}>
          {props.label}
        </Text>
        {props.status}
      </div>
      {props.children}
    </section>
  );
}

type Tracked = NonNullable<ReturnType<typeof useOpenTabs>["data"]>["tracked"];

/** The deck lists devices: each browser profile of a device contributes its windows. */
function byDevice(profiles: Tracked) {
  const devices = new Map<number, { name: string; profiles: Tracked }>();
  for (const p of profiles) {
    const device = devices.get(p.deviceId) ?? { name: p.deviceName, profiles: [] };
    device.profiles.push(p);
    devices.set(p.deviceId, device);
  }
  return [...devices].map(([id, d]) => ({
    id,
    name: d.name,
    live: d.profiles.some((p) => p.live),
    lastSeenAt: Math.max(...d.profiles.map((p) => p.lastSeenAt ?? -1)),
    profiles: d.profiles,
  }));
}

/** Every device with its windows and tabs; shared by the History panel and the Open tabs page. */
export function OpenTabsContent(props: { query: ReturnType<typeof useOpenTabs> }) {
  const t = useT(historyMessages);
  const styles = useStyles();
  const { format } = useDisplay();
  const { query } = props;
  const browserLabel = (b: string) => (oneOf(BROWSERS, b) ? t(`browser.${b}`) : b);
  const since = (ms: number) => ago(ms, query.dataUpdatedAt, format.locale);

  if (query.isPending)
    return [0, 1].map((i) => (
      <div key={i} className={styles.device}>
        <SkeletonLines lines={1} size={20} />
        <SkeletonLines lines={4} size={12} />
      </div>
    ));
  if (query.isError) return <Caption1 className={styles.muted}>{t("tabs.unavailable")}</Caption1>;
  const { tracked, synced } = query.data;
  if (tracked.length === 0 && synced.length === 0) return <Text>{t("tabs.noDevices")}</Text>;
  return (
    <>
      {byDevice(tracked).map((d) => (
        <Device
          key={d.id}
          label={d.name}
          icon={<Desktop20Regular />}
          status={
            d.live ? (
              <Badge appearance="tint" color="success">
                {t("tabs.live")}
              </Badge>
            ) : (
              <Badge appearance="tint" color="subtle">
                {d.lastSeenAt < 0
                  ? t("tabs.neverSynced")
                  : t("tabs.lastSync", { time: since(d.lastSeenAt) })}
              </Badge>
            )
          }
        >
          <Windows
            windows={d.profiles.flatMap((p) =>
              p.windows.map((w, i) => ({
                label: [
                  browserLabel(p.browser),
                  p.profileName,
                  t("tabs.window", { n: i + 1 }),
                ].join(" · "),
                tabs: w.tabs,
              })),
            )}
          />
        </Device>
      ))}
      {synced.map((d) => (
        <Device
          key={`synced:${d.id}`}
          label={d.name}
          icon={<ArrowSync20Regular />}
          status={
            <Badge appearance="tint" color="brand">
              {t("tabs.viaSync", { time: since(d.lastModified) })}
            </Badge>
          }
        >
          <Windows
            windows={d.windows.map((w, i) => ({
              label: t("tabs.window", { n: i + 1 }),
              tabs: w.tabs,
            }))}
          />
        </Device>
      ))}
    </>
  );
}

/** Open tabs of every device, independent of the search; inline beside the list where it fits, otherwise an overlay. */
export function OpenTabsPanel(props: { open: boolean; onClose: () => void }) {
  const t = useT(historyMessages);
  const styles = useStyles();
  const inline = useRoomForPanel();
  const query = useOpenTabs(props.open);
  return (
    <Drawer
      type={inline ? "inline" : "overlay"}
      position="end"
      size="small"
      separator
      className={inline ? styles.inline : undefined}
      open={props.open}
      onOpenChange={(_, d) => !d.open && props.onClose()}
    >
      <DrawerHeader>
        <DrawerHeaderTitle
          action={
            <>
              <Button
                appearance="subtle"
                icon={<ArrowClockwise20Regular />}
                aria-label={t("tabs.refresh")}
                disabled={query.isFetching}
                onClick={() => void query.refetch()}
              />
              <Button
                appearance="subtle"
                icon={<Dismiss20Regular />}
                aria-label={t("tabs.close")}
                onClick={props.onClose}
              />
            </>
          }
        >
          <Subtitle2>{t("tabs.title")}</Subtitle2>
        </DrawerHeaderTitle>
        <Caption1>{t("tabs.description")}</Caption1>
      </DrawerHeader>
      <DrawerBody className={styles.body}>
        {props.open && <OpenTabsContent query={query} />}
      </DrawerBody>
    </Drawer>
  );
}
