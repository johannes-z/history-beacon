import {
  Button,
  Caption1,
  Field,
  Input,
  makeStyles,
  mergeClasses,
  Radio,
  RadioGroup,
  Skeleton,
  SkeletonItem,
  Text,
  tokens,
} from "@fluentui/react-components";
import { ArrowDownload20Regular } from "@fluentui/react-icons/svg/arrow-download";
import { Laptop20Regular } from "@fluentui/react-icons/svg/laptop";
import { parseLocalDateTime } from "@hb/shared/format";
import { useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { api, unwrap } from "../../app/api.ts";
import { useDisplay, useT } from "../../app/display.tsx";
import { useMe } from "../../app/session.ts";
import { settingsMessages } from "./messages.ts";
import {
  ConfirmDialog,
  ErrorBar,
  FreshLoginButton,
  QueryView,
  SettingsCard,
  useAction,
  useSettingsStyles,
} from "./ui.tsx";
import { SkeletonLines } from "../../components/Skeletons.tsx";

const SCOPES = ["range", "domain", "all"] as const;
type Scope = (typeof SCOPES)[number];
type PurgeRequest = Parameters<typeof api.data.purge.post>[0];

/** Start of the day after `day` (YYYY-MM-DD) in the zone, minus 1 ms: the inclusive end of that day. */
function endOfDay(day: string, timeZone: string): number | undefined {
  const [y, m, d] = day.split("-").map(Number);
  if (y === undefined || m === undefined || d === undefined) return undefined;
  const next = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
  const start = parseLocalDateTime(next, timeZone);
  return start === null ? undefined : start - 1;
}

function ExportCard() {
  const t = useT(settingsMessages);
  const styles = useSettingsStyles();
  const me = useMe();
  return (
    <SettingsCard title={t("data.export.title")} description={t("data.export.description")}>
      <div className={styles.row}>
        {me.data?.freshLogin ? (
          <Button
            appearance="primary"
            icon={<ArrowDownload20Regular />}
            as="a"
            href="/api/v1/data/export"
            download="history-export.ndjson"
          >
            {t("data.export.download")}
          </Button>
        ) : (
          <FreshLoginButton label={t("data.export.signIn")} />
        )}
      </div>
    </SettingsCard>
  );
}

function PurgeCard() {
  const t = useT(settingsMessages);
  const styles = useSettingsStyles();
  const { format } = useDisplay();
  const [scope, setScope] = useState<Scope>("range");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [domain, setDomain] = useState("");
  const [confirming, setConfirming] = useState(false);
  const purge = useAction(
    (body: PurgeRequest) => unwrap(api.data.purge.post(body)),
    (r) => t("data.purge.done", { count: r.deleted }),
  );
  const bounds = {
    from: from ? (parseLocalDateTime(from, format.timeZone) ?? undefined) : undefined,
    to: to ? endOfDay(to, format.timeZone) : undefined,
  };
  const purgeDomain = domain.trim().toLowerCase();
  const request: PurgeRequest =
    scope === "all"
      ? { scope }
      : scope === "domain"
        ? { scope, domain: purgeDomain, ...bounds }
        : { scope, ...bounds };
  const valid =
    scope === "all" ||
    (scope === "domain"
      ? purgeDomain !== ""
      : bounds.from !== undefined || bounds.to !== undefined);
  const rangeText =
    bounds.from !== undefined || bounds.to !== undefined
      ? t("data.purge.range", {
          from: bounds.from === undefined ? t("data.purge.beginning") : format.date(bounds.from),
          to: bounds.to === undefined ? t("data.purge.now") : format.date(bounds.to),
        })
      : t("data.purge.allTime");
  const summary =
    scope === "all"
      ? t("data.purge.summary.all")
      : scope === "domain"
        ? t("data.purge.summary.domain", { domain: purgeDomain, range: rangeText })
        : t("data.purge.summary.range", { range: rangeText });

  return (
    <SettingsCard title={t("data.purge.title")} description={t("data.purge.description")}>
      <form
        className={styles.form}
        onSubmit={(e) => {
          e.preventDefault();
          if (!valid) return;
          purge.reset();
          setConfirming(true);
        }}
      >
        <Field label={t("data.purge.scope")}>
          <RadioGroup
            layout="horizontal"
            value={scope}
            onChange={(_, d) => {
              const next = SCOPES.find((s) => s === d.value);
              if (next) setScope(next);
            }}
          >
            {SCOPES.map((s) => (
              <Radio key={s} value={s} label={t(`data.purge.scope.${s}`)} />
            ))}
          </RadioGroup>
        </Field>
        {scope === "domain" && (
          <Field label={t("data.purge.domain")} required>
            <Input
              value={domain}
              maxLength={253}
              placeholder="example.com"
              onChange={(_, d) => setDomain(d.value)}
            />
          </Field>
        )}
        {scope !== "all" && (
          <div className={styles.row}>
            <Field label={t("data.purge.from")}>
              <Input type="date" value={from} onChange={(_, d) => setFrom(d.value)} />
            </Field>
            <Field label={t("data.purge.to")}>
              <Input type="date" value={to} onChange={(_, d) => setTo(d.value)} />
            </Field>
          </div>
        )}
        <div className={styles.row}>
          <Button type="submit" disabled={!valid}>
            {t("data.purge.submit")}
          </Button>
        </div>
        {!confirming && <ErrorBar error={purge.error} />}
      </form>
      <ConfirmDialog
        open={confirming}
        title={t("data.purge.confirm.title")}
        confirmLabel={t("data.purge.submit")}
        pending={purge.isPending}
        error={purge.error}
        onClose={() => setConfirming(false)}
        onConfirm={() => purge.mutate(request, { onSuccess: () => setConfirming(false) })}
      >
        <Text>{summary}</Text>
        <Text>{t("data.purge.confirm.body")}</Text>
      </ConfirmDialog>
    </SettingsCard>
  );
}

const DIAGNOSTIC_FIELDS = [
  "data.diagnostics.lastSeen",
  "data.diagnostics.lastBatch",
  "data.diagnostics.batches",
  "data.diagnostics.accepted",
  "data.diagnostics.duplicate",
  "data.diagnostics.deferred",
  "data.diagnostics.rejected",
  "data.diagnostics.clockOffset",
] as const;

const useDiagnosticsStyles = makeStyles({
  profiles: { display: "grid", gap: tokens.spacingVerticalM },
  // Ten figures don't fit a table row in a settings card; labelled figures wrap to the width instead.
  fields: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))",
    gap: `${tokens.spacingVerticalS} ${tokens.spacingHorizontalL}`,
    margin: 0,
  },
  field: {
    display: "grid",
    minWidth: 0,
    "& dd": { margin: 0, fontVariantNumeric: "tabular-nums" },
  },
  label: { color: tokens.colorNeutralForeground3 },
  error: { marginTop: tokens.spacingVerticalS },
});

export function DiagnosticsSection() {
  const t = useT(settingsMessages);
  const styles = useSettingsStyles();
  const own = useDiagnosticsStyles();
  const { format } = useDisplay();
  const diagnostics = useQuery({
    queryKey: ["settings", "diagnostics"],
    queryFn: () => unwrap(api.diagnostics.ingest.get()),
  });
  const time = (ms: number | null) => (ms === null ? "—" : format.dateTime(ms));
  const count = (n: number | null) => format.number(n ?? 0);
  const field = (label: string, value: ReactNode, key = label) => (
    <div key={key} className={own.field}>
      <dt>
        <Caption1 className={own.label}>{label}</Caption1>
      </dt>
      <dd>{value}</dd>
    </div>
  );
  return (
    <SettingsCard
      title={t("data.diagnostics.title")}
      description={t("data.diagnostics.description")}
    >
      <QueryView
        query={diagnostics}
        skeleton={
          <div className={styles.block}>
            <div className={styles.blockHeader}>
              <SkeletonLines lines={1} />
            </div>
            <dl className={mergeClasses(own.fields, styles.blockBody)}>
              {DIAGNOSTIC_FIELDS.map((key) =>
                field(
                  t(key),
                  <Skeleton>
                    <SkeletonItem size={16} />
                  </Skeleton>,
                  key,
                ),
              )}
            </dl>
          </div>
        }
      >
        {(data) =>
          data.profiles.length === 0 ? (
            <Text>{t("data.diagnostics.empty")}</Text>
          ) : (
            <div className={own.profiles}>
              {data.profiles.map((p) => (
                <section
                  key={p.profileId}
                  className={styles.block}
                  aria-label={`${p.deviceName} · ${p.profileName}`}
                >
                  <div className={styles.blockHeader}>
                    <Laptop20Regular className={styles.blockIcon} />
                    <Text weight="semibold" className={styles.blockTitle}>
                      {p.deviceName} · {p.profileName}
                    </Text>
                  </div>
                  <div className={styles.blockBody}>
                    <dl className={own.fields}>
                      {field(t("data.diagnostics.lastSeen"), time(p.lastSeenAt))}
                      {field(t("data.diagnostics.lastBatch"), time(p.lastBatchAt))}
                      {field(t("data.diagnostics.batches"), count(p.batches))}
                      {field(t("data.diagnostics.accepted"), count(p.accepted))}
                      {field(t("data.diagnostics.duplicate"), count(p.duplicate))}
                      {field(t("data.diagnostics.deferred"), count(p.deferred))}
                      {field(t("data.diagnostics.rejected"), count(p.rejected))}
                      {field(
                        t("data.diagnostics.clockOffset"),
                        p.lastOffsetMs === null
                          ? "—"
                          : `${p.lastOffsetMs < 0 ? "−" : "+"}${format.duration(Math.abs(p.lastOffsetMs))}`,
                      )}
                    </dl>
                    {p.lastError !== null && (
                      <dl className={mergeClasses(own.fields, own.error)}>
                        {field(
                          t("data.diagnostics.lastError"),
                          <span className={styles.mono}>{p.lastError}</span>,
                        )}
                      </dl>
                    )}
                  </div>
                </section>
              ))}
            </div>
          )
        }
      </QueryView>
    </SettingsCard>
  );
}

export function DataSection() {
  const styles = useSettingsStyles();
  return (
    <div className={styles.stack}>
      <ExportCard />
      <PurgeCard />
    </div>
  );
}
