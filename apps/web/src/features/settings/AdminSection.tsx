import {
  Badge,
  Button,
  Caption1,
  makeStyles,
  mergeClasses,
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
  Text,
} from "@fluentui/react-components";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api, unwrap } from "../../app/api.ts";
import { useDisplay, useT } from "../../app/display.tsx";
import { useMe } from "../../app/session.ts";
import { useNarrow } from "../../app/shell/useNarrow.ts";
import { settingsMessages } from "./messages.ts";
import { RetentionCard } from "./RetentionCard.tsx";
import {
  ConfirmDialog,
  ErrorBar,
  QueryView,
  RequireFreshLogin,
  SettingsCard,
  useAction,
  useSettingsStyles,
} from "./ui.tsx";
import { SkeletonTable } from "../../components/Skeletons.tsx";
import { useTableStyles } from "../../components/table.ts";
import { TableScroll, useVirtualTable, type TableColumn } from "../../components/VirtualTable.tsx";

const fetchUsers = () => unwrap(api.admin.users.get());
type User = Awaited<ReturnType<typeof fetchUsers>>["items"][number];
type UserAction = { kind: "disable" | "delete"; user: User } | null;

function displayName(u: User) {
  return u.name ?? u.email ?? u.subject;
}

export function AdminSection() {
  const styles = useSettingsStyles();
  return (
    <RequireFreshLogin>
      <div className={styles.stack}>
        <UsersCard />
        <RetentionCard />
      </div>
    </RequireFreshLogin>
  );
}

function UsersCard() {
  const t = useT(settingsMessages);
  const styles = useSettingsStyles();
  const narrow = useNarrow();
  const me = useMe();
  const users = useQuery({
    queryKey: ["settings", "admin-users"],
    queryFn: fetchUsers,
    retry: false,
  });
  const [pending, setPending] = useState<UserAction>(null);
  const disable = useAction(
    (u: User) => unwrap(api.admin.users({ id: u.id }).disable.post()),
    (_, u) => t("admin.disabled", { name: displayName(u) }),
  );
  const enable = useAction(
    (u: User) => unwrap(api.admin.users({ id: u.id }).enable.post()),
    (_, u) => t("admin.enabled", { name: displayName(u) }),
  );
  const remove = useAction(
    (u: User) => unwrap(api.admin.users({ id: u.id }).delete()),
    (_, u) => t("admin.deleted", { name: displayName(u) }),
  );
  const action = pending?.kind === "delete" ? remove : disable;
  const close = () => setPending(null);
  const ask = (next: UserAction) => {
    disable.reset();
    remove.reset();
    setPending(next);
  };

  return (
    <SettingsCard title={t("admin.title")} description={t("admin.description")}>
      <QueryView
        query={users}
        skeleton={
          <div className={styles.frame}>
            <SkeletonTable columns={narrow ? 2 : 6} rows={2} />
          </div>
        }
      >
        {(data) => (
          <UserTable
            users={data.items}
            meId={me.data?.user.id}
            enabling={enable.isPending}
            onAsk={ask}
            onEnable={(u) => enable.mutate(u)}
          />
        )}
      </QueryView>
      <ErrorBar error={enable.error} />
      <ConfirmDialog
        open={pending !== null}
        title={
          pending?.kind === "delete"
            ? t("admin.delete.title", { name: displayName(pending.user) })
            : t("admin.disable.title", { name: pending ? displayName(pending.user) : "" })
        }
        confirmLabel={pending?.kind === "delete" ? t("action.delete") : t("admin.disable")}
        pending={action.isPending}
        error={action.error}
        onClose={close}
        onConfirm={() => {
          if (pending) action.mutate(pending.user, { onSuccess: close });
        }}
      >
        <Text>{pending?.kind === "delete" ? t("admin.delete.body") : t("admin.disable.body")}</Text>
      </ConfirmDialog>
    </SettingsCard>
  );
}

// Two subtle buttons of Fluent's 96px minimum width side by side, plus the cell padding.
const COLUMNS: readonly TableColumn[] = [
  { min: 120, grow: 2 },
  { min: 130, grow: 2 },
  { min: 110 },
  { min: 88 },
  { min: 120, grow: 1 },
  { min: 208 },
];
// On a phone the two buttons stack, leaving the name column room for its details.
const NARROW_COLUMNS: readonly TableColumn[] = [{ min: 110, grow: 1 }, { min: 112 }];

const useStyles = makeStyles({ actions: { flexWrap: "wrap" } });

function UserTable(props: {
  users: User[];
  meId: User["id"] | undefined;
  enabling: boolean;
  onAsk: (action: UserAction) => void;
  onEnable: (user: User) => void;
}) {
  const tables = useTableStyles();
  const local = useStyles();
  const t = useT(settingsMessages);
  const styles = useSettingsStyles();
  const narrow = useNarrow();
  const { format } = useDisplay();
  const virtual = useVirtualTable({
    count: props.users.length,
    estimateSize: () => (narrow ? 72 : 44),
    getItemKey: (i) => props.users[i]?.id ?? i,
    columns: narrow ? NARROW_COLUMNS : COLUMNS,
  });
  return (
    <TableScroll ref={virtual.scrollRef} className={mergeClasses(styles.frame, styles.tableScroll)}>
      <Table noNativeElements size="small" aria-label={t("admin.title")} {...virtual.tableProps}>
        <TableHeader {...virtual.headerProps}>
          <TableRow {...virtual.headerRowProps}>
            <TableHeaderCell>{t("field.name")}</TableHeaderCell>
            {!narrow && <TableHeaderCell>{t("admin.identity")}</TableHeaderCell>}
            {!narrow && <TableHeaderCell>{t("admin.created")}</TableHeaderCell>}
            {!narrow && (
              <TableHeaderCell className={tables.numeric}>{t("admin.devices")}</TableHeaderCell>
            )}
            {!narrow && <TableHeaderCell>{t("profiles.status")}</TableHeaderCell>}
            <TableHeaderCell className={styles.end}>{t("profiles.actions")}</TableHeaderCell>
          </TableRow>
        </TableHeader>
        <TableBody {...virtual.bodyProps}>
          {virtual.rows.map((row) => {
            const u = props.users[row.index];
            if (!u) return null;
            const status =
              u.disabledAt === null ? (
                <Badge appearance="tint" color="success">
                  {t("admin.active")}
                </Badge>
              ) : (
                <Badge appearance="tint" color="danger">
                  {t("admin.disabledSince", { date: format.date(u.disabledAt) })}
                </Badge>
              );
            return (
              <TableRow key={row.key} {...virtual.rowProps(row)}>
                <TableCell>
                  <div className={tables.stack}>
                    <span className={styles.badges}>
                      <Text weight="semibold">{displayName(u)}</Text>
                      {u.isAdmin === 1 && (
                        <Badge appearance="tint" color="brand">
                          {t("admin.admin")}
                        </Badge>
                      )}
                      {narrow && status}
                    </span>
                    {u.email && u.name && <Caption1 className={styles.details}>{u.email}</Caption1>}
                    {narrow && (
                      <Caption1 className={styles.details}>
                        {[
                          t("admin.createdValue", { date: format.date(u.createdAt) }),
                          t("admin.deviceCount", { count: u.devices }),
                        ].join(" · ")}
                      </Caption1>
                    )}
                  </div>
                </TableCell>
                {!narrow && (
                  <TableCell>
                    <Caption1 className={styles.mono}>
                      {u.issuer} · {u.subject}
                    </Caption1>
                  </TableCell>
                )}
                {!narrow && (
                  <TableCell className={tables.nowrap}>{format.date(u.createdAt)}</TableCell>
                )}
                {!narrow && (
                  <TableCell className={tables.numeric}>{format.number(u.devices)}</TableCell>
                )}
                {!narrow && <TableCell>{status}</TableCell>}
                <TableCell className={mergeClasses(styles.end, local.actions)}>
                  {u.id !== props.meId && (
                    <>
                      {u.disabledAt === null ? (
                        <Button
                          appearance="subtle"
                          onClick={() => props.onAsk({ kind: "disable", user: u })}
                        >
                          {t("admin.disable")}
                        </Button>
                      ) : (
                        <Button
                          appearance="subtle"
                          disabled={props.enabling}
                          onClick={() => props.onEnable(u)}
                        >
                          {t("admin.enable")}
                        </Button>
                      )}
                      <Button
                        appearance="subtle"
                        onClick={() => props.onAsk({ kind: "delete", user: u })}
                      >
                        {t("action.delete")}
                      </Button>
                    </>
                  )}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </TableScroll>
  );
}
