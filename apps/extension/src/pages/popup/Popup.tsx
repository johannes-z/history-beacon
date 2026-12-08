import {
  Badge,
  Button,
  Caption1,
  makeStyles,
  MessageBar,
  MessageBarActions,
  MessageBarBody,
  MessageBarTitle,
  Skeleton,
  SkeletonItem,
  Switch,
  Text,
  tokens,
} from "@fluentui/react-components";
import { ArrowClockwise20Regular } from "@fluentui/react-icons/svg/arrow-clockwise";
import { CheckmarkCircle20Filled } from "@fluentui/react-icons/svg/checkmark-circle";
import { Circle12Filled } from "@fluentui/react-icons/svg/circle";
import { ErrorCircle20Filled } from "@fluentui/react-icons/svg/error-circle";
import { History20Filled } from "@fluentui/react-icons/svg/history";
import { Pause12Regular } from "@fluentui/react-icons/svg/pause";
import { PlugDisconnected20Regular } from "@fluentui/react-icons/svg/plug-disconnected";
import { Settings20Regular } from "@fluentui/react-icons/svg/settings";
import { Warning20Filled } from "@fluentui/react-icons/svg/warning";
import { useEffect, useState } from "react";
import type { WorkerStatus } from "../../messages.ts";
import { errorText, useAction, usePage, useWorkerStatus } from "../page.tsx";
import { Stat } from "../Stat.tsx";

const useStyles = makeStyles({
  root: { width: "360px", display: "grid" },
  header: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalMNudge,
    padding: `${tokens.spacingVerticalS} ${tokens.spacingHorizontalS} ${tokens.spacingVerticalS} ${tokens.spacingHorizontalL}`,
    borderBottom: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
  },
  brand: { color: tokens.colorBrandForeground1, flexShrink: 0 },
  name: { flexGrow: 1 },
  body: {
    display: "grid",
    gap: tokens.spacingVerticalL,
    padding: `${tokens.spacingVerticalM} ${tokens.spacingHorizontalL}`,
  },
  today: { display: "grid", gap: tokens.spacingVerticalS },
  todayHeader: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "baseline",
    justifyContent: "space-between",
    columnGap: tokens.spacingHorizontalS,
  },
  muted: { color: tokens.colorNeutralForeground3 },
  stats: {
    display: "grid",
    gridTemplateColumns: "1fr 1fr",
    gap: tokens.spacingHorizontalS,
  },
  sync: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalMNudge,
    paddingTop: tokens.spacingVerticalM,
    borderTop: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
  },
  syncText: { display: "grid", flexGrow: 1, minWidth: 0 },
  noShrink: { flexShrink: 0 },
  connected: { color: tokens.colorStatusSuccessForeground1, flexShrink: 0 },
  error: { color: tokens.colorStatusWarningForeground1, flexShrink: 0 },
  disconnected: { color: tokens.colorStatusDangerForeground1, flexShrink: 0 },
  unconfigured: { color: tokens.colorNeutralForeground3, flexShrink: 0 },
  footer: {
    display: "grid",
    gap: tokens.spacingVerticalMNudge,
    padding: `${tokens.spacingVerticalM} ${tokens.spacingHorizontalL}`,
    borderTop: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
  },
  // Equal halves like the design; a long host name wraps its button onto its own line instead.
  actions: {
    display: "flex",
    flexWrap: "wrap",
    gap: tokens.spacingHorizontalS,
    "& > *": { flexGrow: 1, flexBasis: "120px" },
  },
  namePlaceholder: { width: "120px" },
  badgePlaceholder: { width: "72px" },
  tilePlaceholder: { height: "56px" },
});

const CONNECTION_ICONS = {
  connected: CheckmarkCircle20Filled,
  error: Warning20Filled,
  disconnected: ErrorCircle20Filled,
  unconfigured: PlugDisconnected20Regular,
} as const;

function useActiveHost(): string | null {
  const [host, setHost] = useState<string | null>(null);
  useEffect(() => {
    void chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
      const url = tab?.url;
      if (url && URL.canParse(url)) {
        const parsed = new URL(url);
        if (parsed.protocol === "https:" || parsed.protocol === "http:") setHost(parsed.hostname);
      }
    });
  }, []);
  return host;
}

function Header(props: { status: WorkerStatus | null }) {
  const { t } = usePage();
  const styles = useStyles();
  const tracking = props.status?.trackingEnabled;
  return (
    <div className={styles.header}>
      <History20Filled aria-hidden className={styles.brand} />
      <Text weight="semibold" className={styles.name}>
        {t("extName")}
      </Text>
      {tracking !== undefined && (
        <Badge
          appearance="tint"
          color={tracking ? "success" : "danger"}
          icon={tracking ? <Circle12Filled /> : <Pause12Regular />}
        >
          {tracking ? t("popup.trackingOn") : t("popup.paused")}
        </Badge>
      )}
      <Button
        appearance="subtle"
        icon={<Settings20Regular />}
        aria-label={t("popup.options")}
        title={t("popup.options")}
        onClick={() => void chrome.runtime.openOptionsPage()}
      />
    </div>
  );
}

export function Popup() {
  const { t, format } = usePage();
  const styles = useStyles();
  const { status, error, send } = useWorkerStatus();
  const host = useActiveHost();
  const action = useAction();

  if (!status) {
    return (
      <div className={styles.root}>
        <Header status={null} />
        <div className={styles.body}>
          {error ? (
            <MessageBar layout="multiline" intent="error">
              <MessageBarBody>{errorText(t, error)}</MessageBarBody>
            </MessageBar>
          ) : (
            <Skeleton aria-label={t("state.loading")} className={styles.today}>
              <div className={styles.todayHeader}>
                <SkeletonItem size={16} className={styles.namePlaceholder} />
                <SkeletonItem size={12} className={styles.badgePlaceholder} />
              </div>
              <div className={styles.stats}>
                <SkeletonItem className={styles.tilePlaceholder} />
                <SkeletonItem className={styles.tilePlaceholder} />
              </div>
              <SkeletonItem size={32} />
            </Skeleton>
          )}
        </div>
      </div>
    );
  }

  const connected = status.connection !== "unconfigured";
  const historyUrl = status.serverUrl
    ? `${new URL(status.serverUrl).origin}/history`
    : chrome.runtime.getURL("history.html");
  const ConnectionIcon = CONNECTION_ICONS[status.connection];
  const openOptions = () => void chrome.runtime.openOptionsPage();

  return (
    <div className={styles.root}>
      <Header status={status} />
      <div className={styles.body}>
        {!connected && (
          <MessageBar layout="multiline" intent="info">
            <MessageBarBody>{t("popup.notConnected")}</MessageBarBody>
            <MessageBarActions>
              <Button onClick={openOptions}>{t("popup.connect")}</Button>
            </MessageBarActions>
          </MessageBar>
        )}
        {status.pauseReason === "queue_full" && (
          <MessageBar layout="multiline" intent="error">
            <MessageBarBody>
              <MessageBarTitle>{t("popup.queueFullTitle")}</MessageBarTitle>
              {t("popup.queueFull")}
            </MessageBarBody>
          </MessageBar>
        )}
        {status.connection === "disconnected" ? (
          <MessageBar layout="multiline" intent="warning">
            <MessageBarBody>
              <MessageBarTitle>{t("connection.disconnected")}</MessageBarTitle>
              {t("connect.revoked")}
            </MessageBarBody>
            <MessageBarActions>
              <Button onClick={openOptions}>{t("connect.rejoin")}</Button>
            </MessageBarActions>
          </MessageBar>
        ) : (
          status.lastError &&
          connected && (
            <MessageBar layout="multiline" intent="warning">
              <MessageBarBody>{t("popup.lastError", { error: status.lastError })}</MessageBarBody>
            </MessageBar>
          )
        )}
        <section className={styles.today} aria-label={t("history.today")}>
          <div className={styles.todayHeader}>
            <Text weight="semibold">{t("history.today")}</Text>
            {status.deviceName && (
              <Caption1 className={styles.muted}>
                {status.profileName
                  ? `${status.deviceName} · ${status.profileName}`
                  : status.deviceName}
              </Caption1>
            )}
          </div>
          <div className={styles.stats}>
            <Stat label={t("popup.todayActive")}>{format.duration(status.today.activeMs)}</Stat>
            <Stat label={t("popup.todayVisits")}>{format.number(status.today.visits)}</Stat>
          </div>
        </section>
        <div className={styles.sync}>
          <ConnectionIcon aria-hidden className={styles[status.connection]} />
          <div className={styles.syncText}>
            <Caption1>{t(`connection.${status.connection}`)}</Caption1>
            <Caption1 className={styles.muted}>
              {status.connection === "connected" &&
                `${t(status.live ? "connection.live" : "connection.interval")} · `}
              {t("popup.queue", { count: status.pending })}
              {status.failed > 0 ? ` · ${t("popup.failed", { count: status.failed })}` : ""}
              {status.lastSuccessAt
                ? ` · ${t("popup.lastSync", { time: format.time(status.lastSuccessAt) })}`
                : ""}
            </Caption1>
          </div>
          {connected && (
            <Button
              className={styles.noShrink}
              icon={<ArrowClockwise20Regular />}
              disabled={action.busy}
              onClick={() => void action.run(() => send({ type: "syncNow" }))}
            >
              {t("action.syncNow")}
            </Button>
          )}
        </div>
        {action.error !== null && (
          <MessageBar layout="multiline" intent="error">
            <MessageBarBody>{errorText(t, action.error)}</MessageBarBody>
          </MessageBar>
        )}
      </div>
      <div className={styles.footer}>
        <Switch
          label={t("popup.tracking")}
          labelPosition="before"
          checked={status.trackingEnabled}
          disabled={action.busy}
          onChange={(_, d) =>
            void action.run(() => send({ type: "setTracking", enabled: d.checked }))
          }
        />
        <div className={styles.actions}>
          {host && (
            <Button
              disabled={action.busy}
              onClick={() => void action.run(() => send({ type: "excludeHost", host }))}
              title={t("popup.excludeHint")}
            >
              {t("popup.exclude", { host })}
            </Button>
          )}
          <Button appearance="primary" onClick={() => void chrome.tabs.create({ url: historyUrl })}>
            {t("popup.openHistory")}
          </Button>
        </div>
      </div>
    </div>
  );
}
