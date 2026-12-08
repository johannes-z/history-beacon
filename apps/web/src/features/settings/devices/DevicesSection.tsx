import {
  Badge,
  Button,
  Caption1,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Dropdown,
  Field,
  Input,
  Menu,
  MenuItem,
  MenuList,
  MenuPopover,
  MenuTrigger,
  makeStyles,
  mergeClasses,
  Option,
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
  Text,
} from "@fluentui/react-components";
import { Edit20Regular } from "@fluentui/react-icons/svg/edit";
import { Laptop20Regular } from "@fluentui/react-icons/svg/laptop";
import { MoreHorizontal20Regular } from "@fluentui/react-icons/svg/more-horizontal";
import { Phone20Regular } from "@fluentui/react-icons/svg/phone";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api, unwrap } from "../../../app/api.ts";
import { useDisplay, useT } from "../../../app/display.tsx";
import { useNarrow } from "../../../app/shell/useNarrow.ts";
import { settingsMessages } from "../messages.ts";
import {
  browserOf,
  devicesQuery,
  isLive,
  type ApiKey,
  type Device,
  type Profile,
} from "../queries.ts";
import {
  ConfirmDialog,
  ErrorBar,
  QueryView,
  SettingsCard,
  TextDialog,
  useAction,
  useSettingsStyles,
} from "../ui.tsx";
import { SyncCodeCard } from "./SyncCodeCard.tsx";
import { SkeletonLines, SkeletonTable } from "../../../components/Skeletons.tsx";
import { useTableStyles } from "../../../components/table.ts";
import { TableScroll, useStickyHeader } from "../../../components/VirtualTable.tsx";

const NEW_DEVICE = "new";

// Every device block has its own table; shared column widths keep the columns lined up between blocks.
const PROFILE_COLUMNS = ["18%", "13%", "17%", "20%", "24%", "8%"];
// On a phone the secondary columns fold into a caption under the profile name.
const NARROW_PROFILE_COLUMNS = ["auto", "120px", "72px"];

const useProfileTableStyles = makeStyles({
  table: { tableLayout: "fixed", minWidth: "760px" },
  narrow: { minWidth: 0 },
});

// chrome.runtime.PlatformOs values the extension reports; product names need no translation.
const PLATFORM_NAMES: Record<string, string> = {
  win: "Windows",
  mac: "macOS",
  linux: "Linux",
  cros: "ChromeOS",
  android: "Android",
  openbsd: "OpenBSD",
  fuchsia: "Fuchsia",
};

const isActive = (key: ApiKey, now: number) =>
  key.revokedAt === null && (key.expiresAt === null || key.expiresAt > now);

function KeyList(props: { keys: ApiKey[]; now: number }) {
  const t = useT(settingsMessages);
  const styles = useSettingsStyles();
  const { format } = useDisplay();
  const status = (key: ApiKey) => {
    if (key.revokedAt !== null) return t("keys.revoked");
    if (key.expiresAt !== null && key.expiresAt <= props.now) return t("keys.expired");
    return [
      key.lastUsedAt === null
        ? t("keys.neverUsed")
        : t("keys.lastUsed", { time: format.dateTime(key.lastUsedAt) }),
      key.expiresAt === null ? null : t("keys.expires", { date: format.date(key.expiresAt) }),
    ]
      .filter((x) => x)
      .join(" · ");
  };
  return props.keys.map((k) => (
    <div key={k.id}>
      <Text block font="monospace" size={200}>
        hb_{k.prefix}…
      </Text>
      <Caption1 className={styles.details}>{status(k)}</Caption1>
    </div>
  ));
}

function ProfileStatus(props: { profile: Profile; keys: ApiKey[]; now: number }) {
  const t = useT(settingsMessages);
  const styles = useSettingsStyles();
  const { profile } = props;
  // The deck's colours: connected keys green, sync-reported profiles brand, a lost key neutral grey.
  const state = !profile.tracked
    ? ({ appearance: "tint", color: "brand", label: t("profiles.viaSync") } as const)
    : !props.keys.some((k) => isActive(k, props.now))
      ? ({ appearance: "filled", color: "informative", label: t("profiles.disconnected") } as const)
      : isLive(profile, props.now)
        ? ({ appearance: "tint", color: "success", label: t("profiles.live") } as const)
        : ({ appearance: "tint", color: "success", label: t("profiles.connected") } as const);
  return (
    <span className={styles.badges}>
      <Badge appearance={state.appearance} color={state.color}>
        {state.label}
      </Badge>
      {profile.tracked && !profile.trackingEnabled && (
        <Badge appearance="tint" color="warning">
          {t("profiles.trackingPaused")}
        </Badge>
      )}
    </span>
  );
}

function MoveProfileForm(props: {
  profile: Profile;
  devices: Device[];
  pending: boolean;
  error: unknown;
  onSubmit: (target: { deviceId: number } | { newDeviceName: string | undefined }) => void;
  onClose: () => void;
}) {
  const t = useT(settingsMessages);
  const styles = useSettingsStyles();
  const targets = props.devices.filter(
    (d) => d.kind === "tracked" && d.id !== props.profile.deviceId,
  );
  const [target, setTarget] = useState(NEW_DEVICE);
  const [newName, setNewName] = useState("");
  const selected = targets.find((d) => String(d.id) === target);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        props.onSubmit(
          selected ? { deviceId: selected.id } : { newDeviceName: newName.trim() || undefined },
        );
      }}
    >
      <DialogBody>
        <DialogTitle>{t("profiles.move.title", { name: props.profile.name })}</DialogTitle>
        <DialogContent>
          <div className={styles.form}>
            <Text>{t("profiles.move.body")}</Text>
            <Field label={t("profiles.move.target")}>
              <Dropdown
                value={selected?.name ?? t("profiles.move.newDevice")}
                selectedOptions={[target]}
                onOptionSelect={(_, d) => setTarget(d.optionValue ?? NEW_DEVICE)}
              >
                {targets.map((d) => (
                  <Option key={d.id} value={String(d.id)}>
                    {d.name}
                  </Option>
                ))}
                <Option value={NEW_DEVICE}>{t("profiles.move.newDevice")}</Option>
              </Dropdown>
            </Field>
            {!selected && (
              <Field
                label={t("profiles.move.newDeviceName")}
                hint={t("profiles.move.newDeviceHint")}
              >
                <Input value={newName} maxLength={120} onChange={(_, d) => setNewName(d.value)} />
              </Field>
            )}
            <ErrorBar error={props.error} />
          </div>
        </DialogContent>
        <DialogActions>
          <Button onClick={props.onClose}>{t("action.cancel")}</Button>
          <Button type="submit" appearance="primary" disabled={props.pending}>
            {t("profiles.move.submit")}
          </Button>
        </DialogActions>
      </DialogBody>
    </form>
  );
}

type ProfileDialog = { kind: "rename" } | { kind: "move" } | { kind: "revoke"; key: ApiKey } | null;

function ProfileRow(props: {
  profile: Profile;
  keys: ApiKey[];
  devices: Device[];
  now: number;
  narrow: boolean;
}) {
  const t = useT(settingsMessages);
  const tables = useTableStyles();
  const styles = useSettingsStyles();
  const { format } = useDisplay();
  const { profile } = props;
  const [dialog, setDialog] = useState<ProfileDialog>(null);
  const close = () => setDialog(null);
  const rename = useAction(
    (name: string) => unwrap(api.profiles({ id: profile.id }).put({ name })),
    () => t("profiles.renamed"),
  );
  const move = useAction(
    (target: { deviceId: number } | { newDeviceName: string | undefined }) =>
      unwrap(api.profiles({ id: profile.id }).device.put(target)),
    () => t("profiles.moved"),
  );
  const revoke = useAction(
    (keyId: number) => unwrap(api["api-keys"]({ id: keyId }).delete()),
    () => t("keys.revokedDone"),
  );
  const activeKeys = props.keys.filter((k) => k.revokedAt === null);
  const open = (next: ProfileDialog) => {
    rename.reset();
    move.reset();
    revoke.reset();
    setDialog(next);
  };

  // The major version fits the column; Edge reports four-part versions.
  const browser =
    `${t(`browser.${browserOf(profile.browser)}`)} ${profile.browserVersion?.split(".")[0] ?? ""}`.trim();
  const lastSync =
    profile.lastSeenAt === null ? t("profiles.neverSeen") : format.dateTime(profile.lastSeenAt);
  const interval = format.duration(profile.syncIntervalMs ?? 60_000);

  return (
    <TableRow>
      <TableCell>
        <Text weight="semibold">{profile.name}</Text>
        {profile.nameSource === "user" && profile.detectedName && (
          <Caption1 className={styles.details}>
            {t("devices.detected", { name: profile.detectedName })}
          </Caption1>
        )}
        {props.narrow && (
          <>
            <Caption1 className={styles.details}>
              {[
                browser,
                profile.lastSeenAt === null
                  ? t("profiles.neverSeen")
                  : t("profiles.lastSync", { time: lastSync }),
                profile.tracked ? t("profiles.syncsEvery", { interval }) : null,
              ]
                .filter((x) => x)
                .join(" · ")}
            </Caption1>
            <KeyList keys={props.keys} now={props.now} />
          </>
        )}
      </TableCell>
      {!props.narrow && (
        <TableCell className={tables.nowrap} title={profile.browserVersion ?? undefined}>
          {browser}
        </TableCell>
      )}
      <TableCell>
        <ProfileStatus profile={profile} keys={props.keys} now={props.now} />
      </TableCell>
      {!props.narrow && (
        <TableCell>
          {lastSync}
          {profile.tracked && (
            <Caption1 className={styles.details}>{t("profiles.syncsEvery", { interval })}</Caption1>
          )}
        </TableCell>
      )}
      {!props.narrow && (
        <TableCell>
          <KeyList keys={props.keys} now={props.now} />
        </TableCell>
      )}
      <TableCell className={styles.end}>
        <Menu>
          <MenuTrigger disableButtonEnhancement>
            <Button
              appearance="subtle"
              icon={<MoreHorizontal20Regular />}
              aria-label={t("action.more")}
            />
          </MenuTrigger>
          <MenuPopover>
            <MenuList>
              <MenuItem onClick={() => open({ kind: "rename" })}>{t("action.rename")}</MenuItem>
              {profile.tracked && (
                <MenuItem onClick={() => open({ kind: "move" })}>{t("profiles.move")}</MenuItem>
              )}
              {activeKeys.map((k) => (
                <MenuItem key={k.id} onClick={() => open({ kind: "revoke", key: k })}>
                  {t("keys.revoke", { prefix: k.prefix })}
                </MenuItem>
              ))}
            </MenuList>
          </MenuPopover>
        </Menu>
        <TextDialog
          open={dialog?.kind === "rename"}
          title={t("profiles.rename.title")}
          label={t("field.name")}
          initial={profile.name}
          submitLabel={t("action.save")}
          pending={rename.isPending}
          error={rename.error}
          onClose={close}
          onSubmit={(name) => rename.mutate(name, { onSuccess: close })}
        />
        <Dialog open={dialog?.kind === "move"} onOpenChange={(_, d) => !d.open && close()}>
          <DialogSurface>
            {dialog?.kind === "move" && (
              <MoveProfileForm
                profile={profile}
                devices={props.devices}
                pending={move.isPending}
                error={move.error}
                onClose={close}
                onSubmit={(target) => move.mutate(target, { onSuccess: close })}
              />
            )}
          </DialogSurface>
        </Dialog>
        <ConfirmDialog
          open={dialog?.kind === "revoke"}
          title={t("keys.revoke.title")}
          confirmLabel={t("keys.revoke.confirm")}
          pending={revoke.isPending}
          error={revoke.error}
          onClose={close}
          onConfirm={() => {
            if (dialog?.kind === "revoke") revoke.mutate(dialog.key.id, { onSuccess: close });
          }}
        >
          <Text>{t("keys.revoke.body", { name: profile.name })}</Text>
        </ConfirmDialog>
      </TableCell>
    </TableRow>
  );
}

type DeviceDialog = "rename" | "delete" | null;

function DeviceBlock(props: {
  device: Device;
  profiles: Profile[];
  keys: ApiKey[];
  devices: Device[];
  now: number;
  narrow: boolean;
}) {
  const tables = useTableStyles();
  const profileTable = useProfileTableStyles();
  const stickyHeader = useStickyHeader();
  const t = useT(settingsMessages);
  const styles = useSettingsStyles();
  const { format } = useDisplay();
  const { device } = props;
  const [dialog, setDialog] = useState<DeviceDialog>(null);
  const close = () => setDialog(null);
  const rename = useAction(
    (name: string) => unwrap(api.devices({ id: device.id }).put({ name })),
    () => t("devices.renamed"),
  );
  const resetName = useAction(
    () => unwrap(api.devices({ id: device.id })["reset-name"].post()),
    () => t("devices.nameReset"),
  );
  const remove = useAction(
    () => unwrap(api.devices({ id: device.id }).delete()),
    () => t("devices.deleted", { name: device.name }),
  );
  const open = (next: DeviceDialog) => {
    rename.reset();
    remove.reset();
    setDialog(next);
  };
  const description = [
    device.kind === "synced"
      ? t("devices.syncedPlaceholder")
      : device.platform && (PLATFORM_NAMES[device.platform] ?? device.platform),
    device.nameSource === "user" && device.detectedName
      ? t("devices.detected", { name: device.detectedName })
      : null,
    t("devices.added", { date: format.date(device.createdAt) }),
  ]
    .filter((x) => x)
    .join(" · ");

  const DeviceIcon =
    device.kind === "synced" || device.platform === "android" ? Phone20Regular : Laptop20Regular;
  const columns = props.narrow ? NARROW_PROFILE_COLUMNS : PROFILE_COLUMNS;

  return (
    <section className={styles.block} aria-label={device.name}>
      <div className={styles.blockHeader}>
        <DeviceIcon className={styles.blockIcon} />
        <div className={styles.blockTitle}>
          <Text weight="semibold">{device.name}</Text>
          <Caption1 className={styles.muted}>{description}</Caption1>
        </div>
        {!props.narrow && (
          <Button appearance="subtle" icon={<Edit20Regular />} onClick={() => open("rename")}>
            {t("action.rename")}
          </Button>
        )}
        <Menu>
          <MenuTrigger disableButtonEnhancement>
            <Button
              appearance="subtle"
              icon={<MoreHorizontal20Regular />}
              aria-label={t("action.more")}
            />
          </MenuTrigger>
          <MenuPopover>
            <MenuList>
              {props.narrow && (
                <MenuItem onClick={() => open("rename")}>{t("action.rename")}</MenuItem>
              )}
              {device.nameSource === "user" && device.detectedName && (
                <MenuItem onClick={() => resetName.mutate(undefined)}>
                  {t("devices.resetName")}
                </MenuItem>
              )}
              <MenuItem onClick={() => open("delete")}>{t("action.delete")}</MenuItem>
            </MenuList>
          </MenuPopover>
        </Menu>
      </div>
      <ErrorBar error={resetName.error} />
      <TableScroll className={styles.tableScroll}>
        <Table
          size="small"
          className={mergeClasses(
            tables.table,
            profileTable.table,
            props.narrow && profileTable.narrow,
          )}
          aria-label={t("profiles.title", { device: device.name })}
        >
          <colgroup>
            {columns.map((width, i) => (
              <col key={i} style={{ width }} />
            ))}
          </colgroup>
          <TableHeader {...stickyHeader}>
            <TableRow>
              <TableHeaderCell>{t("profiles.profile")}</TableHeaderCell>
              {!props.narrow && <TableHeaderCell>{t("profiles.browser")}</TableHeaderCell>}
              <TableHeaderCell>{t("profiles.status")}</TableHeaderCell>
              {!props.narrow && <TableHeaderCell>{t("profiles.lastSyncColumn")}</TableHeaderCell>}
              {!props.narrow && <TableHeaderCell>{t("profiles.keys")}</TableHeaderCell>}
              <TableHeaderCell className={styles.end}>{t("profiles.actions")}</TableHeaderCell>
            </TableRow>
          </TableHeader>
          <TableBody>
            {props.profiles.map((p) => (
              <ProfileRow
                key={p.id}
                profile={p}
                keys={props.keys.filter((k) => k.profileId === p.id)}
                devices={props.devices}
                now={props.now}
                narrow={props.narrow}
              />
            ))}
          </TableBody>
        </Table>
      </TableScroll>
      <TextDialog
        open={dialog === "rename"}
        title={t("devices.rename.title")}
        label={t("field.name")}
        initial={device.name}
        submitLabel={t("action.save")}
        pending={rename.isPending}
        error={rename.error}
        onClose={close}
        onSubmit={(name) => rename.mutate(name, { onSuccess: close })}
      />
      <ConfirmDialog
        open={dialog === "delete"}
        title={t("devices.delete.title", { name: device.name })}
        confirmLabel={t("action.delete")}
        pending={remove.isPending}
        error={remove.error}
        onClose={close}
        onConfirm={() => remove.mutate(undefined, { onSuccess: close })}
      >
        <Text>{t("devices.delete.body")}</Text>
      </ConfirmDialog>
    </section>
  );
}

export function DevicesSection() {
  const t = useT(settingsMessages);
  const styles = useSettingsStyles();
  const narrow = useNarrow();
  const devices = useQuery(devicesQuery);
  return (
    <div className={styles.stack}>
      <SyncCodeCard />
      <SettingsCard title={t("devices.title")} description={t("devices.description")}>
        <QueryView
          query={devices}
          skeleton={
            <div className={styles.block}>
              <div className={styles.blockHeader}>
                <SkeletonLines lines={1} />
              </div>
              <SkeletonTable columns={narrow ? 3 : 6} rows={2} />
            </div>
          }
        >
          {(data) =>
            data.devices.length === 0 ? (
              <Text>{t("devices.empty")}</Text>
            ) : (
              <div className={styles.list}>
                {data.devices.map((d) => (
                  <DeviceBlock
                    key={d.id}
                    device={d}
                    devices={data.devices}
                    profiles={data.profiles.filter((p) => p.deviceId === d.id)}
                    keys={data.apiKeys}
                    now={devices.dataUpdatedAt}
                    narrow={narrow}
                  />
                ))}
              </div>
            )
          }
        </QueryView>
      </SettingsCard>
    </div>
  );
}
