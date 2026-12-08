import { Caption1, makeStyles, Text, tokens } from "@fluentui/react-components";
import type { ReactNode } from "react";

const useStyles = makeStyles({
  root: {
    display: "grid",
    minWidth: 0,
    padding: `${tokens.spacingVerticalS} ${tokens.spacingHorizontalMNudge}`,
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorNeutralBackground3,
  },
  label: { color: tokens.colorNeutralForeground3 },
  value: { overflowWrap: "anywhere" },
});

// Fluent has no stat tile component.
export function Stat(props: { label: string; children: ReactNode }) {
  const styles = useStyles();
  return (
    <div className={styles.root}>
      <Caption1 className={styles.label}>{props.label}</Caption1>
      <Text size={500} weight="semibold" className={styles.value}>
        {props.children}
      </Text>
    </div>
  );
}
