import {
  Body1,
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Field,
  MessageBar,
  MessageBarBody,
  ProgressBar,
  SpinButton,
} from "@fluentui/react-components";
import { useEffect, useState } from "react";
import type { Settings } from "../../store/settings.ts";
import { errorText, useAction, usePage } from "../page.tsx";
import { FormActions, FormRow } from "./FormRow.tsx";
import {
  clearJob,
  loadJob,
  newJob,
  runImport,
  SKIP_REASONS,
  skippedTotal,
  type ImportJob,
  type SkipReason,
} from "./importer.ts";
import { Section, useSectionStyles } from "./Section.tsx";

function skipReasonText(t: ReturnType<typeof usePage>["t"], reason: SkipReason): string {
  switch (reason) {
    case "duplicate":
    case "synced":
    case "too_old":
    case "rejected":
      return t(`import.reason.${reason}`);
    default:
      return t(`reason.${reason}`);
  }
}

export function Import(props: { settings: Settings }) {
  const { t, format } = usePage();
  const styles = useSectionStyles();
  const [days, setDays] = useState(90);
  const [includeSynced, setIncludeSynced] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [job, setJob] = useState<ImportJob | null>(null);
  const [controller, setController] = useState<AbortController | null>(null);
  const action = useAction();
  const connected = props.settings.apiKey !== null;

  useEffect(() => {
    void loadJob().then(setJob);
  }, []);

  const run = (start: () => Promise<ImportJob>) =>
    action.run(async () => {
      const abort = new AbortController();
      setController(abort);
      try {
        setJob(await runImport(await start(), setJob, abort.signal));
      } finally {
        setController(null);
      }
    });

  const begin = () => {
    setConfirming(false);
    void run(() => newJob(days, includeSynced, Date.now()));
  };

  const done = job !== null && job.next >= job.to;
  const progress = job ? (job.next - job.from) / Math.max(1, job.to - job.from) : 0;

  return (
    <Section title={t("section.import")} description={t("import.explain")}>
      <div className={styles.stack}>
        {!connected && (
          <MessageBar intent="info">
            <MessageBarBody>{t("import.needsConnection")}</MessageBarBody>
          </MessageBar>
        )}
        <FormRow>
          <Field label={t("import.days")}>
            <SpinButton
              className={styles.narrow}
              value={days}
              min={1}
              max={365}
              onChange={(_, d) => {
                const v = d.value ?? Number(d.displayValue);
                if (Number.isFinite(v)) setDays(Math.min(365, Math.max(1, Math.round(v))));
              }}
            />
          </Field>
          <FormActions>
            <Checkbox
              label={t("import.includeSynced")}
              checked={includeSynced}
              onChange={(_, d) => setIncludeSynced(d.checked === true)}
            />
          </FormActions>
        </FormRow>
        {job && (
          <Field
            label={t("import.progress", {
              from: format.date(job.from),
              to: format.date(job.to),
              added: format.number(job.added),
              skipped: format.number(skippedTotal(job)),
            })}
            validationState={done ? "success" : "none"}
            validationMessage={done ? t("import.done") : undefined}
          >
            <ProgressBar value={progress} />
          </Field>
        )}
        {job && skippedTotal(job) > 0 && (
          <div>
            <Body1>{t("import.skippedTitle")}</Body1>
            <ul className={styles.list}>
              {SKIP_REASONS.flatMap((reason) => {
                const count = job.skipped[reason] ?? 0;
                return count > 0
                  ? [
                      <li key={reason}>
                        {t("import.skippedReason", {
                          n: format.number(count),
                          reason: skipReasonText(t, reason),
                        })}
                      </li>,
                    ]
                  : [];
              })}
            </ul>
          </div>
        )}
        {action.error !== null && (
          <MessageBar intent="error">
            <MessageBarBody>{errorText(t, action.error)}</MessageBarBody>
          </MessageBar>
        )}
        <div className={styles.row}>
          {controller ? (
            <Button onClick={() => controller.abort()}>{t("import.pause")}</Button>
          ) : (
            <>
              <Button
                appearance="primary"
                disabled={!connected || action.busy}
                onClick={() => setConfirming(true)}
              >
                {t("import.start")}
              </Button>
              {job && !done && (
                <Button
                  disabled={!connected || action.busy}
                  onClick={() => void run(async () => job)}
                >
                  {t("import.resume")}
                </Button>
              )}
              {job && (
                <Button
                  disabled={action.busy}
                  onClick={() =>
                    void action.run(async () => {
                      await clearJob();
                      setJob(null);
                    })
                  }
                >
                  {t("import.clear")}
                </Button>
              )}
            </>
          )}
        </div>
      </div>
      <Dialog open={confirming} onOpenChange={(_, d) => setConfirming(d.open)}>
        <DialogSurface>
          <DialogBody>
            <DialogTitle>{t("import.confirmTitle")}</DialogTitle>
            <DialogContent>
              {t("import.confirmText", { count: days })}
              {includeSynced ? ` ${t("import.confirmSynced")}` : ""}
            </DialogContent>
            <DialogActions>
              <Button appearance="primary" onClick={begin}>
                {t("import.start")}
              </Button>
              <Button onClick={() => setConfirming(false)}>{t("action.cancel")}</Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </Section>
  );
}
