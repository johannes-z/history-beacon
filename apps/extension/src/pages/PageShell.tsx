import { makeStyles, Subtitle1, tokens } from "@fluentui/react-components";
import { History24Filled } from "@fluentui/react-icons/svg/history";
import type { ReactNode } from "react";

const CONTENT_WIDTH = "960px";

const useStyles = makeStyles({
  root: {
    minHeight: "100vh",
    backgroundColor: tokens.colorNeutralBackground3,
  },
  band: {
    backgroundColor: tokens.colorNeutralBackground1,
    borderBottom: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
  },
  header: {
    boxSizing: "border-box",
    maxWidth: CONTENT_WIDTH,
    margin: "0 auto",
    padding: `${tokens.spacingVerticalM} ${tokens.spacingHorizontalXXL}`,
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: tokens.spacingHorizontalM,
    "@media (max-width: 600px)": {
      paddingInline: tokens.spacingHorizontalL,
    },
  },
  brand: { color: tokens.colorBrandForeground1, flexShrink: 0 },
  title: { flexGrow: 1, margin: 0 },
  main: {
    boxSizing: "border-box",
    maxWidth: CONTENT_WIDTH,
    margin: "0 auto",
    padding: `${tokens.spacingVerticalXL} ${tokens.spacingHorizontalXXL}`,
    display: "grid",
    gap: tokens.spacingVerticalL,
    "@media (max-width: 600px)": {
      padding: tokens.spacingHorizontalL,
    },
  },
});

export function PageShell(props: { title: string; header?: ReactNode; children: ReactNode }) {
  const styles = useStyles();
  return (
    <div className={styles.root}>
      <header className={styles.band}>
        <div className={styles.header}>
          <History24Filled aria-hidden className={styles.brand} />
          <Subtitle1 as="h1" className={styles.title}>
            {props.title}
          </Subtitle1>
          {props.header}
        </div>
      </header>
      <main className={styles.main}>{props.children}</main>
    </div>
  );
}
