import {
  CounterBadge,
  InteractionTag,
  InteractionTagPrimary,
  makeStyles,
  Tag,
  TagGroup,
  tokens,
} from "@fluentui/react-components";
import { usePage } from "../page.tsx";
import { RANGES, type Range } from "./history.ts";
import { faviconUrl } from "./styles.ts";

const useStyles = makeStyles({
  bar: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
  },
  group: { flexWrap: "wrap", rowGap: tokens.spacingVerticalXS },
});

const RANGE_LABELS = {
  today: "history.today",
  yesterday: "history.yesterday",
  week: "history.rangeWeek",
  month: "history.rangeMonth",
} as const satisfies Record<Range, string>;

function HostIcon(props: { host: string }) {
  return <img src={faviconUrl(`https://${props.host}/`)} alt="" width={16} height={16} />;
}

/** One-click time ranges and the most visited sites; a chosen site shows as a dismissible tag. */
export function QuickFilters(props: {
  range: Range | null;
  onRange: (range: Range | null) => void;
  host: string | null;
  onHost: (host: string | null) => void;
  topHosts: { host: string; pages: number }[];
}) {
  const { t } = usePage();
  const styles = useStyles();
  const others = props.topHosts.filter((h) => h.host !== props.host);
  return (
    <div role="group" aria-label={t("history.quickFilters")} className={styles.bar}>
      <TagGroup
        size="small"
        aria-label={t("history.range")}
        className={styles.group}
        selectedValues={props.range ? [props.range] : []}
        onTagSelect={(_, d) => {
          const range = RANGES.find((r) => r === d.value) ?? null;
          props.onRange(range === props.range ? null : range);
        }}
      >
        {RANGES.map((range) => (
          <InteractionTag
            key={range}
            value={range}
            shape="circular"
            appearance={range === props.range ? "brand" : "outline"}
          >
            <InteractionTagPrimary>{t(RANGE_LABELS[range])}</InteractionTagPrimary>
          </InteractionTag>
        ))}
      </TagGroup>
      {props.host !== null && (
        <TagGroup size="small" dismissible onDismiss={() => props.onHost(null)}>
          <Tag
            value={props.host}
            shape="circular"
            appearance="brand"
            media={<HostIcon host={props.host} />}
            dismissIcon={{ "aria-label": t("history.clearHost", { host: props.host }) }}
          >
            {props.host}
          </Tag>
        </TagGroup>
      )}
      {others.length > 0 && (
        <TagGroup
          size="small"
          aria-label={t("history.topSites")}
          className={styles.group}
          // The chosen site shows as its own tag, so none of these is ever selected.
          selectedValues={[]}
          onTagSelect={(_, d) => props.onHost(d.value)}
        >
          {others.map(({ host, pages }) => (
            <InteractionTag key={host} value={host} shape="circular" appearance="outline">
              <InteractionTagPrimary
                media={<HostIcon host={host} />}
                title={t("history.filterHost", { host })}
              >
                {host}{" "}
                <CounterBadge count={pages} overflowCount={999} size="small" color="informative" />
              </InteractionTagPrimary>
            </InteractionTag>
          ))}
        </TagGroup>
      )}
    </div>
  );
}
