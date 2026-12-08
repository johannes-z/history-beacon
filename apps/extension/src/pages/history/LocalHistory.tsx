import {
  Body1,
  Button,
  Caption1,
  Link,
  makeStyles,
  mergeClasses,
  MessageBar,
  MessageBarBody,
  SearchBox,
  Skeleton,
  SkeletonItem,
  Text,
  tokens,
} from "@fluentui/react-components";
import { DismissRegular } from "@fluentui/react-icons/svg/dismiss";
import { OpenRegular } from "@fluentui/react-icons/svg/open";
import { useDeferredValue, useEffect, useState } from "react";
import { errorText, usePage } from "../page.tsx";
import { PageShell } from "../PageShell.tsx";

const PAGE_SIZE = 200;
const DAY = 86_400_000;

type Entry = {
  id: string;
  url: string;
  title: string;
  host: string;
  time: number;
};
type Listing = { text: string; entries: Entry[]; more: boolean };

const useStyles = makeStyles({
  search: { flex: "1 1 320px", maxWidth: "420px" },
  // Not a Card: Card clips its overflow, which would stop the day heading from sticking.
  day: {
    backgroundColor: tokens.colorNeutralBackground1,
    borderRadius: tokens.borderRadiusMedium,
    boxShadow: tokens.shadow4,
  },
  dayHeading: {
    display: "block",
    position: "sticky",
    top: 0,
    zIndex: 1,
    margin: 0,
    padding: `${tokens.spacingVerticalMNudge} ${tokens.spacingHorizontalL}`,
    backgroundColor: tokens.colorNeutralBackground2,
    borderBottom: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
    borderRadius: `${tokens.borderRadiusMedium} ${tokens.borderRadiusMedium} 0 0`,
  },
  list: { listStyle: "none", margin: 0, padding: 0 },
  item: {
    display: "grid",
    gridTemplateColumns: "4.5em 20px minmax(0, 1fr) auto",
    alignItems: "center",
    columnGap: tokens.spacingHorizontalM,
    padding: `${tokens.spacingVerticalSNudge} ${tokens.spacingHorizontalS} ${tokens.spacingVerticalSNudge} ${tokens.spacingHorizontalL}`,
    borderBottom: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke3}`,
    ":last-child": {
      borderBottom: "none",
      borderRadius: `0 0 ${tokens.borderRadiusMedium} ${tokens.borderRadiusMedium}`,
    },
    ":hover": { backgroundColor: tokens.colorNeutralBackground1Hover },
  },
  time: {
    color: tokens.colorNeutralForeground3,
    fontVariantNumeric: "tabular-nums",
  },
  favicon: { justifySelf: "center" },
  text: {
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
  },
  title: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    maxWidth: "100%",
  },
  host: { maxWidth: "100%" },
  empty: {
    margin: 0,
    padding: tokens.spacingVerticalXXL,
    textAlign: "center",
    color: tokens.colorNeutralForeground3,
  },
  footer: { justifySelf: "center" },
  // A loaded row is as tall as its title and host lines.
  itemPlaceholder: { minHeight: "48px" },
});

const PLACEHOLDER_WIDTHS = ["70%", "45%", "85%", "55%"];

function toEntry(item: chrome.history.HistoryItem): Entry | null {
  if (!item.url || !URL.canParse(item.url) || item.url.startsWith(chrome.runtime.getURL("")))
    return null;
  return {
    id: item.id,
    url: item.url,
    title: item.title || item.url,
    host: new URL(item.url).hostname,
    time: item.lastVisitTime ?? 0,
  };
}

async function search(
  text: string,
  endTime?: number,
): Promise<{ entries: Entry[]; more: boolean }> {
  const items = await chrome.history.search({
    text,
    startTime: 0,
    endTime,
    maxResults: PAGE_SIZE,
  });
  return {
    entries: items.flatMap((i) => toEntry(i) ?? []),
    more: items.length === PAGE_SIZE,
  };
}

/** The browser's own history, shown in place of brave://history (chrome://history). */
export function LocalHistory(props: { webApp: string | null }) {
  const { t, format } = usePage();
  const styles = useStyles();
  const [query, setQuery] = useState("");
  const text = useDeferredValue(query.trim());
  const [listing, setListing] = useState<Listing | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  useEffect(() => {
    let current = true;
    search(text).then(
      (r) => current && setListing({ text, ...r }),
      (err: unknown) => current && setError(err),
    );
    return () => {
      current = false;
    };
  }, [text]);

  const loadMore = (shown: Listing) => {
    const oldest = shown.entries.at(-1)?.time;
    setLoadingMore(true);
    search(shown.text, oldest)
      .then(
        (r) =>
          setListing((l) => {
            if (l?.text !== shown.text) return l;
            const seen = new Set(l.entries.map((e) => e.id));
            return {
              ...l,
              entries: [...l.entries, ...r.entries.filter((e) => !seen.has(e.id))],
              more: r.more,
            };
          }),
        (err: unknown) => setError(err),
      )
      .finally(() => setLoadingMore(false));
  };

  const remove = (entry: Entry) =>
    chrome.history.deleteUrl({ url: entry.url }).then(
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
    <PageShell
      title={t("history.title")}
      header={
        <>
          <SearchBox
            className={styles.search}
            value={query}
            onChange={(_, d) => setQuery(d.value)}
            placeholder={t("history.search")}
            aria-label={t("history.search")}
          />
          {props.webApp ? (
            <Link href={`${props.webApp}/history`}>
              {t("history.openWebApp")} <OpenRegular aria-hidden />
            </Link>
          ) : (
            <Link as="button" onClick={() => void chrome.runtime.openOptionsPage()}>
              {t("popup.connect")}
            </Link>
          )}
        </>
      }
    >
      {error !== null && (
        <MessageBar intent="error">
          <MessageBarBody>{errorText(t, error)}</MessageBarBody>
        </MessageBar>
      )}
      {listing === null ? (
        error === null && (
          <Skeleton aria-label={t("state.loading")} className={styles.day}>
            <div className={styles.dayHeading}>
              <SkeletonItem size={16} style={{ width: PLACEHOLDER_WIDTHS[1] }} />
            </div>
            {Array.from({ length: 12 }, (_, i) => (
              <div key={i} className={mergeClasses(styles.item, styles.itemPlaceholder)}>
                <SkeletonItem size={12} />
                <SkeletonItem shape="square" size={16} />
                <SkeletonItem size={16} style={{ width: PLACEHOLDER_WIDTHS[i % 4] }} />
                <span />
              </div>
            ))}
          </Skeleton>
        )
      ) : listing.entries.length === 0 ? (
        <Body1 as="p" className={mergeClasses(styles.day, styles.empty)}>
          {t("history.empty")}
        </Body1>
      ) : (
        <>
          {days.map(({ day, entries }) => (
            <section key={day} aria-label={dayLabel(day)} aria-busy={stale} className={styles.day}>
              <Text as="h2" weight="semibold" className={styles.dayHeading}>
                {dayLabel(day)}
              </Text>
              <ul className={styles.list}>
                {entries.map((entry) => (
                  <li key={entry.id} className={styles.item}>
                    <Caption1 className={styles.time}>{format.time(entry.time)}</Caption1>
                    <img
                      src={faviconUrl(entry.url)}
                      alt=""
                      width={16}
                      height={16}
                      className={styles.favicon}
                    />
                    <span className={styles.text}>
                      <Link
                        href={entry.url}
                        appearance="subtle"
                        className={styles.title}
                        title={entry.url}
                      >
                        {entry.title}
                      </Link>
                      <Link
                        as="button"
                        appearance="subtle"
                        className={styles.host}
                        onClick={() => setQuery(entry.host)}
                        title={t("history.filterHost", { host: entry.host })}
                      >
                        <Caption1>{entry.host}</Caption1>
                      </Link>
                    </span>
                    <Button
                      appearance="subtle"
                      icon={<DismissRegular />}
                      aria-label={t("history.remove", { title: entry.title })}
                      title={t("history.removeHint")}
                      onClick={() => void remove(entry)}
                    />
                  </li>
                ))}
              </ul>
            </section>
          ))}
          {listing.more && (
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
    </PageShell>
  );
}

/** Served by Chromium for extensions with the "favicon" permission. */
function faviconUrl(pageUrl: string): string {
  const url = new URL(chrome.runtime.getURL("/_favicon/"));
  url.searchParams.set("pageUrl", pageUrl);
  url.searchParams.set("size", "16");
  return url.toString();
}
