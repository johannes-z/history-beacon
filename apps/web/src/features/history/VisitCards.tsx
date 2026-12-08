import {
  Caption1,
  Card,
  Checkbox,
  makeStyles,
  mergeClasses,
  Skeleton,
  SkeletonItem,
  Text,
  tokens,
} from "@fluentui/react-components";
import type { RowSelectionState } from "@tanstack/react-table";
import { useDisplay, useT } from "../../app/display.tsx";
import { widthAt } from "../../components/Skeletons.tsx";
import {
  DetailsButton,
  ExpandButton,
  FilterLink,
  HostCell,
  PageCell,
  timeRange,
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
import type { Visit } from "./queries.ts";
import { useListVirtualizer } from "./useListVirtualizer.ts";

const useStyles = makeStyles({
  scroll: { flex: 1, minHeight: 0, overflowY: "auto" },
  item: {
    position: "absolute",
    top: 0,
    left: 0,
    width: "100%",
    paddingBottom: tokens.spacingVerticalS,
    boxSizing: "border-box",
  },
  // A visit of an expanded group hangs off the group's card.
  nested: {
    paddingInlineStart: tokens.spacingHorizontalL,
    borderInlineStartWidth: tokens.strokeWidthThick,
    borderInlineStartStyle: "solid",
    borderInlineStartColor: tokens.colorBrandStroke2,
    marginInlineStart: tokens.spacingHorizontalL,
    width: `calc(100% - ${tokens.spacingHorizontalL})`,
  },
  placeholder: { paddingBottom: tokens.spacingVerticalS },
  skeleton: { display: "grid", gap: tokens.spacingVerticalS },
  section: { padding: `${tokens.spacingVerticalS} 0` },
  head: { display: "flex", alignItems: "center", gap: tokens.spacingHorizontalXS },
  // Checkbox | content | button: the detail lines start where the title starts.
  layout: {
    display: "grid",
    gridTemplateColumns: "auto minmax(0, 1fr) auto",
    alignItems: "center",
    columnGap: tokens.spacingHorizontalXS,
    rowGap: tokens.spacingVerticalXXS,
  },
  // Details stay in the content column, so the trailing button lines up with the title, not the details.
  meta: {
    gridColumn: "2 / 3",
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: tokens.spacingHorizontalS,
  },
  metaLink: { fontSize: tokens.fontSizeBase200, lineHeight: tokens.lineHeightBase200 },
});

function VisitCard(props: {
  visit: Visit;
  selected: boolean;
  withDate: boolean;
  onToggle: () => void;
}) {
  const t = useT(historyMessages);
  const styles = useStyles();
  const { format } = useDisplay();
  const v = props.visit;
  const title = displayTitle(v);
  return (
    <Card size="small" aria-label={title} id={visitRowId(v.id)}>
      <div className={styles.layout}>
        <Checkbox
          checked={props.selected}
          onChange={props.onToggle}
          aria-label={t("select.row", { title })}
        />
        <PageCell visit={v} showUrl wrap />
        <DetailsButton id={v.id} title={title} />
        <div className={styles.meta}>
          <FilterLink term="domain" value={v.domain} className={styles.metaLink} />
          <Caption1>
            {props.withDate ? format.dateTime(v.startedAt) : format.time(v.startedAt)}
          </Caption1>
        </div>
        <div className={styles.meta}>
          <FilterLink term="device" value={v.deviceName} className={styles.metaLink} />
          <Caption1>
            {t("column.duration")} {format.duration(v.durationMs)} · {t("column.active")}{" "}
            {format.duration(v.activeMs)}
          </Caption1>
        </div>
      </div>
    </Card>
  );
}

function HostCard(props: {
  group: HostGroup;
  expanded: boolean;
  selection: RowSelectionState;
  withDate: boolean;
  onSelect: (ids: number[], selected: boolean) => void;
  onToggle: () => void;
}) {
  const t = useT(historyMessages);
  const styles = useStyles();
  const { format } = useDisplay();
  const s = summarizeGroup(props.group);
  const ids = groupIds(props.group);
  const count = ids.filter((id) => props.selection[String(id)] === true).length;
  const checked = count === ids.length ? true : count > 0 ? "mixed" : false;
  return (
    <Card size="small" aria-label={props.group.host}>
      <div className={styles.layout}>
        <Checkbox
          checked={checked}
          onChange={() => props.onSelect(ids, checked !== true)}
          aria-label={t("hosts.select", { count: ids.length, host: props.group.host })}
        />
        <HostCell group={props.group} />
        <ExpandButton
          group={props.group}
          expanded={props.expanded}
          controls={ids.map(visitRowId).join(" ")}
          onToggle={props.onToggle}
        />
        <div className={styles.meta}>
          <Caption1>{timeRange(s.start, s.end, format, props.withDate)}</Caption1>
          <Caption1>
            {t("column.duration")} {format.duration(s.durationMs)} · {t("column.active")}{" "}
            {format.duration(s.activeMs)}
          </Caption1>
        </div>
      </div>
    </Card>
  );
}

/** A visit card's shape: checkbox and title, then two lines of details. */
function VisitCardSkeleton(props: { index: number; label: string | undefined }) {
  const styles = useStyles();
  return (
    <Card size="small" aria-hidden={props.label === undefined}>
      <Skeleton aria-label={props.label} className={styles.skeleton}>
        <div className={styles.head}>
          <SkeletonItem shape="square" size={20} />
          <SkeletonItem size={16} style={{ width: widthAt(props.index) }} />
        </div>
        <SkeletonItem size={12} style={{ width: widthAt(props.index + 3) }} />
        <SkeletonItem size={12} style={{ width: widthAt(props.index + 5) }} />
      </Skeleton>
    </Card>
  );
}

/** Phone layout: one card per visit or host group instead of table rows. */
export function VisitCards(props: {
  items: ListItem[];
  selection: RowSelectionState;
  onSelect: (ids: number[], selected: boolean) => void;
  onToggleGroup: (key: string) => void;
  /** False where date sections already name the day. */
  withDate: boolean;
  onNearEnd: () => void;
  /** Placeholder cards after the loaded ones, while (more) visits load. */
  placeholders: number;
}) {
  const t = useT(historyMessages);
  const styles = useStyles();
  const { scrollRef, virtualizer } = useListVirtualizer(
    props.items,
    { section: 40, hosts: 100, visit: 150 },
    props.onNearEnd,
  );
  return (
    <div ref={scrollRef} className={styles.scroll} role="list" aria-label={t("list.label")}>
      <div style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
        {virtualizer.getVirtualItems().map((vi) => {
          const item = props.items[vi.index];
          if (!item) return null;
          return (
            <div
              key={vi.key}
              ref={virtualizer.measureElement}
              data-index={vi.index}
              className={mergeClasses(
                styles.item,
                item.kind === "visit" && item.nested && styles.nested,
              )}
              style={{ transform: `translateY(${vi.start}px)` }}
              role="listitem"
            >
              {item.kind === "section" ? (
                <Text weight="semibold" className={styles.section} block>
                  {item.label}
                </Text>
              ) : item.kind === "hosts" ? (
                <HostCard
                  group={item.group}
                  expanded={item.expanded}
                  selection={props.selection}
                  withDate={props.withDate}
                  onSelect={props.onSelect}
                  onToggle={() => props.onToggleGroup(item.key)}
                />
              ) : (
                <VisitCard
                  visit={item.visit}
                  selected={props.selection[item.key] === true}
                  withDate={props.withDate}
                  onToggle={() =>
                    props.onSelect([item.visit.id], props.selection[item.key] !== true)
                  }
                />
              )}
            </div>
          );
        })}
      </div>
      {Array.from({ length: props.placeholders }, (_, i) => (
        <div key={i} className={styles.placeholder} role="listitem">
          <VisitCardSkeleton index={i} label={i === 0 ? t("state.loading") : undefined} />
        </div>
      ))}
    </div>
  );
}
