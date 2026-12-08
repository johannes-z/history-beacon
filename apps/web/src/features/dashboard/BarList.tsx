import {
  makeStyles,
  mergeClasses,
  Skeleton,
  SkeletonItem,
  Text,
  tokens,
} from "@fluentui/react-components";
import type { ReactNode } from "react";
import { useT } from "../../app/display.tsx";
import { shellMessages } from "../../app/messages.ts";
import { SERIES_1 } from "../../components/chart.ts";
import { widthAt } from "../../components/Skeletons.tsx";

const useStyles = makeStyles({
  // Rows share the columns, so bars start and values line up across rows.
  list: {
    listStyleType: "none",
    margin: 0,
    padding: 0,
    display: "grid",
    columnGap: tokens.spacingHorizontalM,
    rowGap: tokens.spacingVerticalS,
    alignItems: "center",
  },
  primaryOnly: { gridTemplateColumns: "minmax(0, 150px) minmax(48px, 1fr) auto" },
  withSecondary: { gridTemplateColumns: "minmax(0, 150px) minmax(48px, 1fr) auto auto" },
  // Host names run longer than labels without icons, and the icon needs room of its own.
  iconsPrimaryOnly: { gridTemplateColumns: "minmax(0, 200px) minmax(48px, 1fr) auto" },
  iconsWithSecondary: { gridTemplateColumns: "minmax(0, 200px) minmax(48px, 1fr) auto auto" },
  row: {
    display: "grid",
    gridColumn: "1 / -1",
    gridTemplateColumns: "subgrid",
    alignItems: "center",
  },
  label: { minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  // Icon | label, within the label column.
  iconLabel: {
    display: "grid",
    gridTemplateColumns: "auto minmax(0, 1fr)",
    alignItems: "center",
    columnGap: tokens.spacingHorizontalS,
    minWidth: 0,
  },
  track: {
    height: "10px",
    backgroundColor: tokens.colorNeutralBackground6,
    borderStartEndRadius: tokens.borderRadiusMedium,
    borderEndEndRadius: tokens.borderRadiusMedium,
  },
  bar: {
    height: "100%",
    backgroundColor: SERIES_1,
    borderStartEndRadius: tokens.borderRadiusMedium,
    borderEndEndRadius: tokens.borderRadiusMedium,
  },
  value: { fontVariantNumeric: "tabular-nums", textAlign: "end" },
  secondary: {
    fontVariantNumeric: "tabular-nums",
    textAlign: "end",
    color: tokens.colorNeutralForeground3,
  },
  valuePlaceholder: { width: "48px" },
});

type BarItem = {
  key: string;
  icon?: ReactNode;
  label: ReactNode;
  value: number;
  display: string;
  secondary?: string;
};

/** Same rows as the list it stands in for: label, a bar shrinking like a ranking, and a value. */
export function BarListSkeleton(props: { rows?: number }) {
  const t = useT(shellMessages);
  const styles = useStyles();
  const rows = props.rows ?? 6;
  return (
    <Skeleton
      aria-label={t("state.loading")}
      className={mergeClasses(styles.list, styles.primaryOnly)}
    >
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className={styles.row}>
          <SkeletonItem size={16} style={{ width: widthAt(i) }} />
          <SkeletonItem size={8} style={{ width: `${100 - (i * 70) / rows}%` }} />
          <SkeletonItem size={16} className={styles.valuePlaceholder} />
        </div>
      ))}
    </Skeleton>
  );
}

export function BarList(props: { items: readonly BarItem[] }) {
  const styles = useStyles();
  const max = Math.max(...props.items.map((i) => i.value), 0);
  const withSecondary = props.items.some((i) => i.secondary !== undefined);
  const withIcons = props.items.some((i) => i.icon !== undefined);
  const columns = withIcons
    ? withSecondary
      ? styles.iconsWithSecondary
      : styles.iconsPrimaryOnly
    : withSecondary
      ? styles.withSecondary
      : styles.primaryOnly;
  return (
    <ul className={mergeClasses(styles.list, columns)}>
      {props.items.map((item) => (
        <li key={item.key} className={styles.row}>
          {item.icon === undefined ? (
            <span className={styles.label}>{item.label}</span>
          ) : (
            <span className={styles.iconLabel}>
              {item.icon}
              <span className={styles.label}>{item.label}</span>
            </span>
          )}
          <div aria-hidden className={styles.track}>
            <div
              className={styles.bar}
              style={{ width: item.value > 0 ? `max(2px, ${(item.value / max) * 100}%)` : 0 }}
            />
          </div>
          <Text className={styles.value}>{item.display}</Text>
          {withSecondary && <Text className={styles.secondary}>{item.secondary}</Text>}
        </li>
      ))}
    </ul>
  );
}
