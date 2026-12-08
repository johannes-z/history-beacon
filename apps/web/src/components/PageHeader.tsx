import { Body1, makeStyles, Title3, tokens } from "@fluentui/react-components";
import type { ReactNode } from "react";

const useStyles = makeStyles({
  root: { display: "grid", gap: tokens.spacingVerticalXS },
  row: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: tokens.spacingHorizontalM,
    minHeight: "40px",
  },
  title: { margin: 0, overflowWrap: "anywhere" },
  description: { color: tokens.colorNeutralForeground2 },
});

/** The h1 of a page with its actions on the right and an optional description below. */
export function PageHeader(props: {
  title: ReactNode;
  id?: string;
  actions?: ReactNode;
  description?: ReactNode;
}) {
  const styles = useStyles();
  return (
    <header className={styles.root}>
      <div className={styles.row}>
        <Title3 as="h1" id={props.id} className={styles.title}>
          {props.title}
        </Title3>
        {props.actions}
      </div>
      {props.description && <Body1 className={styles.description}>{props.description}</Body1>}
    </header>
  );
}
