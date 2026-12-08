import {
  Button,
  Caption1,
  Checkbox,
  Dropdown,
  Field,
  Input,
  MessageBar,
  MessageBarBody,
  Option,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
  Text,
} from "@fluentui/react-components";
import type { Preferences } from "@hb/shared/preferences";
import { EXCLUSION_KINDS, type ExclusionKind } from "@hb/shared/url";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api, unwrap } from "../../app/api.ts";
import { useDisplay, useT } from "../../app/display.tsx";
import { useNarrow } from "../../app/shell/useNarrow.ts";
import { useSavePreferences } from "../../app/session.ts";
import { settingsMessages } from "./messages.ts";
import { devicesQuery, type Profile } from "./queries.ts";
import {
  ConfirmDialog,
  ErrorBar,
  QueryView,
  SettingsCard,
  useAction,
  useNotify,
  useSettingsStyles,
} from "./ui.tsx";
import { SkeletonTable } from "../../components/Skeletons.tsx";
import { useTableStyles } from "../../components/table.ts";
import { TableScroll, useVirtualTable, type TableColumn } from "../../components/VirtualTable.tsx";

const GLOBAL = "global";
const EXCLUSION_REASONS = [
  "too_long",
  "scheme",
  "invalid",
  "local_network",
  "own_origin",
  "sensitive_route",
  "rule",
] as const;

const fetchExclusions = () => unwrap(api.exclusions.get());
type Exclusion = Awaited<ReturnType<typeof fetchExclusions>>["items"][number];
type NewExclusion = {
  kind: ExclusionKind;
  value: string;
  profileId?: number;
  deleteExisting: boolean;
};

function ExclusionForm(props: { profiles: Profile[] }) {
  const t = useT(settingsMessages);
  const styles = useSettingsStyles();
  const [kind, setKind] = useState<ExclusionKind>("host");
  const [value, setValue] = useState("");
  const [scope, setScope] = useState(GLOBAL);
  const [deleteExisting, setDeleteExisting] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const add = useAction(
    (rule: NewExclusion) => unwrap(api.exclusions.post(rule)),
    (r) =>
      !r.created
        ? t("privacy.exclusions.exists")
        : r.deleted > 0
          ? t("privacy.exclusions.addedDeleted", { count: r.deleted })
          : t("privacy.exclusions.added"),
  );
  const profile = props.profiles.find((p) => String(p.id) === scope);
  const rule: NewExclusion = { kind, value: value.trim(), profileId: profile?.id, deleteExisting };
  const submit = () =>
    add.mutate(rule, {
      onSuccess: () => {
        setValue("");
        setDeleteExisting(false);
        setConfirming(false);
      },
    });

  return (
    <form
      className={styles.form}
      onSubmit={(e) => {
        e.preventDefault();
        if (!rule.value) return;
        add.reset();
        if (deleteExisting) setConfirming(true);
        else submit();
      }}
    >
      <div className={styles.row}>
        <Field label={t("privacy.exclusions.kind")}>
          <Dropdown
            value={t(`privacy.kind.${kind}`)}
            selectedOptions={[kind]}
            onOptionSelect={(_, d) => {
              const next = EXCLUSION_KINDS.find((k) => k === d.optionValue);
              if (next) setKind(next);
            }}
          >
            {EXCLUSION_KINDS.map((k) => (
              <Option key={k} value={k}>
                {t(`privacy.kind.${k}`)}
              </Option>
            ))}
          </Dropdown>
        </Field>
        <Field label={t("privacy.exclusions.value")} className={styles.grow} required>
          <Input
            value={value}
            maxLength={500}
            placeholder={t(`privacy.kind.${kind}.placeholder`)}
            onChange={(_, d) => setValue(d.value)}
          />
        </Field>
        <Field label={t("privacy.exclusions.scope")}>
          <Dropdown
            value={profile ? profile.name : t("privacy.exclusions.global")}
            selectedOptions={[scope]}
            onOptionSelect={(_, d) => setScope(d.optionValue ?? GLOBAL)}
          >
            <Option value={GLOBAL}>{t("privacy.exclusions.global")}</Option>
            {props.profiles.map((p) => (
              <Option key={p.id} value={String(p.id)}>
                {p.name}
              </Option>
            ))}
          </Dropdown>
        </Field>
      </div>
      <Checkbox
        checked={deleteExisting}
        onChange={(_, d) => setDeleteExisting(d.checked === true)}
        label={t("privacy.exclusions.deleteExisting")}
      />
      <div className={styles.row}>
        <Button type="submit" appearance="primary" disabled={!rule.value || add.isPending}>
          {t("privacy.exclusions.add")}
        </Button>
      </div>
      {!confirming && <ErrorBar error={add.error} />}
      <ConfirmDialog
        open={confirming}
        title={t("privacy.exclusions.confirm.title")}
        confirmLabel={t("privacy.exclusions.confirm.submit")}
        pending={add.isPending}
        error={add.error}
        onClose={() => setConfirming(false)}
        onConfirm={submit}
      >
        <Text>{t("privacy.exclusions.confirm.body", { value: rule.value })}</Text>
      </ConfirmDialog>
    </form>
  );
}

// The Delete button and the cell padding.
const DELETE_COLUMN: TableColumn = { min: 112 };
const EXCLUSION_COLUMNS: readonly TableColumn[] = [
  { min: 110, grow: 1 },
  { min: 180, grow: 3 },
  { min: 110, grow: 1 },
  { min: 110 },
  DELETE_COLUMN,
];
const NARROW_EXCLUSION_COLUMNS: readonly TableColumn[] = [{ min: 150, grow: 1 }, DELETE_COLUMN];
const PARAM_COLUMNS: readonly TableColumn[] = [
  { min: 120, grow: 2 },
  { min: 80, grow: 1 },
  DELETE_COLUMN,
];

function ExclusionTable(props: {
  items: Exclusion[];
  profileName: (id: number | null) => string;
  onRemove: (exclusion: Exclusion) => void;
}) {
  const tables = useTableStyles();
  const narrow = useNarrow();
  const t = useT(settingsMessages);
  const styles = useSettingsStyles();
  const { format } = useDisplay();
  const virtual = useVirtualTable({
    count: props.items.length,
    estimateSize: () => (narrow ? 56 : 44),
    getItemKey: (i) => props.items[i]?.id ?? i,
    columns: narrow ? NARROW_EXCLUSION_COLUMNS : EXCLUSION_COLUMNS,
  });
  return (
    <TableScroll ref={virtual.scrollRef} className={styles.tableScroll}>
      <Table
        noNativeElements
        size="small"
        aria-label={t("privacy.exclusions.title")}
        {...virtual.tableProps}
      >
        <TableHeader {...virtual.headerProps}>
          <TableRow {...virtual.headerRowProps}>
            {!narrow && <TableHeaderCell>{t("privacy.exclusions.kind")}</TableHeaderCell>}
            <TableHeaderCell>{t("privacy.exclusions.value")}</TableHeaderCell>
            {!narrow && <TableHeaderCell>{t("privacy.exclusions.scope")}</TableHeaderCell>}
            {!narrow && <TableHeaderCell>{t("privacy.exclusions.created")}</TableHeaderCell>}
            <TableHeaderCell className={styles.end}>{t("profiles.actions")}</TableHeaderCell>
          </TableRow>
        </TableHeader>
        <TableBody {...virtual.bodyProps}>
          {virtual.rows.map((row) => {
            const x = props.items[row.index];
            if (!x) return null;
            return (
              <TableRow key={row.key} {...virtual.rowProps(row)}>
                {!narrow && <TableCell>{t(`privacy.kind.${x.kind}`)}</TableCell>}
                <TableCell>
                  <div className={tables.stack}>
                    <span className={styles.mono}>{x.value}</span>
                    {narrow && (
                      <Caption1 className={styles.details}>
                        {[
                          t(`privacy.kind.${x.kind}`),
                          props.profileName(x.profileId),
                          format.date(x.createdAt),
                        ].join(" · ")}
                      </Caption1>
                    )}
                  </div>
                </TableCell>
                {!narrow && <TableCell>{props.profileName(x.profileId)}</TableCell>}
                {!narrow && <TableCell>{format.date(x.createdAt)}</TableCell>}
                <TableCell className={styles.end}>
                  <Button appearance="subtle" onClick={() => props.onRemove(x)}>
                    {t("action.delete")}
                  </Button>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </TableScroll>
  );
}

function ExclusionsCard() {
  const t = useT(settingsMessages);
  const styles = useSettingsStyles();
  const exclusions = useQuery({ queryKey: ["settings", "exclusions"], queryFn: fetchExclusions });
  const devices = useQuery(devicesQuery);
  const [removing, setRemoving] = useState<Exclusion | null>(null);
  const remove = useAction(
    (id: number) => unwrap(api.exclusions({ id }).delete()),
    () => t("privacy.exclusions.removed"),
  );
  const profiles = devices.data?.profiles.filter((p) => p.tracked) ?? [];
  const profileName = (id: number | null) =>
    id === null
      ? t("privacy.exclusions.global")
      : (profiles.find((p) => p.id === id)?.name ?? `#${id}`);

  return (
    <SettingsCard
      title={t("privacy.exclusions.title")}
      description={t("privacy.exclusions.description")}
    >
      <QueryView query={exclusions} skeleton={<SkeletonTable columns={5} rows={2} />}>
        {(data) =>
          data.items.length === 0 ? (
            <Text>{t("privacy.exclusions.empty")}</Text>
          ) : (
            <ExclusionTable
              items={data.items}
              profileName={profileName}
              onRemove={(x) => {
                remove.reset();
                setRemoving(x);
              }}
            />
          )
        }
      </QueryView>
      <ExclusionForm profiles={profiles} />
      <Caption1 className={styles.muted}>{t("privacy.exclusions.always")}</Caption1>
      <ConfirmDialog
        open={removing !== null}
        title={t("privacy.exclusions.remove.title")}
        confirmLabel={t("action.delete")}
        pending={remove.isPending}
        error={remove.error}
        onClose={() => setRemoving(null)}
        onConfirm={() => {
          if (removing) remove.mutate(removing.id, { onSuccess: () => setRemoving(null) });
        }}
      >
        <Text>{t("privacy.exclusions.remove.body", { value: removing?.value ?? "" })}</Text>
      </ConfirmDialog>
    </SettingsCard>
  );
}

function PreviewPanel() {
  const t = useT(settingsMessages);
  const styles = useSettingsStyles();
  const [url, setUrl] = useState("");
  const preview = useMutation({
    mutationFn: (raw: string) => unwrap(api.exclusions.preview.post({ url: raw })),
  });
  const result = preview.data;
  const reason =
    result && !result.ok ? EXCLUSION_REASONS.find((r) => r === result.reason) : undefined;
  return (
    <section className={styles.panel} aria-labelledby="privacy-preview">
      <div>
        <Text as="h3" weight="semibold" id="privacy-preview" block className={styles.heading}>
          {t("privacy.preview.title")}
        </Text>
        <Caption1 className={styles.muted}>{t("privacy.preview.description")}</Caption1>
      </div>
      <form
        className={styles.row}
        onSubmit={(e) => {
          e.preventDefault();
          if (url.trim()) preview.mutate(url.trim());
        }}
      >
        <Field label={t("privacy.preview.url")} className={styles.grow}>
          <Input
            type="url"
            value={url}
            maxLength={4096}
            placeholder="https://www.example.com/page?utm_source=x#top"
            onChange={(_, d) => setUrl(d.value)}
          />
        </Field>
        <Button type="submit" disabled={!url.trim() || preview.isPending}>
          {t("privacy.preview.submit")}
        </Button>
      </form>
      <ErrorBar error={preview.error} />
      {result &&
        (result.ok ? (
          <MessageBar intent="success">
            <MessageBarBody>
              {t("privacy.preview.stored")} <span className={styles.mono}>{result.url}</span>
            </MessageBarBody>
          </MessageBar>
        ) : (
          <MessageBar intent="warning">
            <MessageBarBody>
              {t("privacy.preview.excluded", {
                reason: reason ? t(`privacy.reason.${reason}`) : result.reason,
              })}
            </MessageBarBody>
          </MessageBar>
        ))}
    </section>
  );
}

const fetchParams = () => unwrap(api["query-params"].get());
type Param = Awaited<ReturnType<typeof fetchParams>>["items"][number];

function ParamTable(props: { items: Param[]; removing: boolean; onRemove: (id: number) => void }) {
  const tables = useTableStyles();
  const t = useT(settingsMessages);
  const styles = useSettingsStyles();
  const virtual = useVirtualTable({
    count: props.items.length,
    estimateSize: () => 44,
    getItemKey: (i) => props.items[i]?.id ?? i,
    columns: PARAM_COLUMNS,
  });
  return (
    <TableScroll ref={virtual.scrollRef} className={styles.tableScroll}>
      <Table
        noNativeElements
        size="small"
        aria-label={t("privacy.params.title")}
        {...virtual.tableProps}
      >
        <TableHeader {...virtual.headerProps}>
          <TableRow {...virtual.headerRowProps}>
            <TableHeaderCell>{t("privacy.params.domain")}</TableHeaderCell>
            <TableHeaderCell>{t("privacy.params.param")}</TableHeaderCell>
            <TableHeaderCell className={styles.end}>{t("profiles.actions")}</TableHeaderCell>
          </TableRow>
        </TableHeader>
        <TableBody {...virtual.bodyProps}>
          {virtual.rows.map((row) => {
            const x = props.items[row.index];
            if (!x) return null;
            return (
              <TableRow key={row.key} {...virtual.rowProps(row)}>
                <TableCell>
                  <div className={tables.stack}>{x.domain ?? t("privacy.params.allSites")}</div>
                </TableCell>
                <TableCell className={styles.mono}>{x.param}</TableCell>
                <TableCell className={styles.end}>
                  <Button
                    appearance="subtle"
                    disabled={props.removing}
                    onClick={() => props.onRemove(x.id)}
                  >
                    {t("action.delete")}
                  </Button>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </TableScroll>
  );
}

function UrlCleaningCard() {
  const t = useT(settingsMessages);
  const styles = useSettingsStyles();
  const params = useQuery({ queryKey: ["settings", "query-params"], queryFn: fetchParams });
  const [domain, setDomain] = useState("");
  const [param, setParam] = useState("");
  const add = useAction(
    (rule: { domain: string | null; param: string }) => unwrap(api["query-params"].post(rule)),
    (r) => (r.created ? t("privacy.params.added") : t("privacy.params.exists")),
  );
  const remove = useAction(
    (id: number) => unwrap(api["query-params"]({ id }).delete()),
    () => t("privacy.params.removed"),
  );
  return (
    <SettingsCard title={t("privacy.cleaning.title")} description={t("privacy.params.description")}>
      <QueryView query={params} skeleton={<SkeletonTable columns={3} rows={2} />}>
        {(data) =>
          data.items.length === 0 ? (
            <Text>{t("privacy.params.empty")}</Text>
          ) : (
            <ParamTable
              items={data.items}
              removing={remove.isPending}
              onRemove={(id) => remove.mutate(id)}
            />
          )
        }
      </QueryView>
      <ErrorBar error={remove.error} />
      <form
        className={styles.row}
        onSubmit={(e) => {
          e.preventDefault();
          if (!param.trim()) return;
          add.mutate(
            { domain: domain.trim() || null, param: param.trim() },
            {
              onSuccess: () => {
                setDomain("");
                setParam("");
              },
            },
          );
        }}
      >
        <Field label={t("privacy.params.domain")} className={styles.grow}>
          <Input
            value={domain}
            maxLength={253}
            placeholder="youtube.com"
            onChange={(_, d) => setDomain(d.value)}
          />
        </Field>
        <Field label={t("privacy.params.param")} className={styles.grow} required>
          <Input
            value={param}
            maxLength={100}
            placeholder="v"
            onChange={(_, d) => setParam(d.value)}
          />
        </Field>
        <Button type="submit" appearance="primary" disabled={!param.trim() || add.isPending}>
          {t("privacy.params.add")}
        </Button>
      </form>
      {/* Below the row, not as a field hint: a hint under one field would push the row out of line. */}
      <Caption1 className={styles.muted}>{t("privacy.params.domainHint")}</Caption1>
      <ErrorBar error={add.error} />
      <PreviewPanel />
    </SettingsCard>
  );
}

type SanitizationDraft = {
  keepFragment: boolean;
  excludeLocalNetwork: boolean;
  retentionEnabled: boolean;
  retentionDays: string;
  sessionGapMinutes: string;
};

function toInt(text: string, min: number, max: number): number | null {
  const n = Number(text);
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
}

function SanitizationForm(props: {
  saved: Preferences;
  pending: boolean;
  error: unknown;
  onSave: (patch: Partial<Preferences>, onDone?: () => void) => void;
}) {
  const t = useT(settingsMessages);
  const styles = useSettingsStyles();
  const [draft, setDraft] = useState<SanitizationDraft>({
    keepFragment: props.saved.keepFragment,
    excludeLocalNetwork: props.saved.excludeLocalNetwork,
    retentionEnabled: props.saved.retentionDays !== null,
    retentionDays: String(props.saved.retentionDays ?? 365),
    sessionGapMinutes: String(props.saved.sessionGapMinutes),
  });
  const [confirming, setConfirming] = useState(false);
  const set = (patch: Partial<SanitizationDraft>) => setDraft({ ...draft, ...patch });
  const retentionDays = toInt(draft.retentionDays, 1, 36500);
  const sessionGapMinutes = toInt(draft.sessionGapMinutes, 1, 1440);
  const valid = (!draft.retentionEnabled || retentionDays !== null) && sessionGapMinutes !== null;
  const patch: Partial<Preferences> = {
    keepFragment: draft.keepFragment,
    excludeLocalNetwork: draft.excludeLocalNetwork,
    retentionDays: draft.retentionEnabled ? retentionDays : null,
    sessionGapMinutes: sessionGapMinutes ?? props.saved.sessionGapMinutes,
  };
  const shortensRetention =
    patch.retentionDays !== null &&
    patch.retentionDays !== undefined &&
    (props.saved.retentionDays === null || patch.retentionDays < props.saved.retentionDays);

  return (
    <form
      className={styles.form}
      onSubmit={(e) => {
        e.preventDefault();
        if (!valid) return;
        if (shortensRetention) setConfirming(true);
        else props.onSave(patch);
      }}
    >
      <Switch
        checked={draft.keepFragment}
        onChange={(_, d) => set({ keepFragment: d.checked })}
        label={t("privacy.keepFragment")}
      />
      <Switch
        checked={draft.excludeLocalNetwork}
        onChange={(_, d) => set({ excludeLocalNetwork: d.checked })}
        label={t("privacy.excludeLocalNetwork")}
      />
      <Switch
        checked={draft.retentionEnabled}
        onChange={(_, d) => set({ retentionEnabled: d.checked })}
        label={t("privacy.retention")}
      />
      {draft.retentionEnabled && (
        <Field
          label={t("privacy.retention.days")}
          validationState={retentionDays === null ? "error" : "none"}
          validationMessage={retentionDays === null ? t("privacy.retention.invalid") : undefined}
        >
          <Input
            type="number"
            min={1}
            max={36500}
            value={draft.retentionDays}
            onChange={(_, d) => set({ retentionDays: d.value })}
          />
        </Field>
      )}
      <Field
        label={t("privacy.sessionGap")}
        hint={t("privacy.sessionGap.hint")}
        validationState={sessionGapMinutes === null ? "error" : "none"}
        validationMessage={sessionGapMinutes === null ? t("privacy.sessionGap.invalid") : undefined}
      >
        <Input
          type="number"
          min={1}
          max={1440}
          value={draft.sessionGapMinutes}
          onChange={(_, d) => set({ sessionGapMinutes: d.value })}
        />
      </Field>
      <div className={styles.row}>
        <Button type="submit" appearance="primary" disabled={!valid || props.pending}>
          {t("action.save")}
        </Button>
      </div>
      {!confirming && <ErrorBar error={props.error} />}
      <ConfirmDialog
        open={confirming}
        title={t("privacy.retention.confirm.title")}
        confirmLabel={t("action.save")}
        pending={props.pending}
        error={props.error}
        onClose={() => setConfirming(false)}
        onConfirm={() => props.onSave(patch, () => setConfirming(false))}
      >
        <Text>{t("privacy.retention.confirm.body", { count: patch.retentionDays ?? 0 })}</Text>
      </ConfirmDialog>
    </form>
  );
}

function SanitizationCard() {
  const t = useT(settingsMessages);
  const { prefs } = useDisplay();
  const notify = useNotify();
  const save = useSavePreferences();
  const saved = {
    keepFragment: prefs.keepFragment,
    excludeLocalNetwork: prefs.excludeLocalNetwork,
    retentionDays: prefs.retentionDays,
    sessionGapMinutes: prefs.sessionGapMinutes,
  };
  return (
    <SettingsCard
      title={t("privacy.sanitization.title")}
      description={t("privacy.sanitization.description")}
    >
      {/* Keyed by the saved values: a save starts a fresh draft. */}
      <SanitizationForm
        key={JSON.stringify(saved)}
        saved={prefs}
        pending={save.isPending}
        error={save.error}
        onSave={(patch, onDone) =>
          save.mutate(patch, {
            onSuccess: () => {
              notify(t("saved"));
              onDone?.();
            },
          })
        }
      />
    </SettingsCard>
  );
}

export function PrivacySection() {
  const styles = useSettingsStyles();
  return (
    <div className={styles.stack}>
      <ExclusionsCard />
      <UrlCleaningCard />
      <SanitizationCard />
    </div>
  );
}
