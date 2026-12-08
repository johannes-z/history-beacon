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
import { ChevronDownRegular } from "@fluentui/react-icons/svg/chevron-down";
import { ChevronRightRegular } from "@fluentui/react-icons/svg/chevron-right";
import { DismissRegular } from "@fluentui/react-icons/svg/dismiss";
import { hostRuns } from "@hb/shared/hosts";
import { useEffect, useState } from "react";
import { errorText, usePage } from "../page.tsx";
import { searchHistory, type Entry } from "./search.ts";
import { faviconUrl, useListStyles } from "./styles.ts";

const PAGE_SIZE = 200;
const DAY = 86_400_000;

type Listing = { text: string; entries: Entry[]; next: number | null };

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
export function BrowserHistory(props: { text: string; onFilterHost: (host: string) => void }) {
  const { t, format } = usePage();
  const list = useListStyles();
  const styles = useStyles();
  const { text } = props;
  const [listing, setListing] = useState<Listing | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => {
    // Aborted once the text changes: a term without matches reads the whole history.
    const abort = new AbortController();
    searchHistory(text, undefined, PAGE_SIZE, abort.signal).then(
      (r) => !abort.signal.aborted && setListing({ text, ...r }),
      (err: unknown) => !abort.signal.aborted && setError(err),
    );
    return () => abort.abort();
  }, [text]);

  const loadMore = (shown: Listing) => {
    if (shown.next === null) return;
    setLoadingMore(true);
    searchHistory(shown.text, shown.next, PAGE_SIZE)
      .then(
        (r) =>
          setListing((l) =>
            l?.text === shown.text
              ? { ...l, entries: [...l.entries, ...r.entries], next: r.next }
              : l,
          ),
        (err: unknown) => setError(err),
      )
      .finally(() => setLoadingMore(false));
  };

  const remove = (entry: Entry) =>
    void chrome.history.deleteUrl({ url: entry.url }).then(
      () =>
        setListing(
          (l) =>
            l && {
              ...l,
              entries: l.entries.filter((e) => e.url !== entry.url),
            },
        ),
      (err: unknown) => setError(err),
    );

  // Keyed by the group's newest page, which stays first while later pages extend the group.
  const toggle = (key: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  const today = format.date(Date.now());
  const yesterday = format.date(Date.now() - DAY);
  const dayLabel = (day: string) =>
    day === today ? t("history.today") : day === yesterday ? t("history.yesterday") : day;

  const days: { day: string; entries: Entry[] }[] = [];
  for (const entry of listing?.entries ?? []) {
    const day = format.date(entry.time);
    const last = days.at(-1);
    if (last?.day === day) last.entries.push(entry);
    else days.push({ day, entries: [entry] });
  }
  const stale = listing !== null && listing.text !== text;

  return (
    <>
      {error !== null && (
        <MessageBar intent="error">
          <MessageBarBody>{errorText(t, error)}</MessageBarBody>
        </MessageBar>
      )}
      {listing === null ? (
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
      ) : listing.entries.length === 0 ? (
        <Body1 as="p" className={mergeClasses(list.card, list.empty)}>
          {t("history.empty")}
        </Body1>
      ) : (
        <>
          {days.map(({ day, entries }) => (
            <section key={day} aria-label={dayLabel(day)} aria-busy={stale} className={list.card}>
              <Text as="h2" weight="semibold" className={list.heading}>
                {dayLabel(day)}
              </Text>
              <ul className={list.list}>
                {hostRuns(entries).map(([first, ...rest]) =>
                  !first ? null : rest.length === 0 ? (
                    <EntryRow
                      key={first.id}
                      entry={first}
                      onFilterHost={props.onFilterHost}
                      onRemove={remove}
                    />
                  ) : (
                    <HostGroupRow
                      key={first.id}
                      entries={[first, ...rest]}
                      expanded={expanded.has(first.id)}
                      onToggle={() => toggle(first.id)}
                      onFilterHost={props.onFilterHost}
                      onRemove={remove}
                    />
                  ),
                )}
              </ul>
            </section>
          ))}
          {listing.next !== null && (
            <Button
              className={styles.footer}
              disabled={loadingMore}
              onClick={() => loadMore(listing)}
            >
              {t("history.more")}
            </Button>
          )}
        </>
      )}
    </>
  );
}
