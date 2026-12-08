import { fieldClassNames, makeStyles, tokens, type GriffelStyle } from "@fluentui/react-components";
import type { ReactNode } from "react";

const LINE_GAP = tokens.spacingVerticalM;
const field = `.${fieldClassNames.root}`;
const label = `.${fieldClassNames.label}`;
const message = `.${fieldClassNames.validationMessage}`;
const hint = `.${fieldClassNames.hint}`;

// Each cell spans the row's four lines: label, control, validation message, hint.
const cell: GriffelStyle = {
  gridRow: "span 4",
  display: "grid",
  gridTemplateRows: "subgrid",
  alignItems: "start",
  minWidth: 0,
  marginBlockEnd: LINE_GAP,
};

const useStyles = makeStyles({
  row: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 14rem), 1fr))",
    columnGap: tokens.spacingHorizontalL,
    // A row gap would also open between a field's own lines; wrapped cells are spaced by their margin.
    rowGap: 0,
    marginBlockEnd: `calc(-1 * ${LINE_GAP})`,
    // Otherwise its min-content width (every column side by side) widens the card's grid on phones.
    minWidth: 0,
    [`& > ${field}`]: cell,
    [`& > ${field} > ${label}`]: { gridRow: 1 },
    [`& > ${field} > :not(${label}, ${message}, ${hint})`]: { gridRow: 2 },
    [`& > ${field} > ${message}`]: { gridRow: 3 },
    [`& > ${field} > ${hint}`]: { gridRow: 4 },
  },
  actions: cell,
  actionsLine: {
    gridRow: 2,
    alignSelf: "center",
    display: "flex",
    flexWrap: "wrap",
    gap: tokens.spacingHorizontalS,
  },
});

/**
 * One line of an options form on a shared column grid with gutters. Its Fields share their label,
 * control and hint lines (subgrid), so controls line up whatever hints or wrapped labels the others have.
 */
export function FormRow(props: { children: ReactNode }) {
  return <div className={useStyles().row}>{props.children}</div>;
}

/** Buttons or a checkbox of a form row, placed on the control line of its fields. */
export function FormActions(props: { children: ReactNode }) {
  const styles = useStyles();
  return (
    <div className={styles.actions}>
      <div className={styles.actionsLine}>{props.children}</div>
    </div>
  );
}
