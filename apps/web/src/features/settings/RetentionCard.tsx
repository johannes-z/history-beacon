import { Dropdown, Field, Option, Text } from "@fluentui/react-components";
import { RETENTION_DAYS, shortensRetention, type RetentionDays } from "@hb/shared/retention";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api, unwrap } from "../../app/api.ts";
import { useDisplay, useT } from "../../app/display.tsx";
import { SkeletonLines } from "../../components/Skeletons.tsx";
import { settingsMessages } from "./messages.ts";
import {
  ConfirmDialog,
  ErrorBar,
  QueryView,
  SettingsCard,
  useAction,
  useSettingsStyles,
} from "./ui.tsx";

type Period = Exclude<RetentionDays, null>;
type Confirmation = { days: Period; cutoff: number; visits: number };

const fetchRetention = () => unwrap(api.admin.retention.get());
const CHOICES: readonly RetentionDays[] = [null, ...RETENTION_DAYS];
const choiceKey = (days: RetentionDays): "forever" | `${Period}` =>
  days === null ? "forever" : `${days}`;

export function RetentionCard() {
  const t = useT(settingsMessages);
  const styles = useSettingsStyles();
  const { format } = useDisplay();
  const retention = useQuery({
    queryKey: ["settings", "admin-retention"],
    queryFn: fetchRetention,
    retry: false,
  });
  const [confirming, setConfirming] = useState<Confirmation | null>(null);
  const preview = useMutation({
    mutationFn: (days: Period) => unwrap(api.admin.retention.preview.post({ days })),
    onSuccess: (p, days) => setConfirming({ days, ...p }),
  });
  const save = useAction(
    (days: RetentionDays) => unwrap(api.admin.retention.put({ days })),
    (r) => (r.deleted ? t("retention.deleted", { count: r.deleted }) : t("saved")),
  );
  const label = (days: RetentionDays) => t(`retention.option.${choiceKey(days)}`);

  const choose = (current: RetentionDays, value: string | undefined) => {
    const days = CHOICES.find((d) => choiceKey(d) === value);
    if (days === undefined || days === current) return;
    preview.reset();
    save.reset();
    // Shortening deletes history, so it is confirmed with what it would delete right now.
    if (days !== null && shortensRetention(current, days)) preview.mutate(days);
    else save.mutate(days);
  };

  return (
    <SettingsCard title={t("retention.title")} description={t("retention.description")}>
      <QueryView query={retention} skeleton={<SkeletonLines lines={2} />}>
        {(data) => (
          <div className={styles.form}>
            <Field
              label={t("retention.label")}
              hint={
                data.lastRun
                  ? t("retention.lastRun", {
                      date: format.dateTime(data.lastRun.at),
                      count: data.lastRun.deleted,
                    })
                  : t("retention.neverRun")
              }
            >
              <Dropdown
                value={label(data.days)}
                selectedOptions={[choiceKey(data.days)]}
                disabled={preview.isPending || save.isPending}
                onOptionSelect={(_, d) => choose(data.days, d.optionValue)}
              >
                {CHOICES.map((days) => (
                  <Option key={choiceKey(days)} value={choiceKey(days)}>
                    {label(days)}
                  </Option>
                ))}
              </Dropdown>
            </Field>
          </div>
        )}
      </QueryView>
      <ErrorBar error={confirming ? null : (preview.error ?? save.error)} />
      <ConfirmDialog
        open={confirming !== null}
        title={t("retention.confirm.title")}
        confirmLabel={t("retention.confirm.action")}
        pending={save.isPending}
        error={save.error}
        onClose={() => setConfirming(null)}
        onConfirm={() => {
          if (confirming) save.mutate(confirming.days, { onSuccess: () => setConfirming(null) });
        }}
      >
        <Text>
          {confirming &&
            t("retention.confirm.body", {
              date: format.date(confirming.cutoff),
              count: confirming.visits,
            })}
        </Text>
      </ConfirmDialog>
    </SettingsCard>
  );
}
