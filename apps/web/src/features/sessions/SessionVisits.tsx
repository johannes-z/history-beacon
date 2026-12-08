import {
  Caption1,
  Link,
  makeStyles,
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
  Text,
  tokens,
} from "@fluentui/react-components";
import { History20Regular } from "@fluentui/react-icons/svg/history";
import { zonedParts } from "@hb/shared/format";
import { useQuery } from "@tanstack/react-query";
import { api, unwrap } from "../../app/api.ts";
import { useDisplay, useT } from "../../app/display.tsx";
import { useTableStyles } from "../../components/table.ts";
import { TableScroll, useVirtualTable, type TableColumn } from "../../components/VirtualTable.tsx";
import { globalOnly, type GlobalSearch } from "../../app/search.ts";
import { sessionsMessages } from "./messages.ts";
import { SkeletonRows } from "../../components/Skeletons.tsx";
import { isWebUrl } from "../history/cells.tsx";
import { RouterButton, RouterLink } from "../../components/RouterLink.ts";
import { SiteIcon } from "../../components/SiteIcon.tsx";

const VISIT_LIMIT = 100;
const MINUTE = 60_000;

const useStyles = makeStyles({
  root: { display: "grid", gap: tokens.spacingVerticalS, padding: `${tokens.spacingVerticalS} 0` },
  // A grid item stretches to the row; the button keeps its own width.
  action: { justifySelf: "start" },
  page: {
    display: "grid",
    minWidth: 0,
    padding: `${tokens.spacingVerticalXS} 0`,
    overflowWrap: "anywhere",
  },
  url: { color: tokens.colorNeutralForeground3 },
  time: { whiteSpace: "nowrap" },
  // A long session's visits scroll inside the table, under its sticky header.
  table: { maxHeight: "480px" },
});

const COLUMNS: readonly TableColumn[] = [
  { min: 88 },
  { min: 200, grow: 3 },
  { min: 140, grow: 1 },
  { min: 124 },
];
const NARROW_COLUMNS: readonly TableColumn[] = [{ min: 76 }, { min: 136, grow: 1 }, { min: 116 }];

/** `YYYY-MM-DDTHH:mm` wall-clock time for the `after:`/`before:` search terms. */
function localMinute(ms: number, timeZone: string) {
  const p = zonedParts(ms, timeZone);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}`;
}

/** History search for visits that started within the session, widened to whole minutes. */
function sessionQuery(q: string | undefined, start: number, end: number, timeZone: string) {
  const after = localMinute(Math.floor(start / MINUTE) * MINUTE, timeZone);
  const before = localMinute(Math.floor(end / MINUTE) * MINUTE + MINUTE, timeZone);
  return [q, `after:${after}`, `before:${before}`].filter(Boolean).join(" ");
}

export function SessionVisits(props: {
  start: number;
  end: number;
  search: GlobalSearch;
  narrow: boolean;
}) {
  const t = useT(sessionsMessages);
  const { format } = useDisplay();
  const styles = useStyles();
  const tables = useTableStyles();
  const { start, end } = props;
  const query = { q: props.search.q || undefined, from: start, to: end + 1, tz: format.timeZone };
  const visits = useQuery({
    queryKey: ["sessions", "visits", query],
    queryFn: () =>
      unwrap(api.visits.get({ query: { ...query, sort: "time", dir: "asc", limit: VISIT_LIMIT } })),
  });
  const startText = format.dateTime(start);
  const items = visits.data?.items ?? [];
  const virtual = useVirtualTable({
    count: items.length,
    estimateSize: () => (props.narrow ? 72 : 44),
    getItemKey: (i) => items[i]?.id ?? i,
    more: visits.isPending,
    columns: props.narrow ? NARROW_COLUMNS : COLUMNS,
  });

  return (
    <div className={styles.root}>
      <RouterButton
        appearance="subtle"
        size="small"
        icon={<History20Regular />}
        className={styles.action}
        to="/history"
        aria-label={t("sessions.openHistoryLabel", { start: startText })}
        search={(prev) => ({
          ...globalOnly(prev),
          q: sessionQuery(prev.q, start, end, format.timeZone),
        })}
      >
        {t("sessions.openHistory")}
      </RouterButton>
      {visits.isError ? (
        <Text>{t("state.unavailable")}</Text>
      ) : visits.isSuccess && items.length === 0 ? (
        <Text>{t("sessions.noVisits")}</Text>
      ) : (
        <TableScroll ref={virtual.scrollRef} className={styles.table}>
          <Table
            noNativeElements
            size="extra-small"
            aria-label={t("sessions.visitsLabel", { start: startText })}
            {...virtual.tableProps}
          >
            <TableHeader {...virtual.headerProps}>
              <TableRow {...virtual.headerRowProps}>
                <TableHeaderCell>{t("visit.time")}</TableHeaderCell>
                <TableHeaderCell>{t("visit.page")}</TableHeaderCell>
                {!props.narrow && <TableHeaderCell>{t("visit.domain")}</TableHeaderCell>}
                <TableHeaderCell className={tables.numeric}>{t("visit.active")}</TableHeaderCell>
              </TableRow>
            </TableHeader>
            <TableBody {...virtual.bodyProps}>
              {virtual.rows.map((row) => {
                const v = items[row.index];
                if (!v) return null;
                return (
                  <TableRow key={row.key} {...virtual.rowProps(row)}>
                    <TableCell className={styles.time}>{format.time(v.startedAt)}</TableCell>
                    <TableCell>
                      <div className={tables.site}>
                        <SiteIcon host={v.host} src={v.faviconUrl} />
                        <div className={styles.page}>
                          {isWebUrl(v.url) ? (
                            <Link href={v.url} target="_blank" rel="noopener noreferrer">
                              {v.title || v.url}
                            </Link>
                          ) : (
                            <Text>{v.title || v.url}</Text>
                          )}
                          {props.narrow && <Caption1 className={styles.url}>{v.domain}</Caption1>}
                        </div>
                      </div>
                    </TableCell>
                    {!props.narrow && (
                      <TableCell>
                        <div className={tables.stack}>
                          <RouterLink
                            to="/domains/$domain"
                            params={{ domain: v.domain }}
                            search={(prev) => globalOnly(prev)}
                          >
                            {v.domain}
                          </RouterLink>
                        </div>
                      </TableCell>
                    )}
                    <TableCell className={tables.numeric}>{format.duration(v.activeMs)}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
            {visits.isPending && (
              <TableBody>
                <SkeletonRows
                  columns={
                    props.narrow ? ["text", "text", "number"] : ["text", "text", "text", "number"]
                  }
                  rows={4}
                  rowProps={virtual.gridProps}
                />
              </TableBody>
            )}
          </Table>
        </TableScroll>
      )}
      {visits.data?.nextCursor && (
        <Caption1>{t("sessions.moreVisits", { count: VISIT_LIMIT })}</Caption1>
      )}
    </div>
  );
}
