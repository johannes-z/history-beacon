import {
  Badge,
  Card,
  makeStyles,
  mergeClasses,
  Skeleton,
  SkeletonItem,
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
  TableSelectionCell,
  Text,
  tokens,
} from "@fluentui/react-components";
import { isoDay, type Formatter } from "@hb/shared/format";
import type { Translate } from "@hb/shared/i18n";
import type { HistoryColumn } from "@hb/shared/preferences";
import {
  columnVisibilityFeature,
  createColumnHelper,
  rowSelectionFeature,
  tableFeatures,
  useTable,
  type OnChangeFn,
  type RowSelectionState,
} from "@tanstack/react-table";
import { useMemo, type ReactNode } from "react";
import { useDisplay, useT } from "../../app/display.tsx";
import { widthAt } from "../../components/Skeletons.tsx";
import { TableScroll, useVirtualTable } from "../../components/VirtualTable.tsx";
import {
  DetailsButton,
  ExpandButton,
  FilterLink,
  HostCell,
  PageCell,
  PageLink,
  timeRange,
  transitionLabel,
  visitRowId,
} from "./cells.tsx";
import {
  displayTitle,
  groupIds,
  summarizeGroup,
  type HostGroup,
  type ListItem,
} from "./listItems.ts";
import { historyMessages } from "./messages.ts";
import type { ListOrder, Sort, Visit } from "./queries.ts";
import { useNearEnd } from "./useListVirtualizer.ts";

const features = tableFeatures({ rowSelectionFeature, columnVisibilityFeature });
const helper = createColumnHelper<typeof features, Visit>();

/** Columns never shrink below `min`; spare width goes to them by `grow`, and the table scrolls sideways instead of squashing. */
const SIZE: Readonly<Record<string, { min: number; grow: number }>> = {
  time: { min: 120, grow: 0 },
  title: { min: 200, grow: 4 },
  url: { min: 200, grow: 3 },
  domain: { min: 120, grow: 1 },
  duration: { min: 100, grow: 0 },
  active: { min: 100, grow: 0 },
  device: { min: 130, grow: 1 },
  profile: { min: 110, grow: 1 },
  session: { min: 90, grow: 0 },
  transition: { min: 90, grow: 0 },
} satisfies Record<HistoryColumn, { min: number; grow: number }>;
const NUMERIC: ReadonlySet<string> = new Set(["duration", "active", "session"]);
const SELECT_WIDTH = 40;
const EXPAND_WIDTH = 40;
const ACTIONS_WIDTH = 40;

const flexOf = (id: string) => {
  const size = SIZE[id];
  return size ? `${size.grow} 0 ${size.min}px` : undefined;
};

const SORT_OF: Partial<Record<string, Sort>> = {
  time: "time",
  title: "title",
  domain: "domain",
  duration: "duration",
  active: "active",
};

const truncate = {
  minWidth: 0,
  maxWidth: "100%",
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
} as const;

const useStyles = makeStyles({
  card: { flex: 1, minHeight: 0 },
  table: { display: "flex", flexDirection: "column" },
  dateTime: { display: "grid" },
  section: { backgroundColor: tokens.colorNeutralBackground2 },
  // Border-box: the flex bases include the cell padding, so a row is exactly as wide as the table's minWidth.
  cell: { minWidth: 0, overflow: "hidden", boxSizing: "border-box" },
  numeric: { justifyContent: "flex-end", fontVariantNumeric: "tabular-nums" },
  headerButton: { minWidth: 0 },
  text: truncate,
  filterLink: { ...truncate, display: "inline-block", verticalAlign: "bottom" },
  placeholder: { flex: 1 },
  select: { flex: `0 0 ${SELECT_WIDTH}px`, boxSizing: "border-box" },
  expand: { flex: `0 0 ${EXPAND_WIDTH}px`, boxSizing: "border-box", alignSelf: "stretch" },
  // A visit of an expanded group hangs off the group's chevron.
  nest: {
    alignSelf: "stretch",
    marginInlineStart: "11px",
    borderInlineStartWidth: tokens.strokeWidthThick,
    borderInlineStartStyle: "solid",
    borderInlineStartColor: tokens.colorBrandStroke2,
  },
  actions: { flex: `0 0 ${ACTIONS_WIDTH}px`, boxSizing: "border-box" },
});

function buildColumns(
  t: Translate<keyof typeof historyMessages.en>,
  format: Formatter,
  options: { linkClass: string; dateTimeClass: string; withDate: boolean; urlUnderTitle: boolean },
) {
  const column = (id: HistoryColumn, cell: (v: Visit) => ReactNode) =>
    helper.display({ id, header: t(`column.${id}`), cell: ({ row }) => cell(row.original) });
  return [
    // Date over time, like title over URL: the column stays narrow and nothing is cut off.
    column("time", (v) =>
      options.withDate ? (
        <span className={options.dateTimeClass}>
          <span>{format.date(v.startedAt)}</span>
          <span>{format.time(v.startedAt)}</span>
        </span>
      ) : (
        format.time(v.startedAt)
      ),
    ),
    column("title", (v) => <PageCell visit={v} showUrl={options.urlUnderTitle} />),
    column("url", (v) => <PageLink url={v.url}>{v.url}</PageLink>),
    column("domain", (v) => (
      <FilterLink term="domain" value={v.domain} className={options.linkClass} />
    )),
    column("duration", (v) => format.duration(v.durationMs)),
    column("active", (v) => format.duration(v.activeMs)),
    column("device", (v) => (
      <FilterLink term="device" value={v.deviceName} className={options.linkClass} />
    )),
    column("profile", (v) => (
      <FilterLink term="profile" value={v.profileName} className={options.linkClass} />
    )),
    column("session", (v) => (v.sessionId === null ? "—" : format.number(v.sessionId))),
    column("transition", (v) => (
      <Badge appearance="tint" color="subtle">
        {transitionLabel(t, v.transition)}
      </Badge>
    )),
  ];
}

export function VisitTable(props: {
  visits: Visit[];
  items: ListItem[];
  selection: RowSelectionState;
  onSelectionChange: OnChangeFn<RowSelectionState>;
  onSelect: (ids: number[], selected: boolean) => void;
  onToggleGroup: (key: string) => void;
  order: ListOrder;
  onSort: (sort: Sort) => void;
  onNearEnd: () => void;
  /** Rows of placeholders after the loaded ones, while (more) visits load. */
  placeholderRows: number;
}) {
  const t = useT(historyMessages);
  const styles = useStyles();
  const { format, prefs } = useDisplay();
  // Date sections already name the day, so rows and groups show the time only.
  const withDate = props.order.group !== "date";
  const urlUnderTitle = !prefs.columns.includes("url");
  const columns = useMemo(
    () =>
      buildColumns(t, format, {
        linkClass: styles.filterLink,
        dateTimeClass: styles.dateTime,
        withDate,
        urlUnderTitle,
      }),
    [t, format, styles.filterLink, styles.dateTime, withDate, urlUnderTitle],
  );
  const columnVisibility = Object.fromEntries(
    columns.map((c) => [c.id, prefs.columns.some((p) => p === c.id)]),
  );
  const table = useTable({
    features,
    columns,
    data: props.visits,
    getRowId: (v) => String(v.id),
    state: { rowSelection: props.selection, columnVisibility },
    onRowSelectionChange: props.onSelectionChange,
  });
  const virtual = useVirtualTable({
    count: props.items.length,
    estimateSize: (i) => (props.items[i]?.kind === "section" ? 36 : 52),
    getItemKey: (i) => props.items[i]?.key ?? i,
    more: props.placeholderRows > 0,
  });
  useNearEnd(virtual.virtualizer, props.items, props.onNearEnd);
  const rowsById = table.getRowModel().rowsById;
  const allSelected = table.getIsAllRowsSelected();
  const visibleColumns = table.getVisibleLeafColumns();
  const minWidth =
    SELECT_WIDTH +
    EXPAND_WIDTH +
    ACTIONS_WIDTH +
    visibleColumns.reduce((sum, c) => sum + (SIZE[c.id]?.min ?? 0), 0);
  // The host and count go where the page title would be.
  const hostColumn = prefs.columns.includes("title")
    ? "title"
    : prefs.columns.includes("url")
      ? "url"
      : null;
  const cellClass = (id: string) => mergeClasses(styles.cell, NUMERIC.has(id) && styles.numeric);

  const groupCell = (id: string, group: HostGroup): ReactNode => {
    const s = summarizeGroup(group);
    const joined = (values: readonly string[], term: "domain" | "device" | "profile") =>
      values.length === 1 && values[0] !== undefined ? (
        <FilterLink term={term} value={values[0]} className={styles.filterLink} />
      ) : (
        <span className={styles.text} title={values.join(", ")}>
          {values.join(", ")}
        </span>
      );
    if (id === hostColumn) return <HostCell group={group} />;
    switch (id) {
      case "time": {
        const range = timeRange(s.start, s.end, format, withDate);
        if (withDate && isoDay(s.start, format.timeZone) === isoDay(s.end, format.timeZone))
          return (
            <span className={styles.dateTime} title={range}>
              <span>{format.date(s.start)}</span>
              <span className={styles.text}>{timeRange(s.start, s.end, format, false)}</span>
            </span>
          );
        return (
          <span className={styles.text} title={range}>
            {range}
          </span>
        );
      }
      case "domain":
        return joined(s.domains, "domain");
      case "duration":
        return format.duration(s.durationMs);
      case "active":
        return format.duration(s.activeMs);
      case "device":
        return joined(s.devices, "device");
      case "profile":
        return joined(s.profiles, "profile");
      case "session":
        return s.sessions
          .map((session) => (session === null ? "—" : format.number(session)))
          .join(", ");
      case "transition":
        return (
          <span className={styles.text}>
            {s.transitions.map((tr) => transitionLabel(t, tr)).join(", ")}
          </span>
        );
      default:
        return null;
    }
  };

  return (
    <Card size="small" className={styles.card}>
      <TableScroll ref={virtual.scrollRef}>
        <Table
          noNativeElements
          sortable
          aria-label={t("list.label")}
          {...virtual.tableProps}
          className={styles.table}
          style={{ minWidth }}
        >
          <TableHeader {...virtual.headerProps}>
            {table.getHeaderGroups().map((headerGroup) => (
              <TableRow key={headerGroup.id} {...virtual.headerRowProps}>
                <TableSelectionCell
                  className={styles.select}
                  checked={allSelected ? true : table.getIsSomeRowsSelected() ? "mixed" : false}
                  onClick={() => table.toggleAllRowsSelected(!allSelected)}
                  checkboxIndicator={{ "aria-label": t("select.all") }}
                />
                <TableHeaderCell className={styles.expand} sortable={false} />
                {headerGroup.headers.map((header) => {
                  const sort = SORT_OF[header.column.id];
                  const active = sort !== undefined && sort === props.order.sort;
                  return (
                    <TableHeaderCell
                      key={header.id}
                      className={cellClass(header.column.id)}
                      button={{ className: styles.headerButton }}
                      style={{ flex: flexOf(header.column.id) }}
                      sortable={sort !== undefined}
                      sortDirection={
                        active
                          ? props.order.dir === "asc"
                            ? "ascending"
                            : "descending"
                          : undefined
                      }
                      onClick={sort ? () => props.onSort(sort) : undefined}
                    >
                      <span className={styles.text}>
                        <table.FlexRender header={header} />
                      </span>
                    </TableHeaderCell>
                  );
                })}
                <TableHeaderCell
                  className={styles.actions}
                  sortable={false}
                  aria-label={t("row.details")}
                />
              </TableRow>
            ))}
          </TableHeader>
          <TableBody {...virtual.bodyProps}>
            {virtual.rows.map((vi) => {
              const item = props.items[vi.index];
              if (!item) return null;
              const rowProps = virtual.rowProps(vi);
              if (item.kind === "section") {
                return (
                  <TableRow
                    key={vi.key}
                    {...rowProps}
                    className={mergeClasses(rowProps.className, styles.section)}
                  >
                    <TableCell>
                      <Text weight="semibold">{item.label}</Text>
                    </TableCell>
                  </TableRow>
                );
              }
              if (item.kind === "hosts") {
                const ids = groupIds(item.group);
                const count = ids.filter((id) => props.selection[String(id)] === true).length;
                const checked = count === ids.length ? true : count > 0 ? "mixed" : false;
                return (
                  <TableRow
                    key={vi.key}
                    {...rowProps}
                    aria-selected={checked === true}
                    appearance={checked === true ? "brand" : "none"}
                  >
                    <TableSelectionCell
                      className={styles.select}
                      checked={checked}
                      onClick={() => props.onSelect(ids, checked !== true)}
                      checkboxIndicator={{
                        "aria-label": t("hosts.select", {
                          count: ids.length,
                          host: item.group.host,
                        }),
                      }}
                    />
                    <TableCell className={styles.expand}>
                      <ExpandButton
                        group={item.group}
                        expanded={item.expanded}
                        controls={ids.map(visitRowId).join(" ")}
                        onToggle={() => props.onToggleGroup(item.key)}
                      />
                    </TableCell>
                    {visibleColumns.map((column) => (
                      <TableCell
                        key={column.id}
                        className={cellClass(column.id)}
                        style={{ flex: flexOf(column.id) }}
                      >
                        {groupCell(column.id, item.group)}
                      </TableCell>
                    ))}
                    <TableCell className={styles.actions} />
                  </TableRow>
                );
              }
              const row = rowsById[item.key];
              if (!row) return null;
              const selected = row.getIsSelected();
              const title = displayTitle(item.visit);
              return (
                <TableRow
                  key={vi.key}
                  {...rowProps}
                  id={visitRowId(item.visit.id)}
                  aria-selected={selected}
                  appearance={selected ? "brand" : "none"}
                >
                  <TableSelectionCell
                    className={styles.select}
                    checked={selected}
                    onClick={() => row.toggleSelected()}
                    checkboxIndicator={{ "aria-label": t("select.row", { title }) }}
                  />
                  <TableCell className={styles.expand}>
                    {item.nested && <span className={styles.nest} />}
                  </TableCell>
                  {row.getVisibleCells().map((cell) => (
                    <TableCell
                      key={cell.id}
                      className={cellClass(cell.column.id)}
                      style={{ flex: flexOf(cell.column.id) }}
                    >
                      <div className={styles.text}>
                        <table.FlexRender cell={cell} />
                      </div>
                    </TableCell>
                  ))}
                  <TableCell className={styles.actions}>
                    <DetailsButton id={item.visit.id} title={title} />
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
          {props.placeholderRows > 0 && (
            <TableBody>
              {Array.from({ length: props.placeholderRows }, (_, r) => (
                <TableRow
                  key={r}
                  aria-hidden={r > 0}
                  aria-rowindex={r > 0 ? undefined : virtual.rowIndexAfter(0)}
                >
                  <TableSelectionCell className={styles.select} invisible />
                  <TableCell className={styles.expand} />
                  {visibleColumns.map((column, c) => (
                    <TableCell
                      key={column.id}
                      className={styles.cell}
                      style={{ flex: flexOf(column.id) }}
                    >
                      <Skeleton
                        className={styles.placeholder}
                        aria-label={r === 0 && c === 0 ? t("state.loading") : undefined}
                      >
                        <SkeletonItem size={16} style={{ width: widthAt(r + c) }} />
                      </Skeleton>
                    </TableCell>
                  ))}
                  <TableCell className={styles.actions} />
                </TableRow>
              ))}
            </TableBody>
          )}
        </Table>
      </TableScroll>
    </Card>
  );
}
