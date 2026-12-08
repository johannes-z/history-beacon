import {
  Body1,
  Button,
  Caption1,
  Card,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  makeStyles,
  mergeClasses,
  MessageBar,
  MessageBarActions,
  MessageBarBody,
  Spinner,
  Text,
  tokens,
} from "@fluentui/react-components";
import { parseSearch } from "@hb/shared/search";
import { literals } from "@hb/shared/telemetry";
import { Type } from "@sinclair/typebox";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { functionalUpdate, type OnChangeFn, type RowSelectionState } from "@tanstack/react-table";
import { useMemo, useState } from "react";
import { useDisplay, useT } from "../../app/display.tsx";
import { resolveRange } from "../../app/search.ts";
import { useSavePreferences } from "../../app/session.ts";
import { errorCode } from "../../app/shell/PageError.tsx";
import { useNarrow, useRoomForPanel } from "../../app/shell/useNarrow.ts";
import { PageHeader } from "../../components/PageHeader.tsx";
import { FilterChips, SearchErrors } from "./FilterBar.tsx";
import { HistoryToolbar } from "./HistoryToolbar.tsx";
import { buildItems } from "./listItems.ts";
import { historyMessages } from "./messages.ts";
import { OpenTabsPanel } from "./OpenTabsPanel.tsx";
import {
  DIRS,
  GROUPS,
  SORTS,
  useDeleteVisits,
  useVisits,
  type DeleteTarget,
  type ListOrder,
  type Sort,
  type VisitFilter,
} from "./queries.ts";
import { VisitCards } from "./VisitCards.tsx";
import { VisitDetailDialog } from "./VisitDetail.tsx";
import { VisitTable } from "./VisitTable.tsx";

/** Route search params of this page, merged with the global ones (q, range, from, to). */
export const historySearch = Type.Object({
  sort: Type.Optional(literals(SORTS)),
  dir: Type.Optional(literals(DIRS)),
  group: Type.Optional(literals(GROUPS)),
  tabs: Type.Optional(Type.Boolean()),
  visit: Type.Optional(Type.Integer({ minimum: 1 })),
});

const TEXT_SORTS: readonly Sort[] = ["title", "domain"];

const useStyles = makeStyles({
  // The list column and, beside it, the open-tabs panel.
  page: { height: "100%", minHeight: 0, display: "flex", gap: tokens.spacingHorizontalXXL },
  column: {
    flex: 1,
    minWidth: 0,
    minHeight: 0,
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalM,
  },
  // Chips follow the title; the count sits at the row's end, as in the deck.
  headerInfo: {
    flex: 1,
    minWidth: 0,
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
  },
  count: { marginInlineStart: "auto", color: tokens.colorNeutralForeground3 },
  list: {
    flex: 1,
    minWidth: 0,
    minHeight: 0,
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalS,
  },
  refreshing: {
    opacity: 0.6,
    transitionProperty: "opacity",
    transitionDuration: tokens.durationNormal,
  },
  muted: { color: tokens.colorNeutralForeground3 },
});

function DeleteDialog(props: {
  target: DeleteTarget | null;
  everything: boolean;
  pending: boolean;
  error: unknown;
  onConfirm: (target: DeleteTarget) => void;
  onCancel: () => void;
}) {
  const t = useT(historyMessages);
  const { target } = props;
  const body =
    target?.kind === "ids"
      ? t("delete.selectedBody", { count: target.ids.length })
      : props.everything
        ? t("delete.everythingBody")
        : t("delete.matchingBody");
  return (
    <Dialog
      open={target !== null}
      modalType="alert"
      onOpenChange={(_, d) => !d.open && props.onCancel()}
    >
      <DialogSurface>
        <DialogBody>
          <DialogTitle>{t("delete.title")}</DialogTitle>
          <DialogContent>
            <Text block>{body}</Text>
            {props.error !== null && (
              <MessageBar intent="error">
                <MessageBarBody>
                  {t("delete.error", { code: errorCode(props.error) })}
                </MessageBarBody>
              </MessageBar>
            )}
          </DialogContent>
          <DialogActions>
            <Button onClick={props.onCancel}>{t("delete.cancel")}</Button>
            <Button
              appearance="primary"
              disabled={props.pending}
              icon={props.pending ? <Spinner size="tiny" /> : undefined}
              onClick={() => target && props.onConfirm(target)}
            >
              {t("delete.confirm")}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

export function HistoryPage() {
  const t = useT(historyMessages);
  const styles = useStyles();
  const { format } = useDisplay();
  const narrow = useNarrow();
  const roomForPanel = useRoomForPanel();
  const search = useSearch({ from: "/history" });
  const navigate = useNavigate({ from: "/history" });

  // Relative ranges ("last 24 hours") are anchored when the range changes, so scrolling keeps one query key.
  const rangeKey = `${search.range ?? ""}|${search.from ?? ""}|${search.to ?? ""}`;
  const [anchor, setAnchor] = useState({ rangeKey, now: Date.now() });
  if (anchor.rangeKey !== rangeKey) setAnchor({ rangeKey, now: Date.now() });
  const range = resolveRange(search, "all", format.timeZone, anchor.now);
  const filter: VisitFilter = {
    q: search.q ?? "",
    from: range.from,
    to: range.to,
    tz: format.timeZone,
  };
  const order: ListOrder = {
    sort: search.sort ?? "time",
    dir: search.dir ?? "desc",
    group: search.group ?? "none",
  };

  const visits = useVisits(filter, order);
  const remove = useDeleteVisits();
  const saveColumns = useSavePreferences();
  // Stable identities: the table rebuilds its row model and the list re-formats dates whenever these change.
  const loaded = useMemo(() => visits.data?.pages.flatMap((p) => p.items) ?? [], [visits.data]);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const toggleGroup = (key: string) => {
    const next = new Set(expanded);
    if (!next.delete(key)) next.add(key);
    setExpanded(next);
  };
  const items = useMemo(
    () => buildItems(loaded, order.group, format, t, expanded),
    [loaded, order.group, format, t, expanded],
  );

  // A selection belongs to one filter; changing the search or range starts with nothing selected.
  const filterKey = JSON.stringify(filter);
  const [selection, setSelection] = useState<{ key: string; rows: RowSelectionState }>({
    key: filterKey,
    rows: {},
  });
  const rowSelection = selection.key === filterKey ? selection.rows : {};
  const updateSelection: OnChangeFn<RowSelectionState> = (updater) =>
    setSelection({ key: filterKey, rows: functionalUpdate(updater, rowSelection) });
  const selectVisits = (ids: number[], selected: boolean) =>
    updateSelection((rows) => {
      const remove = new Set(ids.map(String));
      const kept = Object.fromEntries(Object.entries(rows).filter(([id]) => !remove.has(id)));
      return selected ? { ...kept, ...Object.fromEntries(ids.map((id) => [id, true])) } : kept;
    });
  const selectedIds = Object.keys(rowSelection).map(Number);

  const [confirm, setConfirm] = useState<DeleteTarget | null>(null);
  const askDelete = (target: DeleteTarget) => {
    remove.reset();
    setConfirm(target);
  };
  const runDelete = (target: DeleteTarget) =>
    remove.mutate(target, {
      onSuccess: () => {
        setConfirm(null);
        setSelection({ key: filterKey, rows: {} });
      },
    });

  const setSearch = (patch: Partial<typeof search>) =>
    void navigate({ search: (prev) => ({ ...prev, ...patch }) });
  const sortBy = (sort: Sort) =>
    setSearch(
      sort === order.sort
        ? { dir: order.dir === "asc" ? "desc" : "asc" }
        : { sort, dir: TEXT_SORTS.includes(sort) ? "asc" : "desc" },
    );
  const loadMore = () => {
    if (visits.hasNextPage && !visits.isFetchingNextPage && !visits.isFetchNextPageError)
      void visits.fetchNextPage();
  };

  // The page's error bar reports the failure and retries; a failed later page keeps the loaded rows.
  const listFailed = visits.isError && !visits.isFetchNextPageError;
  // A full screen of placeholders on the first load, a few more rows while the next page loads.
  const placeholders = (initial: number) =>
    visits.isPending ? initial : visits.isFetchingNextPage ? 3 : 0;

  const setQuery = (q: string) => setSearch({ q: q || undefined });
  const tabsOpen = search.tabs === true;

  return (
    <div className={styles.page}>
      <div className={styles.column}>
        <PageHeader
          title={t("title")}
          actions={
            <div className={styles.headerInfo}>
              <FilterChips q={filter.q} onChange={setQuery} />
              {loaded.length > 0 && (
                <Caption1 role="status" className={styles.count}>
                  {t("state.end", { count: loaded.length })}
                </Caption1>
              )}
            </div>
          }
        />
        <SearchErrors q={filter.q} />
        <HistoryToolbar
          filter={filter}
          onQueryChange={setQuery}
          order={order}
          onOrderChange={setSearch}
          onColumnsChange={narrow ? undefined : (columns) => saveColumns.mutate({ columns })}
          selectedCount={selectedIds.length}
          onDeleteSelected={() => askDelete({ kind: "ids", ids: selectedIds })}
          onDeleteMatching={() => askDelete({ kind: "filter", filter })}
          tabsOpen={tabsOpen}
          onTabsToggle={() => setSearch({ tabs: tabsOpen ? undefined : true })}
          // Action labels fit beside the menus only on a wide desktop without the open-tabs panel.
          compact={!roomForPanel || tabsOpen}
          narrow={narrow}
        />
        {saveColumns.isError && (
          <MessageBar intent="error">
            <MessageBarBody>
              {t("columns.error", { code: errorCode(saveColumns.error) })}
            </MessageBarBody>
          </MessageBar>
        )}
        {remove.isSuccess && confirm === null && (
          <MessageBar intent="success">
            <MessageBarBody>{t("delete.done", { count: remove.data.deleted })}</MessageBarBody>
            <MessageBarActions>
              <Button onClick={() => remove.reset()}>{t("delete.dismiss")}</Button>
            </MessageBarActions>
          </MessageBar>
        )}
        <div className={styles.list}>
          {listFailed ? (
            <Caption1 className={styles.muted}>{t("state.unavailable")}</Caption1>
          ) : visits.isSuccess && loaded.length === 0 ? (
            <Card>
              <Body1>
                {parseSearch(filter.q).errors.length > 0
                  ? t("state.searchSyntax")
                  : t("state.empty")}
              </Body1>
            </Card>
          ) : (
            <div
              className={mergeClasses(styles.list, visits.isPlaceholderData && styles.refreshing)}
              aria-busy={visits.isPending || visits.isPlaceholderData}
            >
              {narrow ? (
                <VisitCards
                  items={items}
                  selection={rowSelection}
                  onSelect={selectVisits}
                  onToggleGroup={toggleGroup}
                  withDate={order.group !== "date"}
                  onNearEnd={loadMore}
                  placeholders={placeholders(4)}
                />
              ) : (
                <VisitTable
                  visits={loaded}
                  items={items}
                  selection={rowSelection}
                  onSelectionChange={updateSelection}
                  onSelect={selectVisits}
                  onToggleGroup={toggleGroup}
                  order={order}
                  onSort={sortBy}
                  onNearEnd={loadMore}
                  placeholderRows={placeholders(12)}
                />
              )}
            </div>
          )}
          {loaded.some((v) => v.durationMs === null || v.activeMs === null) && (
            <Caption1 className={styles.muted}>{t("footnote")}</Caption1>
          )}
        </div>
      </div>
      <OpenTabsPanel open={tabsOpen} onClose={() => setSearch({ tabs: undefined })} />
      <DeleteDialog
        target={confirm}
        everything={filter.q === "" && filter.from === undefined && filter.to === undefined}
        pending={remove.isPending}
        error={remove.error}
        onConfirm={runDelete}
        onCancel={() => setConfirm(null)}
      />
      <VisitDetailDialog id={search.visit} onClose={() => setSearch({ visit: undefined })} />
    </div>
  );
}
