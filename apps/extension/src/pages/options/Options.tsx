import {
  Caption1,
  Card,
  makeStyles,
  MessageBar,
  MessageBarBody,
  Skeleton,
  SkeletonItem,
  tokens,
} from "@fluentui/react-components";
import { useEffect, useState } from "react";
import { getServerConfig, type ServerConfig } from "../../store/settings.ts";
import { errorText, usePage, useSettings, useWorkerStatus } from "../page.tsx";
import { PageShell } from "../PageShell.tsx";
import { Connection } from "./Connection.tsx";
import { Import } from "./Import.tsx";
import { LocalRules, Transparency } from "./Privacy.tsx";
import { Diagnostics, Queue } from "./Queue.tsx";
import { Tracking } from "./Tracking.tsx";

const useStyles = makeStyles({
  muted: { color: tokens.colorNeutralForeground3 },
  skeleton: { display: "grid", gap: tokens.spacingVerticalL },
  titlePlaceholder: { width: "40%" },
  fieldPlaceholder: { width: "60%" },
});

function useServerConfig(settingsVersion: unknown): ServerConfig | null {
  const [config, setConfig] = useState<ServerConfig | null>(null);
  useEffect(() => {
    void getServerConfig().then(setConfig);
  }, [settingsVersion]);
  return config;
}

export function Options() {
  const { t } = usePage();
  const styles = useStyles();
  const settings = useSettings();
  const { status, error, send } = useWorkerStatus();
  const server = useServerConfig(status?.lastSuccessAt);
  const id = settings?.installationId;

  return (
    <PageShell
      title={t("options.title")}
      header={
        id && (
          <Caption1 className={styles.muted} title={id}>
            {t("options.installation", {
              id: `${id.slice(0, 4)}…${id.slice(-4)}`,
              version: chrome.runtime.getManifest().version,
            })}
          </Caption1>
        )
      }
    >
      {!settings || !status ? (
        error ? (
          <MessageBar intent="error">
            <MessageBarBody>{errorText(t, error)}</MessageBarBody>
          </MessageBar>
        ) : (
          <Skeleton aria-label={t("state.loading")} className={styles.skeleton}>
            {[0, 1, 2].map((i) => (
              <Card key={i} size="large">
                <SkeletonItem size={20} className={styles.titlePlaceholder} />
                <SkeletonItem size={16} />
                <SkeletonItem size={32} className={styles.fieldPlaceholder} />
              </Card>
            ))}
          </Skeleton>
        )
      ) : (
        <>
          <Connection settings={settings} status={status} />
          <Tracking
            key={`${settings.idleSeconds}:${settings.syncIntervalSec}:${status.deviceName}:${status.profileName}`}
            settings={settings}
            deviceName={status.deviceName}
            profileName={status.profileName}
          />
          <Transparency />
          <LocalRules settings={settings} server={server} />
          <Import settings={settings} />
          <Queue status={status} send={send} />
          <Diagnostics settings={settings} status={status} />
          <Caption1 className={styles.muted}>{t("options.displayNote")}</Caption1>
        </>
      )}
    </PageShell>
  );
}
