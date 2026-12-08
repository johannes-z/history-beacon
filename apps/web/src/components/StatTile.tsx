import {
  Card,
  makeStyles,
  mergeClasses,
  Skeleton,
  SkeletonItem,
  Text,
  tokens,
} from "@fluentui/react-components";
import type { ReactNode } from "react";

const columns = (n: number) => `repeat(${n}, minmax(0, 1fr))`;

// Rows stay balanced as the container narrows: all columns, then about half, then two.
const useGridStyles = makeStyles({
  5: {
    gridTemplateColumns: columns(2),
    "@container (min-width: 440px)": { gridTemplateColumns: columns(3) },
    "@container (min-width: 760px)": { gridTemplateColumns: columns(5) },
  },
  6: {
    gridTemplateColumns: columns(2),
    "@container (min-width: 440px)": { gridTemplateColumns: columns(3) },
    "@container (min-width: 1200px)": { gridTemplateColumns: columns(6) },
  },
});

const useStyles = makeStyles({
  container: { containerType: "inline-size" },
  tiles: { display: "grid", gap: tokens.spacingHorizontalM },
  // Label, value and notes share rows across the grid, so values line up whatever wraps.
  tile: {
    display: "grid",
    gridRow: "span 3",
    gridTemplateRows: "subgrid",
    rowGap: tokens.spacingVerticalXXS,
  },
  notes: { display: "grid", alignContent: "start", gap: tokens.spacingVerticalXXS },
  label: { alignSelf: "end", color: tokens.colorNeutralForeground2 },
  value: { overflowWrap: "anywhere" },
  line: { height: tokens.lineHeightBase600, display: "flex", alignItems: "center" },
  smallLine: { height: tokens.lineHeightBase400, display: "flex", alignItems: "center" },
  largeLine: { height: tokens.lineHeightHero700, display: "flex", alignItems: "center" },
  placeholder: { width: "60%" },
  footer: { color: tokens.colorNeutralForeground3 },
});

/** A grid of tiles with `columns` per row where the width allows. */
export function StatTiles(props: { columns: 5 | 6; children: ReactNode }) {
  const styles = useStyles();
  const grid = useGridStyles();
  return (
    <div className={styles.container}>
      <div className={mergeClasses(styles.tiles, grid[props.columns])}>{props.children}</div>
    </div>
  );
}

const VALUE = {
  small: { text: 400, line: "smallLine", placeholder: 16 },
  medium: { text: 600, line: "line", placeholder: 24 },
  large: { text: 700, line: "largeLine", placeholder: 28 },
} as const;

/**
 * One key figure in its own card; `small` for long values such as dates, `large` for a page's
 * headline figures; no value yet shows a placeholder.
 */
export function StatTile(props: {
  label: string;
  value: string | undefined;
  small?: boolean;
  large?: boolean;
  footer?: ReactNode;
  hint?: string;
}) {
  const styles = useStyles();
  const size = VALUE[props.small ? "small" : props.large ? "large" : "medium"];
  return (
    <Card className={styles.tile}>
      <Text className={styles.label}>{props.label}</Text>
      {props.value === undefined ? (
        // Same height as the value's line box, so the tile doesn't jump when data arrives.
        <Skeleton aria-label={props.label} className={styles[size.line]}>
          <SkeletonItem size={size.placeholder} className={styles.placeholder} />
        </Skeleton>
      ) : (
        <Text size={size.text} weight="semibold" className={styles.value}>
          {props.value}
        </Text>
      )}
      <div className={styles.notes}>
        {props.footer && (
          <Text size={200} className={styles.footer}>
            {props.footer}
          </Text>
        )}
        {props.hint && (
          <Text size={200} className={styles.footer}>
            {props.hint}
          </Text>
        )}
      </div>
    </Card>
  );
}
