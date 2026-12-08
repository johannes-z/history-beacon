import {
  Body1,
  Caption1,
  Link,
  makeStyles,
  mergeClasses,
  MessageBar,
  MessageBarBody,
  Skeleton,
  SkeletonItem,
  Text,
  tokens,
} from "@fluentui/react-components";
import { useEffect, useState } from "react";
import { errorText, usePage } from "../page.tsx";
import { textMatcher } from "./search.ts";
import { faviconUrl, useListStyles } from "./styles.ts";

type Tab = { url: string; title: string; host: string };
type Device = { name: string; syncedAt: number; tabs: Tab[] };

const useStyles = makeStyles({
  tab: {
    position: "relative",
    display: "grid",
    gridTemplateColumns: "20px minmax(0, 1fr)",
    alignItems: "center",
    columnGap: tokens.spacingHorizontalM,
    padding: `${tokens.spacingVerticalSNudge} ${tokens.spacingHorizontalL}`,
    ":hover": { backgroundColor: tokens.colorNeutralBackground1Hover },
  },
});

function toTab(tab: chrome.tabs.Tab): Tab | null {
  if (!tab.url || !URL.canParse(tab.url)) return null;
  return { url: tab.url, title: tab.title || tab.url, host: new URL(tab.url).hostname };
}

function toDevice(device: chrome.sessions.Device): Device {
  return {
    name: device.deviceName,
    // Sessions report seconds.
    syncedAt: Math.max(0, ...device.sessions.map((s) => s.lastModified * 1000)),
    tabs: device.sessions
      .flatMap((s) => s.window?.tabs ?? (s.tab ? [s.tab] : []))
      .flatMap((tab) => toTab(tab) ?? []),
  };
}

/** The open tabs the browser account syncs from its other devices, as brave://history/syncedTabs shows them. */
export function OtherDevices(props: { text: string }) {
  const { t, format } = usePage();
  const list = useListStyles();
  const styles = useStyles();
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [error, setError] = useState<unknown>(null);

  // Loaded once per visit to this view: chrome.sessions.onChanged doesn't report synced sessions.
  useEffect(() => {
    let current = true;
    chrome.sessions.getDevices().then(
      (d) => current && setDevices(d.map(toDevice)),
      (err: unknown) => current && setError(err),
    );
    return () => {
      current = false;
    };
  }, []);

  if (error !== null)
    return (
      <MessageBar intent="error">
        <MessageBarBody>{errorText(t, error)}</MessageBarBody>
      </MessageBar>
    );
  if (devices === null)
    return (
      <Skeleton aria-label={t("state.loading")} className={list.card}>
        <div className={list.heading}>
          <SkeletonItem size={16} style={{ width: "30%" }} />
        </div>
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} className={styles.tab}>
            <SkeletonItem shape="square" size={16} />
            <SkeletonItem size={16} style={{ width: "60%" }} />
          </div>
        ))}
      </Skeleton>
    );

  const matches = textMatcher(props.text);
  const shown = devices
    .map((d) => ({ ...d, tabs: d.tabs.filter(matches) }))
    .filter((d) => d.tabs.length > 0);
  if (shown.length === 0)
    return (
      <Body1 as="p" className={mergeClasses(list.card, list.empty)}>
        {devices.some((d) => d.tabs.length > 0) ? t("history.empty") : t("history.devicesEmpty")}
      </Body1>
    );

  return shown.map((device, i) => (
    <section key={i} aria-label={device.name} className={list.card}>
      <h2 className={list.heading}>
        <Text weight="semibold">{device.name}</Text>
        <Caption1 className={list.muted}>
          {t("history.deviceSynced", { time: format.dateTime(device.syncedAt) })}
        </Caption1>
      </h2>
      <ul className={list.list}>
        {device.tabs.map((tab, j) => (
          <li key={j} className={mergeClasses(list.row, styles.tab)}>
            <img src={faviconUrl(tab.url)} alt="" width={16} height={16} className={list.favicon} />
            <span className={list.text}>
              <Link
                href={tab.url}
                appearance="subtle"
                className={mergeClasses(list.title, list.stretched)}
                title={tab.url}
              >
                {tab.title}
              </Link>
              <Caption1 className={list.muted}>{tab.host}</Caption1>
            </span>
          </li>
        ))}
      </ul>
    </section>
  ));
}
