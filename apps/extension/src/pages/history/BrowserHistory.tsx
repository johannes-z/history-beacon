import {
  Body1,
  Button,
  Caption1,
  Link,
  makeStyles,
  mergeClasses,
  MessageBar,
  MessageBarBody,
  Skeleton,
  SkeletonItem,
  Text,
  tokens,
} from "@fluentui/react-components";
import { ArrowUpRegular } from "@fluentui/react-icons/svg/arrow-up";
import { ChevronDownRegular } from "@fluentui/react-icons/svg/chevron-down";
import { ChevronRightRegular } from "@fluentui/react-icons/svg/chevron-right";
import { DismissRegular } from "@fluentui/react-icons/svg/dismiss";
import { hostRuns } from "@hb/shared/hosts";
import { useLiveQuery } from "@tanstack/react-db";
import { useState, useSyncExternalStore } from "react";
import { errorText, usePage } from "../page.tsx";
import {
  createHistoryCollection,
  entriesQuery,
  topHostsQuery,
  type Entry,
  type Filters,
  type Range,
} from "./history.ts";
import { QuickFilters } from "./QuickFilters.tsx";
import { faviconUrl, useListStyles } from "./styles.ts";

const PAGE_SIZE = 200;
const TOP_HOSTS = 6;
const DAY = 86_400_000;

const { collection: history, held } = createHistoryCollection();

const useStyles = makeStyles({
  // A host group's pages hang off its row, as in the web app.
  nested: {
    marginInlineStart: tokens.spacingHorizontalXXL,
    borderInlineStartWidth: tokens.strokeWidthThick,
    borderInlineStartStyle: "solid",
    borderInlineStartColor: tokens.colorBrandStroke2,
    borderTop: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke3}`,
  },
  time: { color: tokens.colorNeutralForeground3, fontVariantNumeric: "tabular-nums" },
  host: { maxWidth: "100%" },
  footer: { justifySelf: "center" },
  // Floats over the list rather than pushing it down when visits arrive.
  heldBar: {
    position: "sticky",
    top: tokens.spacingVerticalS,
    zIndex: 3,
    height: 0,
    // Cancels the page grid's gap, which a zero-height row would still add.
    marginBottom: `calc(-1 * ${tokens.spacingVerticalL})`,
    display: "flex",
    justifyContent: "center",
  },
  heldButton: { boxShadow: tokens.shadow8 },
  // A loaded row is as tall as its title and host lines.
  itemPlaceholder: { minHeight: "48px" },
});

const PLACEHOLDER_WIDTHS = ["70%", "45%", "85%", "55%"];

function EntryRow(props: {
  entry: Entry;
  onFilterHost: (host: string) => void;
  onRemove: (entry: Entry) => void;
}) {
  const { t, format } = usePage();
  const list = useListStyles();
  const styles = useStyles();
  const { entry } = props;
  return (
    <li className={mergeClasses(list.row, list.item)}>
      <Caption1 className={styles.time}>{format.time(entry.time)}</Caption1>
      <img src={faviconUrl(entry.url)} alt="" width={16} height={16} className={list.favicon} />
      <span className={list.text}>
        <Link
          href={entry.url}
          appearance="subtle"
          className={mergeClasses(list.title, list.stretched)}
          title={entry.url}
        >
          {entry.title}
        </Link>
        <Link
          as="button"
          appearance="subtle"
          className={mergeClasses(styles.host, list.raised)}
          onClick={() => props.onFilterHost(entry.host)}
          title={t("history.filterHost", { host: entry.host })}
        >
          <Caption1>{entry.host}</Caption1>
        </Link>
      </span>
      <Button
        appearance="subtle"
        className={list.raised}
        icon={<DismissRegular />}
        aria-label={t("history.remove", { title: entry.title })}
        title={t("history.removeHint")}
        onClick={() => props.onRemove(entry)}
      />
    </li>
  );
}

/** Consecutive pages of one host, collapsed into one row until expanded. */
function HostGroupRow(props: {
  entries: [Entry, ...Entry[]];
  expanded: boolean;
  onToggle: () => void;
  onFilterHost: (host: string) => void;
  onRemove: (entry: Entry) => void;
}) {
  const { t, format } = usePage();
  const list = useListStyles();
  const styles = useStyles();
  const [latest] = props.entries;
  const oldest = props.entries.at(-1) ?? latest;
  const from = format.time(oldest.time);
  const to = format.time(latest.time);
  const vars = { count: props.entries.length, host: latest.host };
  const listId = `host-group-${latest.id}`;
  return (
    <li className={list.row}>
      <div className={list.item}>
        <Caption1 className={styles.time}>{to}</Caption1>
        <img src={faviconUrl(latest.url)} alt="" width={16} height={16} className={list.favicon} />
        <span className={list.text}>
          <Text weight="semibold" className={list.title}>
            {latest.host}
          </Text>
          <Caption1 className={list.muted}>
            {t("history.hostPages", vars)} · {from === to ? to : `${from} – ${to}`}
          </Caption1>
        </span>
        <Button
          appearance="subtle"
          className={list.stretched}
          icon={props.expanded ? <ChevronDownRegular /> : <ChevronRightRegular />}
          aria-expanded={props.expanded}
          aria-controls={props.expanded ? listId : undefined}
          aria-label={t(props.expanded ? "history.collapseHost" : "history.expandHost", vars)}
          onClick={props.onToggle}
        />
      </div>
      {props.expanded && (
        <ul id={listId} className={mergeClasses(list.list, styles.nested)}>
          {props.entries.map((entry) => (
            <EntryRow
              key={entry.id}
              entry={entry}
              onFilterHost={props.onFilterHost}
              onRemove={props.onRemove}
            />
          ))}
        </ul>
      )}
    </li>
  );
}

/** The browser's own history by day, consecutive pages of one host grouped as in the web app. */
export function BrowserHistory(props: { text: string }) {
  const { t, format } = usePage();
  const list = useListStyles();
  const styles = useStyles();
  const [host, setHost] = useState<string | null>(null);
  const [range, setRange] = useState<Range | null>(null);
  const [shown, setShown] = useState({ filters: "", limit: PAGE_SIZE });
  const [removeError, setRemoveError] = useState<unknown>(null);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const heldCount = useSyncExternalStore(held.subscribe, held.count);

  const filters: Filters = { text: props.text, host, range };
  // Each new filter starts again from the first page.
  const filtersKey = JSON.stringify(filters);
  const limit = shown.filters === filtersKey ? shown.limit : PAGE_SIZE;
  // Midnight rather than now, so the queries stay the same from one render to the next.
  const midnight = new Date().setHours(0, 0, 0, 0);
  // Explicit keys: deriving them from the query on every render is too slow while typing.
  // The list asks for one more page than it shows, to tell whether there are more.
  const listing = useLiveQuery({
    queryKey: ["browser-history", filtersKey, midnight, limit],
    query: (q) => entriesQuery(q, history, filters, midnight, limit + 1),
  });
  const top = useLiveQuery({
    queryKey: ["browser-history-hosts", props.text, range, midnight],
    query: (q) => topHostsQuery(q, history, filters, midnight, TOP_HOSTS),
  });
  const loadError = listing.health?.sources.find((source) => source.error)?.error?.cause;
  const error = removeError ?? loadError ?? null;

  // The row leaves the list once the browser reports the removal.
  const remove = (entry: Entry) =>
    void chrome.history.deleteUrl({ url: entry.url }).catch((err: unknown) => setRemoveError(err));

  // Keyed by the group's newest page, which stays first while later pages extend the group.
  const toggle = (key: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  const showHeld = () => {
    held.show();
    window.scrollTo({ top: 0 });
  };

  const today = format.date(Date.now());
  const yesterday = format.date(Date.now() - DAY);
  const dayLabel = (day: string) =>
    day === today ? t("history.today") : day === yesterday ? t("history.yesterday") : day;

  const entries = listing.data.slice(0, limit);
  const days: { day: string; entries: Entry[] }[] = [];
  for (const entry of entries) {
    const day = format.date(entry.time);
    const last = days.at(-1);
    if (last?.day === day) last.entries.push(entry);
    else days.push({ day, entries: [entry] });
  }

  return (
    <>
      <QuickFilters
        range={range}
        onRange={setRange}
        host={host}
        onHost={setHost}
        topHosts={top.data}
      />
      {heldCount > 0 && (
        <div className={styles.heldBar}>
          <Button
            appearance="primary"
            shape="circular"
            icon={<ArrowUpRegular />}
            className={styles.heldButton}
            onClick={showHeld}
          >
            {t("history.showNew", { count: heldCount })}
          </Button>
        </div>
      )}
      {error !== null && (
        <MessageBar intent="error">
          <MessageBarBody>{errorText(t, error)}</MessageBarBody>
        </MessageBar>
      )}
      {entries.length === 0 && !listing.isReady ? (
        error === null && (
          <Skeleton aria-label={t("state.loading")} className={list.card}>
            <div className={list.heading}>
              <SkeletonItem size={16} style={{ width: PLACEHOLDER_WIDTHS[1] }} />
            </div>
            {Array.from({ length: 12 }, (_, i) => (
              <div key={i} className={mergeClasses(list.item, styles.itemPlaceholder)}>
                <SkeletonItem size={12} />
                <SkeletonItem shape="square" size={16} />
                <SkeletonItem size={16} style={{ width: PLACEHOLDER_WIDTHS[i % 4] }} />
                <span />
              </div>
            ))}
          </Skeleton>
        )
      ) : entries.length === 0 ? (
        <Body1 as="p" className={mergeClasses(list.card, list.empty)}>
          {t("history.empty")}
        </Body1>
      ) : (
        <>
          {days.map(({ day, entries }) => (
            <section key={day} aria-label={dayLabel(day)} className={list.card}>
              <Text as="h2" weight="semibold" className={list.heading}>
                {dayLabel(day)}
              </Text>
              <ul className={list.list}>
                {hostRuns(entries).map(([first, ...rest]) =>
                  !first ? null : rest.length === 0 ? (
                    <EntryRow
                      key={first.id}
                      entry={first}
                      onFilterHost={setHost}
                      onRemove={remove}
                    />
                  ) : (
                    <HostGroupRow
                      key={first.id}
                      entries={[first, ...rest]}
                      expanded={expanded.has(first.id)}
                      onToggle={() => toggle(first.id)}
                      onFilterHost={setHost}
                      onRemove={remove}
                    />
                  ),
                )}
              </ul>
            </section>
          ))}
          {listing.data.length > limit && (
            <Button
              className={styles.footer}
              onClick={() => setShown({ filters: filtersKey, limit: limit + PAGE_SIZE })}
            >
              {t("history.more")}
            </Button>
          )}
        </>
      )}
    </>
  );
}
