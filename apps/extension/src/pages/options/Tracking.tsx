import {
  Button,
  Caption1,
  Field,
  Input,
  MessageBar,
  MessageBarBody,
  SpinButton,
} from "@fluentui/react-components";
import { useState } from "react";
import { ask } from "../../messages.ts";
import { updateSettings, type Settings } from "../../store/settings.ts";
import { errorText, useAction, usePage } from "../page.tsx";
import { FormRow } from "./FormRow.tsx";
import { Section, useSectionStyles } from "./Section.tsx";

type Draft = Pick<Settings, "idleSeconds" | "syncIntervalSec"> & {
  deviceName: string;
  profileName: string;
};

function clamp(value: number | null | undefined, min: number, max: number, fallback: number) {
  return value === null || value === undefined || !Number.isFinite(value)
    ? fallback
    : Math.min(max, Math.max(min, Math.round(value)));
}

/** Rendered with a key of the stored values, so a change elsewhere resets the draft. */
export function Tracking(props: {
  settings: Settings;
  deviceName: string | null;
  profileName: string | null;
}) {
  const { t } = usePage();
  const styles = useSectionStyles();
  const [draft, setDraft] = useState<Draft>({
    idleSeconds: props.settings.idleSeconds,
    syncIntervalSec: props.settings.syncIntervalSec,
    deviceName: props.deviceName ?? "",
    profileName: props.profileName ?? "",
  });
  const [saved, setSaved] = useState(false);
  const action = useAction();
  const set = (patch: Partial<Draft>) => {
    setSaved(false);
    setDraft({ ...draft, ...patch });
  };

  const save = () =>
    action.run(async () => {
      const deviceName = draft.deviceName.trim();
      const profileName = draft.profileName.trim();
      await updateSettings({
        idleSeconds: draft.idleSeconds,
        syncIntervalSec: draft.syncIntervalSec,
        deviceNameOverride: deviceName && deviceName !== props.deviceName ? deviceName : null,
        profileNameOverride: profileName && profileName !== props.profileName ? profileName : null,
      });
      await ask({ type: "settingsChanged" });
      setSaved(true);
    });

  return (
    <Section title={t("section.tracking")}>
      <div className={styles.stack}>
        <FormRow>
          <Field label={t("tracking.idle")} hint={t("tracking.idleHint")}>
            <SpinButton
              className={styles.narrow}
              value={draft.idleSeconds}
              min={15}
              max={3600}
              step={15}
              onChange={(_, d) =>
                set({
                  idleSeconds: clamp(
                    d.value ?? Number(d.displayValue),
                    15,
                    3600,
                    draft.idleSeconds,
                  ),
                })
              }
            />
          </Field>
          <Field label={t("tracking.syncInterval")} hint={t("tracking.syncIntervalHint")}>
            <SpinButton
              className={styles.narrow}
              value={draft.syncIntervalSec}
              min={30}
              max={3600}
              step={30}
              onChange={(_, d) =>
                set({
                  syncIntervalSec: clamp(
                    d.value ?? Number(d.displayValue),
                    30,
                    3600,
                    draft.syncIntervalSec,
                  ),
                })
              }
            />
          </Field>
        </FormRow>
        <FormRow>
          <Field label={t("tracking.deviceName")} hint={t("tracking.namesHint")}>
            <Input
              value={draft.deviceName}
              maxLength={120}
              onChange={(_, d) => set({ deviceName: d.value })}
            />
          </Field>
          <Field label={t("tracking.profileName")}>
            <Input
              value={draft.profileName}
              maxLength={120}
              onChange={(_, d) => set({ profileName: d.value })}
            />
          </Field>
        </FormRow>
        {action.error !== null && (
          <MessageBar intent="error">
            <MessageBarBody>{errorText(t, action.error)}</MessageBarBody>
          </MessageBar>
        )}
        <div className={styles.row}>
          <Button appearance="primary" disabled={action.busy} onClick={() => void save()}>
            {t("action.save")}
          </Button>
          {saved && <Caption1>{t("state.saved")}</Caption1>}
        </div>
      </div>
    </Section>
  );
}
