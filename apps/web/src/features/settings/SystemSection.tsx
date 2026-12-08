import {
  mergeClasses,
  Skeleton,
  SkeletonItem,
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
} from "@fluentui/react-components";
import { useQuery } from "@tanstack/react-query";
import { api, unwrap } from "../../app/api.ts";
import { useDisplay, useT } from "../../app/display.tsx";
import { SkeletonTable } from "../../components/Skeletons.tsx";
import { useTableStyles } from "../../components/table.ts";
import { TableScroll, useStickyHeader } from "../../components/VirtualTable.tsx";
import { settingsMessages } from "./messages.ts";
import { Figure, QueryView, RequireFreshLogin, SettingsCard, useSettingsStyles } from "./ui.tsx";

const FIGURES = [
  "system.size",
  "system.free",
  "system.wal",
  "system.schema",
  "system.sqlite",
  "system.bun",
  "system.uptime",
] as const;

function Metrics() {
  const t = useT(settingsMessages);
  const styles = useSettingsStyles();
  const tables = useTableStyles();
  const stickyHeader = useStickyHeader();
  const { format } = useDisplay();
  const metrics = useQuery({
    queryKey: ["settings", "admin-metrics"],
    queryFn: () => unwrap(api.admin.metrics.get()),
    retry: false,
  });
  return (
    <div className={styles.stack}>
      <SettingsCard
        title={t("system.database.title")}
        description={t("system.database.description")}
      >
        <QueryView
          query={metrics}
          skeleton={
            <dl className={styles.fields}>
              {FIGURES.map((key) => (
                <Figure key={key} label={t(key)}>
                  <Skeleton>
                    <SkeletonItem size={16} />
                  </Skeleton>
                </Figure>
              ))}
            </dl>
          }
        >
          {({ database, runtime }) => (
            <dl className={styles.fields}>
              <Figure label={t("system.size")}>{format.bytes(database.sizeBytes)}</Figure>
              <Figure label={t("system.free")}>{format.bytes(database.freeBytes)}</Figure>
              <Figure label={t("system.wal")}>{format.bytes(database.walBytes)}</Figure>
              <Figure label={t("system.schema")}>{format.number(database.schemaVersion)}</Figure>
              <Figure label={t("system.sqlite")}>{database.sqliteVersion}</Figure>
              <Figure label={t("system.bun")}>{runtime.bunVersion}</Figure>
              <Figure label={t("system.uptime")}>{format.duration(runtime.uptimeMs)}</Figure>
            </dl>
          )}
        </QueryView>
      </SettingsCard>
      <SettingsCard title={t("system.tables.title")} description={t("system.tables.description")}>
        <QueryView
          query={metrics}
          skeleton={
            <div className={styles.frame}>
              <SkeletonTable columns={2} rows={4} />
            </div>
          }
        >
          {(data) => (
            <TableScroll className={mergeClasses(styles.frame, styles.tableScroll)}>
              <Table size="small" className={tables.table} aria-label={t("system.tables.title")}>
                <TableHeader {...stickyHeader}>
                  <TableRow>
                    <TableHeaderCell>{t("system.table")}</TableHeaderCell>
                    <TableHeaderCell className={tables.numeric}>{t("system.rows")}</TableHeaderCell>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.tables.map((table) => (
                    <TableRow key={table.name}>
                      <TableCell className={styles.mono}>{table.name}</TableCell>
                      <TableCell className={tables.numeric}>{format.number(table.rows)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableScroll>
          )}
        </QueryView>
      </SettingsCard>
    </div>
  );
}

export function SystemSection() {
  return (
    <RequireFreshLogin>
      <Metrics />
    </RequireFreshLogin>
  );
}
