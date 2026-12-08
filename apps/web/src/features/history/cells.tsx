import {
  Button,
  Caption1,
  Link,
  makeStyles,
  mergeClasses,
  Text,
  tokens,
  Tooltip,
} from "@fluentui/react-components";
import { ChevronDown16Regular } from "@fluentui/react-icons/svg/chevron-down";
import { ChevronRight16Regular } from "@fluentui/react-icons/svg/chevron-right";
import { Info16Regular } from "@fluentui/react-icons/svg/info";
import { isoDay, type Formatter } from "@hb/shared/format";
import type { Translate } from "@hb/shared/i18n";
import { keyValues, setKeyValues } from "@hb/shared/search";
import { TRANSITIONS } from "@hb/shared/telemetry";
import { useNavigate } from "@tanstack/react-router";
import { useDisplay, useT } from "../../app/display.tsx";
import { SiteIcon } from "../../components/SiteIcon.tsx";
import { displayTitle, displayUrl, summarizeGroup, type HostGroup } from "./listItems.ts";
import { historyMessages } from "./messages.ts";
import type { Visit } from "./queries.ts";

const truncate = {
  minWidth: 0,
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
} as const;

const useStyles = makeStyles({
  // Favicon placeholder | title over URL, as the deck's Page column.
  page: {
    display: "grid",
    gridTemplateColumns: "auto minmax(0, 1fr)",
    alignItems: "center",
    columnGap: tokens.spacingHorizontalS,
    minWidth: 0,
  },
  lines: { display: "grid", minWidth: 0 },
  line: { ...truncate, display: "block" },
  wrap: { minWidth: 0, overflowWrap: "anywhere" },
  url: { color: tokens.colorNeutralForeground3 },
});

/** Only http(s) URLs become links, so a stored `javascript:` or `file:` URL can't be opened from here. */
export function isWebUrl(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

/** Narrows a server string to a known enum value, so only known values get a translated label. */
export function oneOf<T extends string>(list: readonly T[], value: string): value is T {
  return list.some((item) => item === value);
}

/** Chrome's transition identifiers stay in the search grammar (`type:form_submit`); the UI shows a label. */
export function transitionLabel(
  t: Translate<keyof typeof historyMessages.en>,
  transition: string,
): string {
  return oneOf(TRANSITIONS, transition) ? t(`transition.${transition}`) : transition;
}

export function PageLink(props: {
  url: string;
  children: string;
  className?: string;
  appearance?: "subtle";
}) {
  const t = useT(historyMessages);
  if (!isWebUrl(props.url)) return <Text className={props.className}>{props.children}</Text>;
  return (
    <Link
      appearance={props.appearance}
      className={props.className}
      href={props.url}
      target="_blank"
      rel="noopener noreferrer"
      title={`${props.url} (${t("row.open")})`}
    >
      {props.children}
    </Link>
  );
}

type FilterKey = "domain" | "device" | "profile";
const FILTER_LABEL = {
  domain: "row.filterDomain",
  device: "row.filterDevice",
  profile: "row.filterProfile",
} as const;

/** Adds `key:value` to the global search (ORed with other values of the same key). */
export function FilterLink(props: { term: FilterKey; value: string; className?: string }) {
  const t = useT(historyMessages);
  const navigate = useNavigate({ from: "/history" });
  const add = () =>
    void navigate({
      search: (prev) => {
        const q = prev.q ?? "";
        const current = keyValues(q, props.term);
        const exists = current.some((v) => v.toLowerCase() === props.value.toLowerCase());
        return { ...prev, q: exists ? q : setKeyValues(q, props.term, [...current, props.value]) };
      },
    });
  return (
    <Tooltip
      content={t(FILTER_LABEL[props.term], { value: props.value })}
      relationship="description"
    >
      <Link as="button" appearance="subtle" className={props.className} onClick={add}>
        {props.value}
      </Link>
    </Tooltip>
  );
}

/** Title over the URL; `wrap` lets both wrap (cards) instead of truncating (table rows). */
export function PageCell(props: { visit: Visit; showUrl: boolean; wrap?: boolean }) {
  const styles = useStyles();
  const { visit } = props;
  const line = props.wrap ? styles.wrap : styles.line;
  return (
    <div className={styles.page}>
      <SiteIcon host={visit.host} src={visit.faviconUrl} />
      <div className={styles.lines}>
        <PageLink url={visit.url} className={line}>
          {displayTitle(visit)}
        </PageLink>
        {props.showUrl && (
          <Caption1 className={mergeClasses(line, styles.url)} title={visit.url}>
            {displayUrl(visit.url)}
          </Caption1>
        )}
      </div>
    </div>
  );
}

/** A host group's name and size, in place of a page title. */
export function HostCell(props: { group: HostGroup }) {
  const t = useT(historyMessages);
  const styles = useStyles();
  return (
    <div className={styles.page}>
      <SiteIcon
        host={props.group.host}
        src={props.group.visits.find((v) => v.faviconUrl !== null)?.faviconUrl ?? null}
      />
      <div className={styles.lines}>
        <Text weight="semibold" className={styles.line}>
          {props.group.host}
        </Text>
        <Caption1 className={mergeClasses(styles.line, styles.url)}>
          {t("hosts.count", { count: props.group.visits.length })}
        </Caption1>
      </div>
    </div>
  );
}

/** First to last visit of a group; the date is left out where a date section already shows it. */
export function timeRange(start: number, end: number, format: Formatter, withDate: boolean) {
  const from = withDate ? format.dateTime(start) : format.time(start);
  const sameDay = isoDay(start, format.timeZone) === isoDay(end, format.timeZone);
  const to = withDate && !sameDay ? format.dateTime(end) : format.time(end);
  return from === to ? from : `${from} – ${to}`;
}

/** Expands or collapses a host group, as the Sessions page does with a session's visits. */
export function ExpandButton(props: {
  group: HostGroup;
  expanded: boolean;
  controls: string;
  onToggle: () => void;
}) {
  const t = useT(historyMessages);
  const { format } = useDisplay();
  const summary = summarizeGroup(props.group);
  const vars = {
    count: props.group.visits.length,
    host: props.group.host,
    range: timeRange(summary.start, summary.end, format, true),
  };
  return (
    <Button
      size="small"
      appearance="subtle"
      icon={props.expanded ? <ChevronDown16Regular /> : <ChevronRight16Regular />}
      aria-expanded={props.expanded}
      aria-controls={props.expanded ? props.controls : undefined}
      aria-label={t(props.expanded ? "hosts.collapse" : "hosts.expand", vars)}
      onClick={props.onToggle}
    />
  );
}

/** Id of a visit's row, which its group's expand button controls. */
export const visitRowId = (id: number) => `visit-row-${id}`;

export function DetailsButton(props: { id: number; title: string }) {
  const t = useT(historyMessages);
  const navigate = useNavigate({ from: "/history" });
  return (
    <Button
      appearance="transparent"
      size="small"
      icon={<Info16Regular />}
      aria-label={`${t("row.details")}: ${props.title}`}
      onClick={() => void navigate({ search: (prev) => ({ ...prev, visit: props.id }) })}
    />
  );
}
