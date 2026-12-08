import {
  Divider,
  Hamburger,
  makeStyles,
  mergeClasses,
  tokens,
  Tooltip,
} from "@fluentui/react-components";
import type { FluentIcon } from "@fluentui/react-icons";
import { Fragment } from "react";
import { RouterButton } from "../../components/RouterLink.ts";

// Fluent v9 has no collapsed nav: the rail copies NavDrawer's paddings, gaps and 40px items so toggling moves no icon.
const ITEM_SIZE = "40px";
const useStyles = makeStyles({
  rail: {
    display: "flex",
    flexDirection: "column",
    flexShrink: 0,
    width: "56px",
    boxSizing: "border-box",
    backgroundColor: tokens.colorNeutralBackground4,
  },
  header: { paddingInlineStart: "14px", paddingBlock: "5px" },
  list: {
    listStyleType: "none",
    margin: 0,
    padding: `0 0 0 ${tokens.spacingHorizontalMNudge}`,
    display: "flex",
    flexDirection: "column",
    rowGap: tokens.spacingVerticalXXS,
  },
  item: { position: "relative" },
  link: { width: ITEM_SIZE, minWidth: ITEM_SIZE, maxWidth: ITEM_SIZE, height: ITEM_SIZE },
  // The same selection mark as Fluent's NavItem: a 4×20px brand bar 16px before the icon.
  indicator: {
    position: "absolute",
    insetInlineStart: "-6px",
    top: tokens.spacingVerticalMNudge,
    height: "20px",
    width: "4px",
    borderRadius: tokens.borderRadiusCircular,
    backgroundColor: tokens.colorCompoundBrandForeground1,
  },
  selectedIcon: { color: tokens.colorNeutralForeground2BrandSelected },
  separator: { paddingBlock: "4px" },
  divider: { width: ITEM_SIZE, flexGrow: 0 },
});

type RailItem = { path: string; label: string; icon: FluentIcon; separated?: boolean };

/** The collapsed navigation: one icon link per page, its name in a tooltip. */
export function NavRail(props: {
  label: string;
  toggleLabel: string;
  items: readonly RailItem[];
  selected: string;
  onExpand: () => void;
}) {
  const styles = useStyles();
  return (
    <nav className={styles.rail} aria-label={props.label}>
      <div className={styles.header}>
        <Hamburger aria-label={props.toggleLabel} aria-expanded={false} onClick={props.onExpand} />
      </div>
      <ul className={styles.list}>
        {props.items.map((item) => {
          const selected = item.path === props.selected;
          return (
            <Fragment key={item.path}>
              {item.separated && (
                <li aria-hidden className={styles.separator}>
                  <Divider className={styles.divider} />
                </li>
              )}
              <li className={styles.item}>
                {selected && <span className={styles.indicator} />}
                <Tooltip content={item.label} relationship="label" positioning="after">
                  <RouterButton
                    to={item.path}
                    search={(prev) => ({
                      q: prev.q,
                      range: prev.range,
                      from: prev.from,
                      to: prev.to,
                    })}
                    appearance="subtle"
                    className={styles.link}
                    aria-current={selected ? "page" : undefined}
                    icon={
                      <item.icon
                        filled={selected}
                        className={mergeClasses(selected && styles.selectedIcon)}
                      />
                    }
                  />
                </Tooltip>
              </li>
            </Fragment>
          );
        })}
      </ul>
    </nav>
  );
}
