import {
  Badge,
  Button,
  mergeClasses,
  MessageBar,
  MessageBarActions,
  MessageBarBody,
  Table,
  TableBody,
  TableCell,
  TableCellLayout,
  TableHeader,
  TableHeaderCell,
  TableRow,
  Text,
} from "@fluentui/react-components";
import { useQuery } from "@tanstack/react-query";
import { Fragment, useState } from "react";
import { api, unwrap } from "../../app/api.ts";
import { useDisplay, useT } from "../../app/display.tsx";
import { useMe } from "../../app/session.ts";
import { useNarrow } from "../../app/shell/useNarrow.ts";
import { settingsMessages } from "./messages.ts";
import {
  ConfirmDialog,
  FreshLoginButton,
  QueryView,
  SettingsCard,
  useAction,
  useSettingsStyles,
} from "./ui.tsx";
import { SkeletonTable } from "../../components/Skeletons.tsx";
import { useTableStyles } from "../../components/table.ts";
import { TableScroll, useStickyHeader } from "../../components/VirtualTable.tsx";

const fetchSessions = () => unwrap(api["web-sessions"].get());
type WebSession = Awaited<ReturnType<typeof fetchSessions>>["items"][number];

const AUTH_METHODS = ["oidc", "sync_code", "dev"] as const;

type Pending = { kind: "one"; session: WebSession } | { kind: "others"; ids: string[] } | null;

/** A caption of facts joined by " · " that wraps between facts, never inside a date. */
function Facts(props: { items: string[] }) {
  const tables = useTableStyles();
  return props.items.map((item, i) => (
    <Fragment key={item}>
      {i > 0 && " · "}
      <span className={tables.nowrap}>{item}</span>
    </Fragment>
  ));
}

export function SessionsSection() {
  const tables = useTableStyles();
  const t = useT(settingsMessages);
  const styles = useSettingsStyles();
  const narrow = useNarrow();
  const stickyHeader = useStickyHeader();
  const { format } = useDisplay();
  const me = useMe();
  const sessions = useQuery({ queryKey: ["settings", "web-sessions"], queryFn: fetchSessions });
  const [pending, setPending] = useState<Pending>(null);
  const signOut = useAction(
    (ids: string[]) => Promise.all(ids.map((id) => unwrap(api["web-sessions"]({ id }).delete()))),
    (_, ids) => t("sessions.signedOut", { count: ids.length }),
  );
  const close = () => setPending(null);
  const ask = (next: Pending) => {
    signOut.reset();
    setPending(next);
  };
  const methodLabel = (method: string) => {
    const known = AUTH_METHODS.find((m) => m === method);
    return known ? t(`sessions.method.${known}`) : method;
  };

  const others = sessions.data?.items.filter((s) => !s.current) ?? [];

  return (
    <SettingsCard
      title={t("sessions.title")}
      description={t("sessions.description")}
      action={
        sessions.data && (
          <Button
            disabled={others.length === 0}
            onClick={() => ask({ kind: "others", ids: others.map((s) => s.id) })}
          >
            {t("sessions.signOutOthers")}
          </Button>
        )
      }
    >
      {me.data?.freshLogin === false && (
        <MessageBar intent="info">
          <MessageBarBody>{t("sessions.freshHint")}</MessageBarBody>
          <MessageBarActions>
            <FreshLoginButton />
          </MessageBarActions>
        </MessageBar>
      )}
      <QueryView
        query={sessions}
        skeleton={
          <div className={styles.frame}>
            <SkeletonTable columns={narrow ? 2 : 4} rows={2} />
          </div>
        }
      >
        {(data) => (
          <TableScroll className={mergeClasses(styles.frame, styles.tableScroll)}>
            <Table size="small" className={tables.table} aria-label={t("sessions.title")}>
              <TableHeader {...stickyHeader}>
                <TableRow>
                  <TableHeaderCell>{t("sessions.label")}</TableHeaderCell>
                  {!narrow && <TableHeaderCell>{t("sessions.method")}</TableHeaderCell>}
                  {!narrow && <TableHeaderCell>{t("sessions.lastSeen")}</TableHeaderCell>}
                  <TableHeaderCell
                    className={mergeClasses(styles.end, narrow && styles.actionsColumn)}
                  >
                    {t("profiles.actions")}
                  </TableHeaderCell>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.items.map((s) => (
                  <TableRow key={s.id}>
                    <TableCell>
                      <TableCellLayout
                        description={
                          <Facts
                            items={
                              narrow
                                ? [
                                    methodLabel(s.authMethod),
                                    t("sessions.lastSeenValue", {
                                      time: format.dateTime(s.lastSeenAt),
                                    }),
                                  ]
                                : [
                                    t("sessions.createdValue", {
                                      time: format.dateTime(s.createdAt),
                                    }),
                                    t("sessions.expiresValue", {
                                      time: format.dateTime(s.expiresAt),
                                    }),
                                  ]
                            }
                          />
                        }
                      >
                        <span className={styles.badges}>
                          {s.label}
                          {s.current && (
                            <Badge appearance="tint" color="brand">
                              {t("sessions.current")}
                            </Badge>
                          )}
                        </span>
                      </TableCellLayout>
                    </TableCell>
                    {!narrow && (
                      <TableCell className={tables.nowrap}>{methodLabel(s.authMethod)}</TableCell>
                    )}
                    {!narrow && (
                      <TableCell className={tables.nowrap}>
                        {format.dateTime(s.lastSeenAt)}
                      </TableCell>
                    )}
                    <TableCell className={styles.end}>
                      {!s.current && (
                        <Button
                          appearance="subtle"
                          size="small"
                          onClick={() => ask({ kind: "one", session: s })}
                        >
                          {t("sessions.signOut")}
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableScroll>
        )}
      </QueryView>
      <ConfirmDialog
        open={pending !== null}
        title={
          pending?.kind === "one"
            ? t("sessions.signOut.title", { label: pending.session.label })
            : t("sessions.signOutOthers.title")
        }
        confirmLabel={t("sessions.signOut")}
        pending={signOut.isPending}
        error={signOut.error}
        onClose={close}
        onConfirm={() => {
          if (pending) {
            signOut.mutate(pending.kind === "one" ? [pending.session.id] : pending.ids, {
              onSuccess: close,
            });
          }
        }}
      >
        <Text>{t("sessions.signOut.body")}</Text>
      </ConfirmDialog>
    </SettingsCard>
  );
}
