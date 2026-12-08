import {
  makeStyles,
  Menu,
  MenuButton,
  MenuDivider,
  MenuGroup,
  MenuGroupHeader,
  MenuItemCheckbox,
  MenuItemLink,
  MenuItemRadio,
  MenuList,
  MenuPopover,
  MenuTrigger,
  Text,
  ToggleButton,
  Toolbar,
  ToolbarButton,
  ToolbarDivider,
  tokens,
} from "@fluentui/react-components";
import { ArrowDownload20Regular } from "@fluentui/react-icons/svg/arrow-download";
import { ArrowSortDown20Regular } from "@fluentui/react-icons/svg/arrow-sort-down";
import { ArrowSortUp20Regular } from "@fluentui/react-icons/svg/arrow-sort-up";
import { Delete20Regular } from "@fluentui/react-icons/svg/delete";
import { DeleteDismiss20Regular } from "@fluentui/react-icons/svg/delete-dismiss";
import { PanelRight20Regular } from "@fluentui/react-icons/svg/panel-right";
import { TableSettings20Regular } from "@fluentui/react-icons/svg/table-settings";
import { HISTORY_COLUMNS, type HistoryColumn } from "@hb/shared/preferences";
import { exportUrl } from "../../app/api.ts";
import { useDisplay, useT } from "../../app/display.tsx";
import { oneOf } from "./cells.tsx";
import { FilterMenus } from "./FilterBar.tsx";
import { historyMessages } from "./messages.ts";
import { DIRS, GROUPS, SORTS, type ListOrder, type VisitFilter } from "./queries.ts";

const useStyles = makeStyles({
  // The deck's toolbar: one raised strip above the list.
  bar: {
    flexShrink: 0,
    backgroundColor: tokens.colorNeutralBackground1,
    borderRadius: tokens.borderRadiusMedium,
    boxShadow: tokens.shadow4,
  },
  toolbar: { flexWrap: "wrap", rowGap: tokens.spacingVerticalXS },
  selected: { color: tokens.colorNeutralForeground2, paddingInline: tokens.spacingHorizontalXS },
  grow: { flexGrow: 1 },
  // Phones put the actions on their own row instead of wrapping wherever the width runs out.
  break: { flexBasis: "100%" },
});

/** Compact screens show icons only; the label stays as the accessible name and tooltip. */
function labelled(label: string, compact: boolean) {
  return compact ? { "aria-label": label, title: label } : { children: label };
}

function SortMenu(props: { order: ListOrder; onChange: (patch: Partial<ListOrder>) => void }) {
  const t = useT(historyMessages);
  const { order } = props;
  return (
    <Menu
      checkedValues={{ sort: [order.sort], dir: [order.dir] }}
      onCheckedValueChange={(_, d) => {
        const [value = ""] = d.checkedItems;
        if (d.name === "sort" && oneOf(SORTS, value)) props.onChange({ sort: value });
        if (d.name === "dir" && oneOf(DIRS, value)) props.onChange({ dir: value });
      }}
    >
      <MenuTrigger disableButtonEnhancement>
        <MenuButton
          appearance="subtle"
          icon={order.dir === "asc" ? <ArrowSortUp20Regular /> : <ArrowSortDown20Regular />}
          title={t(`dir.${order.dir}`)}
        >
          {t("toolbar.summary", { label: t("sort.label"), value: t(`sort.${order.sort}`) })}
        </MenuButton>
      </MenuTrigger>
      <MenuPopover>
        <MenuList>
          <MenuGroup>
            <MenuGroupHeader>{t("sort.label")}</MenuGroupHeader>
            {SORTS.map((s) => (
              <MenuItemRadio key={s} name="sort" value={s}>
                {t(`sort.${s}`)}
              </MenuItemRadio>
            ))}
          </MenuGroup>
          <MenuDivider />
          <MenuGroup>
            <MenuGroupHeader>{t("dir.label")}</MenuGroupHeader>
            {DIRS.map((dir) => (
              <MenuItemRadio key={dir} name="dir" value={dir}>
                {t(`dir.${dir}`)}
              </MenuItemRadio>
            ))}
          </MenuGroup>
        </MenuList>
      </MenuPopover>
    </Menu>
  );
}

function GroupMenu(props: { order: ListOrder; onChange: (patch: Partial<ListOrder>) => void }) {
  const t = useT(historyMessages);
  const { group } = props.order;
  return (
    <Menu
      checkedValues={{ group: [group] }}
      onCheckedValueChange={(_, d) => {
        const [value = ""] = d.checkedItems;
        if (oneOf(GROUPS, value)) props.onChange({ group: value });
      }}
    >
      <MenuTrigger disableButtonEnhancement>
        <MenuButton appearance="subtle">
          {t("toolbar.summary", {
            label: t("group.label"),
            value: t(group === "none" ? "group.noneShort" : `group.${group}`),
          })}
        </MenuButton>
      </MenuTrigger>
      <MenuPopover>
        <MenuList>
          {GROUPS.map((g) => (
            <MenuItemRadio key={g} name="group" value={g}>
              {t(`group.${g}`)}
            </MenuItemRadio>
          ))}
        </MenuList>
      </MenuPopover>
    </Menu>
  );
}

function ColumnsMenu(props: { onChange: (columns: HistoryColumn[]) => void; compact: boolean }) {
  const t = useT(historyMessages);
  const { prefs } = useDisplay();
  const only = prefs.columns.length === 1 ? prefs.columns[0] : undefined;
  return (
    <Menu
      checkedValues={{ columns: prefs.columns }}
      onCheckedValueChange={(_, d) =>
        props.onChange(HISTORY_COLUMNS.filter((c) => d.checkedItems.includes(c)))
      }
    >
      <MenuTrigger disableButtonEnhancement>
        <ToolbarButton
          icon={<TableSettings20Regular />}
          {...labelled(t("columns.label"), props.compact)}
        />
      </MenuTrigger>
      <MenuPopover>
        <MenuList>
          {HISTORY_COLUMNS.map((c) => (
            // At least one column stays visible.
            <MenuItemCheckbox key={c} name="columns" value={c} disabled={c === only}>
              {t(`column.${c}`)}
            </MenuItemCheckbox>
          ))}
        </MenuList>
      </MenuPopover>
    </Menu>
  );
}

/** Filters and view options, then actions on the selection or search, then the open-tabs toggle. */
export function HistoryToolbar(props: {
  filter: VisitFilter;
  onQueryChange: (q: string) => void;
  order: ListOrder;
  onOrderChange: (patch: Partial<ListOrder>) => void;
  /** Absent in the card layout, which has no columns. */
  onColumnsChange: ((columns: HistoryColumn[]) => void) | undefined;
  selectedCount: number;
  onDeleteSelected: () => void;
  onDeleteMatching: () => void;
  tabsOpen: boolean;
  onTabsToggle: () => void;
  compact: boolean;
  narrow: boolean;
}) {
  const t = useT(historyMessages);
  const styles = useStyles();
  const { order, filter } = props;
  const exportHref = (format: "json" | "csv") =>
    exportUrl("/visits/export", {
      format,
      q: filter.q,
      from: filter.from,
      to: filter.to,
      tz: filter.tz,
    });

  return (
    <div className={styles.bar}>
      <Toolbar aria-label={t("toolbar.label")} className={styles.toolbar}>
        <FilterMenus q={filter.q} onChange={props.onQueryChange} />
        <GroupMenu order={order} onChange={props.onOrderChange} />
        <SortMenu order={order} onChange={props.onOrderChange} />
        {props.onColumnsChange && (
          <ColumnsMenu onChange={props.onColumnsChange} compact={props.compact} />
        )}
        <Menu>
          <MenuTrigger disableButtonEnhancement>
            <ToolbarButton
              icon={<ArrowDownload20Regular />}
              {...labelled(t("export.label"), props.compact)}
            />
          </MenuTrigger>
          <MenuPopover>
            <MenuList>
              <MenuItemLink href={exportHref("json")}>{t("export.json")}</MenuItemLink>
              <MenuItemLink href={exportHref("csv")}>{t("export.csv")}</MenuItemLink>
            </MenuList>
          </MenuPopover>
        </Menu>
        {props.narrow ? <div className={styles.break} /> : <ToolbarDivider />}
        {props.selectedCount > 0 && (
          <Text className={styles.selected}>
            {t("select.count", { count: props.selectedCount })}
          </Text>
        )}
        <ToolbarButton
          icon={<Delete20Regular />}
          disabled={props.selectedCount === 0}
          onClick={props.onDeleteSelected}
          {...labelled(t("delete.selected"), props.compact)}
        />
        <ToolbarButton
          icon={<DeleteDismiss20Regular />}
          onClick={props.onDeleteMatching}
          {...labelled(t("delete.matching"), props.compact)}
        />
        <div className={styles.grow} />
        <ToggleButton
          appearance="subtle"
          icon={<PanelRight20Regular />}
          checked={props.tabsOpen}
          onClick={props.onTabsToggle}
          {...labelled(t("tabs.toggle"), props.compact)}
        />
      </Toolbar>
    </div>
  );
}
