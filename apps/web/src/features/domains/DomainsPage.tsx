import {
  Caption1,
  Card,
  makeStyles,
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
  Text,
  tokens,
  Tooltip,
} from "@fluentui/react-components";
import { History20Regular } from "@fluentui/react-icons/svg/history";
import { literals } from "@hb/shared/telemetry";
import { Type } from "@sinclair/typebox";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useDisplay, useT } from "../../app/display.tsx";
import { useNarrow } from "../../app/shell/useNarrow.ts";
import { PageHeader } from "../../components/PageHeader.tsx";
import { useTableStyles } from "../../components/table.ts";
import { TableScroll, useVirtualTable, type TableColumn } from "../../components/VirtualTable.tsx";
import { CategoryDropdown } from "./CategoryDropdown.tsx";
import { domainsMessages } from "./messages.ts";
import {
  domainQuery,
  useCategories,
  useStatsFilter,
  useSummary,
  useTopDomains,
  type Category,
  TREND_UNITS,
  type RankBy,
} from "./queries.ts";
import { SkeletonRows } from "../../components/Skeletons.tsx";
import { globalOnly } from "../../app/search.ts";
import { RouterButton, RouterLink } from "../../components/RouterLink.ts";
import { SiteIcon } from "../../components/SiteIcon.tsx";

export { DomainPage } from "./DomainPage.tsx";

const SORTS = ["domain", "foreground", "active", "visits", "category"] as const;
type SortKey = (typeof SORTS)[number];

/** Route search params of this page, merged with the global ones (q, range, from, to). */
export const domainsSearch = Type.Object({
  sort: Type.Optional(literals(SORTS)),
  dir: Type.Optional(literals(["asc", "desc"])),
  /** Trend interval on the domain detail page. */
  unit: Type.Optional(literals(TREND_UNITS)),
});

const DEFAULT_SORT: SortKey = "active";
const TEXT_SORTS: ReadonlySet<SortKey> = new Set(["domain", "category"]);

const COLUMNS: readonly TableColumn[] = [
  { min: 180, grow: 3 },
  { min: 144, grow: 1 },
  { min: 150, grow: 1 },
  { min: 80 },
  { min: 72 },
  // The category dropdown's minimum width plus the cell padding.
  { min: 200 },
  { min: 80 },
];
// Wide enough for the column labels with a sort arrow.
const NARROW_COLUMNS: readonly TableColumn[] = [{ min: 96, grow: 1 }, { min: 124 }, { min: 68 }];

const useStyles = makeStyles({
  // The page fills <main>; a long list scrolls inside the table, under its sticky header.
  page: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalL,
    height: "100%",
    minWidth: 0,
    minHeight: 0,
  },
  card: { minWidth: 0, minHeight: 0, flex: "0 1 auto" },
  muted: { color: tokens.colorNeutralForeground3 },
});

type Row = {
  domain: string;
  faviconUrl: string | null;
  visits: number;
  activeMs: number | null;
  foregroundMs: number | null;
  category: Category | null | undefined;
};

function compare(a: Row, b: Row, key: SortKey): number {
  switch (key) {
    case "domain":
      return a.domain.localeCompare(b.domain);
    case "category":
      return (a.category?.name ?? "").localeCompare(b.category?.name ?? "");
    case "visits":
      return a.visits - b.visits;
    case "active":
      return (a.activeMs ?? -1) - (b.activeMs ?? -1);
    case "foreground":
      return (a.foregroundMs ?? -1) - (b.foregroundMs ?? -1);
  }
}

export function DomainsPage() {
  const t = useT(domainsMessages);
  const { format } = useDisplay();
  const styles = useStyles();
  const tables = useTableStyles();
  const narrow = useNarrow();
  const navigate = useNavigate({ from: "/domains" });
  const search = useSearch({ from: "/domains" });
  const sort = search.sort ?? DEFAULT_SORT;
  const dir = search.dir ?? (TEXT_SORTS.has(sort) ? "asc" : "desc");
  const by: RankBy = sort === "active" || sort === "foreground" ? "active" : "visits";

  const filter = useStatsFilter(search);
  const top = useTopDomains(filter, by);
  const summary = useSummary(filter);
  const categories = useCategories();
  const categoryList = categories.data?.categories ?? [];
  const byId = new Map(categoryList.map((c) => [c.id, c]));

  const rows: Row[] = (top.data?.items ?? []).map((d) => ({
    domain: d.domain,
    faviconUrl: d.faviconUrl,
    visits: d.visits,
    activeMs: d.activeMs,
    foregroundMs: d.foregroundMs,
    category: categories.isSuccess
      ? d.categoryId === null
        ? null
        : (byId.get(d.categoryId) ?? null)
      : undefined,
  }));
  rows.sort((a, b) => (dir === "asc" ? 1 : -1) * compare(a, b, sort));
  const totalVisits = summary.data?.visits ?? 0;
  const virtual = useVirtualTable({
    count: rows.length,
    estimateSize: () => (narrow ? 35 : 45),
    getItemKey: (i) => rows[i]?.domain ?? i,
    more: top.isPending,
    columns: narrow ? NARROW_COLUMNS : COLUMNS,
  });

  const setSort = (key: SortKey) => {
    const nextDir =
      key === sort ? (dir === "asc" ? "desc" : "asc") : TEXT_SORTS.has(key) ? "asc" : "desc";
    void navigate({ search: (prev) => ({ ...prev, sort: key, dir: nextDir }) });
  };
  const header = (key: SortKey, label: string, numeric = false) => (
    <TableHeaderCell
      className={numeric ? tables.numeric : undefined}
      sortDirection={sort === key ? (dir === "asc" ? "ascending" : "descending") : undefined}
      onClick={() => setSort(key)}
    >
      {label}
    </TableHeaderCell>
  );

  return (
    <section className={styles.page} aria-labelledby="domains-title">
      <PageHeader
        id="domains-title"
        title={t("domains.title")}
        description={`${t("domains.caption")} ${t("domains.noDuration")}`}
      />
      {top.isError ? null : top.isSuccess && rows.length === 0 ? (
        <Card>
          <Text className={styles.muted}>{t("domains.empty")}</Text>
        </Card>
      ) : (
        <Card className={styles.card}>
          <TableScroll ref={virtual.scrollRef}>
            <Table
              noNativeElements
              sortable
              size={narrow ? "small" : "medium"}
              aria-label={t("domains.tableLabel")}
              {...virtual.tableProps}
            >
              <TableHeader {...virtual.headerProps}>
                <TableRow {...virtual.headerRowProps}>
                  {header("domain", t("domains.col.domain"))}
                  {!narrow && header("foreground", t("domains.col.foreground"), true)}
                  {header("active", t("domains.col.active"), true)}
                  {header("visits", t("domains.col.visits"), true)}
                  {!narrow && (
                    <TableHeaderCell className={tables.numeric}>
                      {t("domains.col.share")}
                    </TableHeaderCell>
                  )}
                  {!narrow && header("category", t("domains.col.category"))}
                  {!narrow && <TableHeaderCell>{t("domains.col.actions")}</TableHeaderCell>}
                </TableRow>
              </TableHeader>
              <TableBody {...virtual.bodyProps}>
                {virtual.rows.map((vi) => {
                  const row = rows[vi.index];
                  if (!row) return null;
                  return (
                    <TableRow key={vi.key} {...virtual.rowProps(vi)}>
                      <TableCell>
                        <div className={tables.site}>
                          <SiteIcon host={row.domain} src={row.faviconUrl} />
                          <RouterLink
                            to="/domains/$domain"
                            params={{ domain: row.domain }}
                            search={(prev) => ({ ...globalOnly(prev), unit: search.unit })}
                          >
                            {row.domain}
                          </RouterLink>
                        </div>
                      </TableCell>
                      {!narrow && (
                        <TableCell className={tables.numeric}>
                          {format.duration(row.foregroundMs)}
                        </TableCell>
                      )}
                      <TableCell className={tables.numeric}>
                        {format.duration(row.activeMs)}
                      </TableCell>
                      <TableCell className={tables.numeric}>{format.number(row.visits)}</TableCell>
                      {!narrow && (
                        <TableCell className={tables.numeric}>
                          {totalVisits > 0 ? format.percent(row.visits / totalVisits) : "—"}
                        </TableCell>
                      )}
                      {!narrow && (
                        <TableCell>
                          <CategoryDropdown
                            domain={row.domain}
                            current={row.category}
                            categories={categoryList}
                          />
                        </TableCell>
                      )}
                      {!narrow && (
                        <TableCell>
                          <Tooltip
                            content={t("domains.openHistory", { domain: row.domain })}
                            relationship="label"
                          >
                            <RouterButton
                              appearance="subtle"
                              size="small"
                              icon={<History20Regular />}
                              to="/history"
                              search={(prev) => ({
                                ...globalOnly(prev),
                                q: domainQuery(prev.q, row.domain),
                              })}
                            />
                          </Tooltip>
                        </TableCell>
                      )}
                    </TableRow>
                  );
                })}
              </TableBody>
              {top.isPending && (
                <TableBody>
                  <SkeletonRows
                    columns={
                      narrow
                        ? ["text", "number", "number"]
                        : ["text", "number", "number", "number", "number", "text", "icon"]
                    }
                    rowProps={virtual.gridProps}
                  />
                </TableBody>
              )}
            </Table>
          </TableScroll>
          {rows.length === 100 && (
            <Caption1 className={styles.muted}>
              {t("domains.truncated", { count: 100, measure: t(`domains.measure.${by}`) })}
            </Caption1>
          )}
        </Card>
      )}
    </section>
  );
}
