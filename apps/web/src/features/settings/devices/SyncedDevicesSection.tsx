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
  mergeClasses,
  Menu,
  MenuItem,
  MenuList,
  MenuPopover,
  MenuTrigger,
  Option,
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
  Text,
} from "@fluentui/react-components";
import { MoreHorizontal20Regular } from "@fluentui/react-icons/svg/more-horizontal";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { SkeletonTable } from "../../../components/Skeletons.tsx";
import { useTableStyles } from "../../../components/table.ts";
import { TableScroll, useStickyHeader } from "../../../components/VirtualTable.tsx";
import { api, unwrap } from "../../../app/api.ts";
import { useDisplay, useT } from "../../../app/display.tsx";
import { useNarrow } from "../../../app/shell/useNarrow.ts";
import { settingsMessages } from "../messages.ts";
import { browserOf, devicesQuery, type Device, type SyncedDevice } from "../queries.ts";
import {
  ErrorBar,
  QueryView,
  SettingsCard,
  TextDialog,
  useAction,
  useSettingsStyles,
} from "../ui.tsx";

const NOT_LINKED = "none";

type SyncedPatch = {
  displayName?: string | null;
  linkedDeviceId?: number | null;
  hidden?: boolean;
};

function LinkForm(props: {
  synced: SyncedDevice;
  name: string;
  tracked: Device[];
  pending: boolean;
  error: unknown;
  onSubmit: (deviceId: number | null) => void;
  onClose: () => void;
}) {
  const t = useT(settingsMessages);
  const styles = useSettingsStyles();
  const [target, setTarget] = useState(
    props.synced.linkedDeviceId === null ? NOT_LINKED : String(props.synced.linkedDeviceId),
  );
  const selected = props.tracked.find((d) => String(d.id) === target);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        props.onSubmit(selected?.id ?? null);
      }}
    >
      <DialogBody>
        <DialogTitle>{t("synced.link.title", { name: props.name })}</DialogTitle>
        <DialogContent>
          <div className={styles.form}>
            <Field label={t("synced.linkedTo")} hint={t("synced.linkedHint")}>
              <Dropdown
                value={selected?.name ?? t("synced.notLinked")}
                selectedOptions={[target]}
                onOptionSelect={(_, d) => setTarget(d.optionValue ?? NOT_LINKED)}
              >
                <Option value={NOT_LINKED}>{t("synced.notLinked")}</Option>
                {props.tracked.map((d) => (
                  <Option key={d.id} value={String(d.id)}>
                    {d.name}
                  </Option>
                ))}
              </Dropdown>
            </Field>
            <ErrorBar error={props.error} />
          </div>
        </DialogContent>
        <DialogActions>
          <Button onClick={props.onClose}>{t("action.cancel")}</Button>
          <Button type="submit" appearance="primary" disabled={props.pending}>
            {t("action.save")}
          </Button>
        </DialogActions>
      </DialogBody>
    </form>
  );
}

function SyncedStatus(props: {
  linked?: Device;
  sameName?: Device;
  suggested?: Device;
  hidden: boolean;
}) {
  const t = useT(settingsMessages);
  const styles = useSettingsStyles();
  return (
    <span className={styles.badges}>
      {props.linked ? (
        <Badge className={styles.wrappingBadge} appearance="filled" color="informative">
          {t("synced.status.linked", { device: props.linked.name })}
        </Badge>
      ) : props.sameName ? (
        <Badge className={styles.wrappingBadge} appearance="filled" color="informative">
          {t("synced.status.sameName", { device: props.sameName.name })}
        </Badge>
      ) : props.suggested ? (
        <Badge className={styles.wrappingBadge} appearance="tint" color="warning">
          {t("synced.status.suggested", { device: props.suggested.name })}
        </Badge>
      ) : (
        !props.hidden && (
          <Badge className={styles.wrappingBadge} appearance="tint" color="brand">
            {t("synced.status.shown")}
          </Badge>
        )
      )}
      {props.hidden && (
        <Badge className={styles.wrappingBadge} appearance="filled" color="informative">
          {t("synced.hidden")}
        </Badge>
      )}
    </span>
  );
}

type SyncedDialog = "rename" | "link" | null;

function SyncedDeviceRow(props: { synced: SyncedDevice; devices: Device[]; narrow: boolean }) {
  const t = useT(settingsMessages);
  const styles = useSettingsStyles();
  const tables = useTableStyles();
  const { format } = useDisplay();
  const { synced, narrow } = props;
  const [dialog, setDialog] = useState<SyncedDialog>(null);
  const close = () => setDialog(null);
  const tracked = props.devices.filter((d) => d.kind === "tracked");
  const linked = tracked.find((d) => d.id === synced.linkedDeviceId);
  const suggested =
    synced.linkedDeviceId === null
      ? tracked.find((d) => d.id === synced.suggestedDeviceId)
      : undefined;
  const update = useAction(
    (patch: SyncedPatch) => unwrap(api["synced-devices"]({ id: synced.id }).put(patch)),
    () => t("synced.saved"),
  );
  const adoptName = useAction(
    (device: Device) => unwrap(api.devices({ id: device.id }).put({ name: synced.syncName })),
    () => t("devices.renamed"),
  );
  const name = synced.displayName ?? synced.syncName;
  const open = (next: SyncedDialog) => {
    update.reset();
    setDialog(next);
  };
  const browser = t(`browser.${browserOf(synced.browser)}`);
  const tabs = t("synced.tabs", { count: synced.tabCount });
  const lastSynced = format.dateTime(synced.lastModified);
  const sameName = tracked.find((d) => d.id === synced.sameNameDeviceId);
  const status = (
    <SyncedStatus
      linked={linked}
      sameName={sameName}
      suggested={suggested}
      hidden={synced.hidden}
    />
  );
  const link = suggested ? (
    <Button appearance="subtle" onClick={() => update.mutate({ linkedDeviceId: suggested.id })}>
      {t("synced.link")}
    </Button>
  ) : (
    !linked && (
      <Button appearance="subtle" onClick={() => open("link")}>
        {t("synced.linkTo")}
      </Button>
    )
  );

  return (
    <TableRow>
      <TableCell>
        <Text weight="semibold">{name}</Text>
        {synced.displayName && (
          <Caption1 className={styles.details}>
            {t("synced.syncName", { name: synced.syncName })}
          </Caption1>
        )}
        {narrow && (
          <>
            <Caption1 className={styles.details}>
              {[browser, tabs, t("synced.lastModified", { time: lastSynced })].join(" · ")}
            </Caption1>
            {status}
          </>
        )}
        <ErrorBar error={update.error ?? adoptName.error} />
      </TableCell>
      {!narrow && (
        <TableCell>
          {browser}
          <Caption1 className={styles.details}>{tabs}</Caption1>
        </TableCell>
      )}
      {!narrow && <TableCell className={tables.nowrap}>{lastSynced}</TableCell>}
      {!narrow && <TableCell>{status}</TableCell>}
      <TableCell className={styles.end}>
        {!narrow && (
          <Button appearance="subtle" onClick={() => open("rename")}>
            {t("action.rename")}
          </Button>
        )}
        {!narrow && link}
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
              {narrow && <MenuItem onClick={() => open("rename")}>{t("action.rename")}</MenuItem>}
              {synced.displayName !== null && (
                <MenuItem onClick={() => update.mutate({ displayName: null })}>
                  {t("synced.useSyncName")}
                </MenuItem>
              )}
              {narrow && suggested && (
                <MenuItem onClick={() => update.mutate({ linkedDeviceId: suggested.id })}>
                  {t("synced.link")}
                </MenuItem>
              )}
              {suggested && (
                <MenuItem
                  onClick={() =>
                    update.mutate(
                      { linkedDeviceId: suggested.id },
                      { onSuccess: () => adoptName.mutate(suggested) },
                    )
                  }
                >
                  {t("synced.linkAndRename", { name: synced.syncName })}
                </MenuItem>
              )}
              {(narrow || suggested || linked) && (
                <MenuItem onClick={() => open("link")}>{t("synced.linkTo")}</MenuItem>
              )}
              {linked && (
                <MenuItem onClick={() => update.mutate({ linkedDeviceId: null })}>
                  {t("synced.unlink")}
                </MenuItem>
              )}
              {linked && linked.name !== synced.syncName && (
                <MenuItem onClick={() => adoptName.mutate(linked)}>
                  {t("synced.adoptName", { device: linked.name, name: synced.syncName })}
                </MenuItem>
              )}
              <MenuItem onClick={() => update.mutate({ hidden: !synced.hidden })}>
                {synced.hidden ? t("synced.unhide") : t("synced.hide")}
              </MenuItem>
            </MenuList>
          </MenuPopover>
        </Menu>
        <TextDialog
          open={dialog === "rename"}
          title={t("synced.rename.title")}
          label={t("field.name")}
          initial={name}
          submitLabel={t("action.save")}
          pending={update.isPending}
          error={update.error}
          onClose={close}
          onSubmit={(displayName) => update.mutate({ displayName }, { onSuccess: close })}
        />
        <Dialog open={dialog === "link"} onOpenChange={(_, d) => !d.open && close()}>
          <DialogSurface>
            {dialog === "link" && (
              <LinkForm
                synced={synced}
                name={name}
                tracked={tracked}
                pending={update.isPending}
                error={update.error}
                onClose={close}
                onSubmit={(deviceId) =>
                  update.mutate({ linkedDeviceId: deviceId }, { onSuccess: close })
                }
              />
            )}
          </DialogSurface>
        </Dialog>
      </TableCell>
    </TableRow>
  );
}

export function SyncedDevicesSection() {
  const t = useT(settingsMessages);
  const styles = useSettingsStyles();
  const tables = useTableStyles();
  const stickyHeader = useStickyHeader();
  const narrow = useNarrow();
  const devices = useQuery(devicesQuery);
  return (
    <SettingsCard title={t("section.synced-devices")} description={t("synced.description")}>
      <QueryView
        query={devices}
        skeleton={
          <div className={styles.frame}>
            <SkeletonTable columns={narrow ? 2 : 5} rows={2} />
          </div>
        }
      >
        {(data) =>
          data.syncedDevices.length === 0 ? (
            <Text>{t("synced.empty")}</Text>
          ) : (
            <TableScroll className={mergeClasses(styles.frame, styles.tableScroll)}>
              <Table size="small" className={tables.table} aria-label={t("section.synced-devices")}>
                <TableHeader {...stickyHeader}>
                  <TableRow>
                    <TableHeaderCell>{t("field.name")}</TableHeaderCell>
                    {!narrow && <TableHeaderCell>{t("profiles.browser")}</TableHeaderCell>}
                    {!narrow && <TableHeaderCell>{t("synced.lastSynced")}</TableHeaderCell>}
                    {!narrow && <TableHeaderCell>{t("profiles.status")}</TableHeaderCell>}
                    <TableHeaderCell
                      className={mergeClasses(styles.end, narrow && styles.actionsColumn)}
                    >
                      {t("profiles.actions")}
                    </TableHeaderCell>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.syncedDevices.map((s) => (
                    <SyncedDeviceRow key={s.id} synced={s} devices={data.devices} narrow={narrow} />
                  ))}
                </TableBody>
              </Table>
            </TableScroll>
          )
        }
      </QueryView>
    </SettingsCard>
  );
}
