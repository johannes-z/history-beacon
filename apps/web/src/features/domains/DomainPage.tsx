import {
  Badge,
  Breadcrumb,
  BreadcrumbButton,
  BreadcrumbDivider,
  BreadcrumbItem,
  Caption1,
  Card,
  CardHeader,
  makeStyles,
  mergeClasses,
  MessageBar,
  MessageBarBody,
  Skeleton,
  SkeletonItem,
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
  Text,
  Title3,
  tokens,
} from "@fluentui/react-components";
import { Tag16Regular } from "@fluentui/react-icons/svg/tag";
import { zonedToUtc } from "@hb/shared/format";
import { setKeyValues } from "@hb/shared/search";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { api, ApiError, unwrap } from "../../app/api.ts";
import { useDisplay, useT } from "../../app/display.tsx";
import { StatTile, StatTiles } from "../../components/StatTile.tsx";
import { useTableStyles } from "../../components/table.ts";
import {
  TableScroll,
  useStickyHeader,
  useVirtualTable,
  type TableColumn,
} from "../../components/VirtualTable.tsx";
import { BarChartCard, type BarDatum } from "./ChartCard.tsx";
import { CategoryMenu, useCategoryChoice } from "./CategoryDropdown.tsx";
import { domainsMessages } from "./messages.ts";
import {
  domainQuery,
  TREND_UNITS,
  useCategories,
  useStatsFilter,
  useSummary,
  type StatsFilter,
} from "./queries.ts";
import { SkeletonRows, type SkeletonColumn } from "../../components/Skeletons.tsx";
import { errorCode } from "../../app/shell/PageError.tsx";
import { globalOnly } from "../../app/search.ts";
import { RouterBreadcrumbButton, RouterButton, RouterLink } from "../../components/RouterLink.ts";
import { Segmented } from "../../components/Segmented.tsx";
import { SiteIcon } from "../../components/SiteIcon.tsx";

const STAT_COLUMNS: readonly SkeletonColumn[] = ["text", "number", "number"];

const useStyles = makeStyles({
  page: { display: "grid", gap: tokens.spacingVerticalL, alignContent: "start", minWidth: 0 },
  intro: { display: "grid", gap: tokens.spacingVerticalS },
  header: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: tokens.spacingHorizontalM,
  },
  title: { margin: 0, overflowWrap: "anywhere", minWidth: 0 },
  actions: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
    marginInlineStart: "auto",
  },
  note: { color: tokens.colorNeutralForeground3 },
  grid: {
    display: "grid",
    gap: tokens.spacingHorizontalL,
    gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 420px), 1fr))",
    alignItems: "start",
  },
  column: { display: "grid", gap: tokens.spacingVerticalL, minWidth: 0 },
  card: { minWidth: 0 },
  badgePlaceholder: { width: "96px" },
  // About twelve sites; more scroll inside the table, under its sticky header.
  sites: { maxHeight: "560px" },
  siteCell: { padding: `${tokens.spacingVerticalXS} 0` },
});

const SITE_COLUMNS: readonly TableColumn[] = [{ min: 120, grow: 1 }, { min: 64 }, { min: 124 }];

type TopSite = NonNullable<
  Awaited<ReturnType<(typeof api.stats)["top-hosts"]["get"]>>["data"]
>["items"][number];

/** The domain's hosts, each named by its host and linked to its visits; `sites` is undefined while loading. */
function TopSites(props: { domain: string; sites: readonly TopSite[] | undefined }) {
  const t = useT(domainsMessages);
  const { format } = useDisplay();
  const styles = useStyles();
  const tables = useTableStyles();
  const sites = props.sites ?? [];
  const virtual = useVirtualTable({
    count: sites.length,
    estimateSize: () => 41,
    getItemKey: (i) => sites[i]?.host ?? i,
    more: props.sites === undefined,
    columns: SITE_COLUMNS,
  });
  return (
    <TableScroll ref={virtual.scrollRef} className={styles.sites}>
      <Table
        noNativeElements
        size="small"
        aria-label={t("detail.sitesLabel", { domain: props.domain })}
        {...virtual.tableProps}
      >
        <TableHeader {...virtual.headerProps}>
          <TableRow {...virtual.headerRowProps}>
            <TableHeaderCell>{t("detail.col.site")}</TableHeaderCell>
            <TableHeaderCell className={tables.numeric}>{t("detail.col.visits")}</TableHeaderCell>
            <TableHeaderCell className={tables.numeric}>{t("detail.col.active")}</TableHeaderCell>
          </TableRow>
        </TableHeader>
        <TableBody {...virtual.bodyProps}>
          {virtual.rows.map((row) => {
            const site = sites[row.index];
            if (!site) return null;
            return (
              <TableRow key={row.key} {...virtual.rowProps(row)}>
                <TableCell>
                  <div className={mergeClasses(tables.site, styles.siteCell)}>
                    <SiteIcon host={site.host} src={site.faviconUrl} />
                    <RouterLink
                      to="/history"
                      title={t("detail.siteHistory", { host: site.host })}
                      search={(prev) => ({
                        ...globalOnly(prev),
                        q: setKeyValues(prev.q ?? "", "host", [site.host]),
                      })}
                    >
                      {site.host}
                    </RouterLink>
                  </div>
                </TableCell>
                <TableCell className={tables.numeric}>{format.number(site.visits)}</TableCell>
                <TableCell className={tables.numeric}>{format.duration(site.activeMs)}</TableCell>
              </TableRow>
            );
          })}
        </TableBody>
        {props.sites === undefined && (
          <TableBody>
            <SkeletonRows columns={STAT_COLUMNS} rows={6} rowProps={virtual.gridProps} />
          </TableBody>
        )}
      </Table>
    </TableScroll>
  );
}

function useDomainData(domain: string, filter: StatsFilter, unit: (typeof TREND_UNITS)[number]) {
  const scoped = { ...filter, q: domainQuery(filter.q, domain) };
  // The domain endpoint adds its own domain term, so the user's domain/site terms are dropped first.
  const withoutDomain = setKeyValues(filter.q ?? "", "domain", []) || undefined;
  return {
    detail: useQuery({
      queryKey: ["domains", "detail", domain, filter, unit],
      queryFn: () =>
        unwrap(
          api.stats.domain({ domain }).get({ query: { ...filter, q: withoutDomain, unit } }),
        ).catch((err: unknown) => {
          // A domain without visits is an answer the page shows, not a failure.
          if (err instanceof ApiError && err.status === 404) return null;
          throw err;
        }),
      retry: 2,
    }),
    summary: useSummary(scoped),
    sites: useQuery({
      queryKey: ["domains", "sites", scoped],
      queryFn: () =>
        unwrap(api.stats["top-hosts"].get({ query: { ...scoped, by: "visits", limit: 20 } })),
    }),
    devices: useQuery({
      queryKey: ["domains", "devices", scoped],
      queryFn: () => unwrap(api.stats.devices.get({ query: { ...scoped, by: "device" } })),
    }),
    heatmap: useQuery({
      queryKey: ["domains", "heatmap", scoped],
      queryFn: () => unwrap(api.stats.heatmap.get({ query: scoped })),
    }),
  };
}

export function DomainPage() {
  const t = useT(domainsMessages);
  const { format } = useDisplay();
  const styles = useStyles();
  const tables = useTableStyles();
  const stickyHeader = useStickyHeader();
  const { domain } = useParams({ from: "/domains/$domain" });
  const search = useSearch({ from: "/domains/$domain" });
  const navigate = useNavigate({ from: "/domains/$domain" });
  const unit = search.unit ?? "day";
  const filter = useStatsFilter(search);
  const {
    detail: detailQuery,
    summary,
    sites,
    devices,
    heatmap,
  } = useDomainData(domain, filter, unit);
  const categories = useCategories();
  const categoryList = categories.data?.categories ?? [];
  const category = useCategoryChoice(
    domain,
    detailQuery.data && categories.data ? detailQuery.data.category : undefined,
    categoryList,
  );

  const notFound = detailQuery.data === null;

  const trend: BarDatum[] = (detailQuery.data?.trend.items ?? []).map((b) => {
    const time = format.duration(b.activeMs);
    return {
      label: format.date(b.start),
      value: b.activeMs / 60_000,
      valueText: time,
      calloutText: t("detail.trend.callout", { time, count: b.visits }),
    };
  });
  const visitsByHour = new Array<number>(24).fill(0);
  for (const cell of heatmap.data?.visits ?? []) {
    visitsByHour[cell.hour] = (visitsByHour[cell.hour] ?? 0) + cell.visits;
  }
  // A fixed day without DST changes, only used to label hours in the user's clock format.
  const hourLabel = (h: number) => format.time(zonedToUtc(2026, 1, 15, h, 0, format.timeZone));
  const hours: BarDatum[] = visitsByHour.map((count, h) => ({
    label: hourLabel(h),
    value: count,
    valueText: format.number(count),
    calloutText: t("detail.hours.callout", { count }),
    onSelect: () =>
      void navigate({
        to: "/history",
        search: (prev) => ({
          ...globalOnly(prev),
          q: setKeyValues(domainQuery(prev.q, domain), "hour", [String(h)]),
        }),
      }),
  }));
  const categoryPending =
    category.selected === undefined && (detailQuery.isPending || categories.isPending);

  return (
    <section className={styles.page} aria-labelledby="domain-title">
      <div className={styles.intro}>
        <Breadcrumb aria-label={t("detail.breadcrumb")}>
          <BreadcrumbItem>
            <RouterBreadcrumbButton
              to="/domains"
              search={(prev) => ({ ...globalOnly(prev), unit: search.unit })}
            >
              {t("domains.title")}
            </RouterBreadcrumbButton>
          </BreadcrumbItem>
          <BreadcrumbDivider />
          <BreadcrumbItem>
            <BreadcrumbButton current>{domain}</BreadcrumbButton>
          </BreadcrumbItem>
        </Breadcrumb>
        <header className={styles.header}>
          <SiteIcon host={domain} src={detailQuery.data?.faviconUrl ?? null} size={40} />
          <Title3 as="h1" id="domain-title" className={styles.title}>
            {domain}
          </Title3>
          {category.selected !== undefined && (
            <Badge appearance="tint" color="informative" icon={<Tag16Regular />}>
              {category.selected?.name ?? t("category.none")}
            </Badge>
          )}
          {categoryPending && (
            <Skeleton aria-hidden>
              <SkeletonItem size={20} className={styles.badgePlaceholder} />
            </Skeleton>
          )}
          <div className={styles.actions}>
            <RouterButton
              to="/history"
              search={(prev) => ({ ...globalOnly(prev), q: domainQuery(prev.q, domain) })}
            >
              {t("detail.openHistory")}
            </RouterButton>
            {!notFound && <CategoryMenu choice={category} categories={categoryList} />}
          </div>
        </header>
        <Caption1 className={styles.note}>{t("domains.noDuration")}</Caption1>
      </div>
      {category.assign.error && (
        <MessageBar intent="error">
          <MessageBarBody>
            {t("category.saveError", { code: errorCode(category.assign.error) })}
          </MessageBarBody>
        </MessageBar>
      )}
      {notFound && (
        <MessageBar intent="info">
          <MessageBarBody>{t("detail.notFound", { domain })}</MessageBarBody>
        </MessageBar>
      )}
      {!notFound && (
        <>
          <StatTiles columns={5}>
            <StatTile
              label={t("detail.kpi.visits")}
              value={summary.data && format.number(summary.data.visits)}
            />
            <StatTile
              label={t("detail.kpi.active")}
              value={summary.data && format.duration(summary.data.activeMs)}
            />
            <StatTile
              label={t("detail.kpi.foreground")}
              value={summary.data && format.duration(summary.data.foregroundMs)}
            />
            <StatTile
              label={t("detail.kpi.pages")}
              value={summary.data && format.number(summary.data.uniqueUrls)}
            />
            <StatTile
              label={t("detail.kpi.avgActive")}
              value={summary.data && format.duration(summary.data.avgVisitActiveMs)}
            />
          </StatTiles>
          <StatTiles columns={5}>
            <StatTile
              label={t("detail.kpi.firstVisit")}
              value={
                detailQuery.data
                  ? detailQuery.data.firstVisit === null
                    ? "—"
                    : format.dateTime(detailQuery.data.firstVisit)
                  : undefined
              }
              small
              footer={t("detail.kpi.allTime")}
            />
            <StatTile
              label={t("detail.kpi.lastVisit")}
              value={
                detailQuery.data
                  ? detailQuery.data.lastVisit === null
                    ? "—"
                    : format.dateTime(detailQuery.data.lastVisit)
                  : undefined
              }
              small
              footer={t("detail.kpi.allTime")}
            />
          </StatTiles>
          {!detailQuery.isError && (
            <BarChartCard
              title={t("detail.trend")}
              categoryLabel={t("detail.chart.period")}
              valueLabel={t("detail.col.active")}
              data={detailQuery.data ? trend : undefined}
              formatTick={(minutes) => format.duration(minutes * 60_000)}
              action={
                <Segmented
                  aria-label={t("detail.trend.unit")}
                  value={unit}
                  options={TREND_UNITS.map((u) => ({ value: u, label: t(`detail.unit.${u}`) }))}
                  onChange={(next) =>
                    void navigate({ search: (prev) => ({ ...prev, unit: next }) })
                  }
                />
              }
            />
          )}
          <div className={styles.grid}>
            <Card className={styles.card}>
              <CardHeader
                header={
                  <Text as="h2" weight="semibold" size={400}>
                    {t("detail.topSites")}
                  </Text>
                }
              />
              {sites.isError ? null : <TopSites domain={domain} sites={sites.data?.items} />}
            </Card>
            <div className={styles.column}>
              <Card className={styles.card}>
                <CardHeader
                  header={
                    <Text as="h2" weight="semibold" size={400}>
                      {t("detail.devices")}
                    </Text>
                  }
                />
                {devices.isError ? null : (
                  <TableScroll>
                    <Table
                      size="small"
                      className={tables.table}
                      aria-label={t("detail.devicesLabel", { domain })}
                    >
                      <TableHeader {...stickyHeader}>
                        <TableRow>
                          <TableHeaderCell>{t("detail.col.device")}</TableHeaderCell>
                          <TableHeaderCell className={tables.numeric}>
                            {t("detail.col.visits")}
                          </TableHeaderCell>
                          <TableHeaderCell className={tables.numeric}>
                            {t("detail.col.active")}
                          </TableHeaderCell>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {devices.isPending && <SkeletonRows columns={STAT_COLUMNS} rows={3} />}
                        {(devices.data?.items ?? []).map((d) => (
                          <TableRow key={d.key}>
                            <TableCell>{d.label}</TableCell>
                            <TableCell className={tables.numeric}>
                              {format.number(d.visits)}
                            </TableCell>
                            <TableCell className={tables.numeric}>
                              {format.duration(d.activeMs)}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </TableScroll>
                )}
              </Card>
              {!heatmap.isError && (
                <BarChartCard
                  title={t("detail.hours")}
                  categoryLabel={t("detail.chart.hour")}
                  valueLabel={t("detail.col.visits")}
                  data={heatmap.data && hours}
                  formatTick={(n) => format.number(n)}
                />
              )}
            </div>
          </div>
        </>
      )}
    </section>
  );
}
