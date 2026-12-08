import { setKeyValues } from "@hb/shared/search";
import { RouterLink } from "../../components/RouterLink.ts";
import { SiteIcon } from "../../components/SiteIcon.tsx";
import { api, unwrap } from "../../app/api.ts";
import { useT } from "../../app/display.tsx";
import { BarList, BarListSkeleton } from "./BarList.tsx";
import { ChartCard } from "./ChartCard.tsx";
import { dashboardMessages } from "./messages.ts";
import { useMetricValue, type Metric } from "./metric.ts";
import { useStats, useStatsFilter } from "./useStatsFilter.ts";

const LIMIT = 10;

export function TopDomains(props: { metric: Metric }) {
  const t = useT(dashboardMessages);
  const valueOf = useMetricValue(props.metric);
  const { query, historySearch } = useStatsFilter();
  const params = { ...query, by: props.metric, limit: LIMIT };
  const top = useStats("top-domains", params, (p) =>
    unwrap(api.stats["top-domains"].get({ query: p })),
  );
  const { range, from, to } = historySearch(query.q);
  return (
    <ChartCard
      title={t("top.domains")}
      query={top}
      action={
        <RouterLink to="/domains" search={{ q: query.q, range, from, to }}>
          {t("top.allDomains")}
        </RouterLink>
      }
      skeleton={<BarListSkeleton rows={LIMIT} />}
      isEmpty={(d) => d.items.length === 0}
    >
      {(data) => (
        <BarList
          items={data.items.map((row) => ({
            key: row.domain,
            icon: <SiteIcon host={row.domain} src={row.faviconUrl} />,
            label: (
              <RouterLink
                to="/domains/$domain"
                params={{ domain: row.domain }}
                search={{ q: query.q, range, from, to }}
              >
                {row.domain}
              </RouterLink>
            ),
            ...valueOf(row),
          }))}
        />
      )}
    </ChartCard>
  );
}

/** Ranked by host and named by it: page titles (a chat, an inbox) don't name a site. */
export function TopSites(props: { metric: Metric }) {
  const t = useT(dashboardMessages);
  const valueOf = useMetricValue(props.metric);
  const { query, historySearch } = useStatsFilter();
  const params = { ...query, by: props.metric, limit: LIMIT };
  const top = useStats("top-hosts", params, (p) =>
    unwrap(api.stats["top-hosts"].get({ query: p })),
  );
  return (
    <ChartCard
      title={t("top.sites")}
      query={top}
      skeleton={<BarListSkeleton rows={LIMIT} />}
      isEmpty={(d) => d.items.length === 0}
    >
      {(data) => (
        <BarList
          items={data.items.map((row) => ({
            key: row.host,
            icon: <SiteIcon host={row.host} src={row.faviconUrl} />,
            label: (
              <RouterLink
                to="/history"
                search={historySearch(setKeyValues(query.q ?? "", "host", [row.host]))}
                title={t("top.openHistory", { host: row.host })}
              >
                {row.host}
              </RouterLink>
            ),
            ...valueOf(row),
          }))}
        />
      )}
    </ChartCard>
  );
}
