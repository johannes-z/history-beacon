import { Body1, Card, makeStyles, Subtitle2, tokens } from "@fluentui/react-components";
import type { ReactNode } from "react";

export const useSectionStyles = makeStyles({
  heading: { display: "grid", gap: tokens.spacingVerticalXS },
  title: { margin: 0 },
  description: { margin: 0, color: tokens.colorNeutralForeground3 },
  muted: { color: tokens.colorNeutralForeground3 },
  tags: { flexWrap: "wrap", gap: tokens.spacingHorizontalS },
  stack: {
    display: "grid",
    // One column no wider than the card, whatever the min-content width of form rows or messages.
    gridTemplateColumns: "minmax(0, 1fr)",
    gap: tokens.spacingVerticalM,
    justifyItems: "stretch",
  },
  // Top-aligned so labels share a line even when only some fields have a hint below them.
  row: {
    display: "flex",
    flexWrap: "wrap",
    gap: tokens.spacingHorizontalS,
    alignItems: "start",
  },
  stats: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
    gap: tokens.spacingHorizontalM,
  },
  facts: {
    display: "grid",
    gridTemplateColumns: "max-content 1fr",
    columnGap: tokens.spacingHorizontalL,
    rowGap: tokens.spacingVerticalXS,
    margin: 0,
    "& dd": { margin: 0, overflowWrap: "anywhere" },
    "& dt": { color: tokens.colorNeutralForeground3 },
  },
  list: {
    margin: 0,
    paddingInlineStart: tokens.spacingHorizontalXL,
    display: "grid",
    gap: tokens.spacingVerticalXS,
  },
  narrow: { maxWidth: "200px" },
});

export function Section(props: { title: string; description?: string; children: ReactNode }) {
  const styles = useSectionStyles();
  return (
    <Card size="large">
      <div className={styles.heading}>
        <Subtitle2 as="h2" className={styles.title}>
          {props.title}
        </Subtitle2>
        {props.description && (
          <Body1 as="p" className={styles.description}>
            {props.description}
          </Body1>
        )}
      </div>
      {props.children}
    </Card>
  );
}
