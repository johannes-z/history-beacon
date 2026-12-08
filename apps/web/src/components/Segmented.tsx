import { makeStyles, mergeClasses, tokens, typographyStyles } from "@fluentui/react-components";
import type { KeyboardEvent } from "react";

const STEP: Partial<Record<string, number>> = {
  ArrowRight: 1,
  ArrowDown: 1,
  ArrowLeft: -1,
  ArrowUp: -1,
};

const useStyles = makeStyles({
  group: {
    display: "inline-flex",
    flexWrap: "nowrap",
    border: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke1}`,
    borderRadius: tokens.borderRadiusMedium,
    overflow: "hidden",
    maxWidth: "100%",
  },
  option: {
    ...typographyStyles.body1,
    minHeight: "30px",
    paddingBlock: 0,
    paddingInline: tokens.spacingHorizontalM,
    border: "none",
    borderInlineStartWidth: tokens.strokeWidthThin,
    borderInlineStartStyle: "solid",
    borderInlineStartColor: tokens.colorNeutralStroke1,
    backgroundColor: tokens.colorNeutralBackground1,
    color: tokens.colorNeutralForeground1,
    cursor: "pointer",
    whiteSpace: "nowrap",
    ":first-child": { borderInlineStartStyle: "none" },
    ":hover": { backgroundColor: tokens.colorNeutralBackground1Hover },
    ":active": { backgroundColor: tokens.colorNeutralBackground1Pressed },
    ":focus-visible": {
      outline: `${tokens.strokeWidthThick} solid ${tokens.colorStrokeFocus2}`,
      outlineOffset: `calc(-1 * ${tokens.strokeWidthThick})`,
    },
  },
  checked: {
    ...typographyStyles.body1Strong,
    backgroundColor: tokens.colorBrandBackground2,
    color: tokens.colorBrandForeground2,
    ":hover": { backgroundColor: tokens.colorBrandBackground2Hover },
    ":active": { backgroundColor: tokens.colorBrandBackground2Pressed },
  },
});

/** A single-choice button group; Fluent v9 has no segmented control. */
export function Segmented<T extends string>(props: {
  "aria-label": string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  const styles = useStyles();
  // Radio-group keys: arrows move the choice, as in a native radio group.
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = STEP[e.key];
    if (step === undefined) return;
    e.preventDefault();
    const n = props.options.length;
    const at = props.options.findIndex((o) => o.value === props.value);
    const next = props.options[(at + step + n) % n];
    if (!next) return;
    props.onChange(next.value);
    const buttons = e.currentTarget.querySelectorAll("button");
    buttons[(at + step + n) % n]?.focus();
  };
  return (
    <div
      role="radiogroup"
      aria-label={props["aria-label"]}
      className={styles.group}
      onKeyDown={onKeyDown}
    >
      {props.options.map((o) => {
        const checked = o.value === props.value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={checked ? 0 : -1}
            className={mergeClasses(styles.option, checked && styles.checked)}
            onClick={() => props.onChange(o.value)}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
