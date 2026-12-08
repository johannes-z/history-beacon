import { tokens } from "@fluentui/react-components";

// Checked with the dataviz palette validator on the webLightTheme (#ffffff) and webDarkTheme (#292929) surfaces.
export const SERIES_1 = tokens.colorBrandForeground1;
export const SERIES_2 = tokens.colorPaletteDarkOrangeBackground3;
export const SERIES_3 = tokens.colorPaletteGrapeBorderActive;
/** Folds every entity past the named series together, so no fourth hue is ever needed. */
export const SERIES_OTHER = tokens.colorNeutralForeground4;

// The charts' default left margin clips duration ticks such as "1h 36m".
export const CHART_MARGINS = { left: 56 };

/** Bars fill their band with a slim gap, as in the design deck, instead of Fluent's fixed 16px bars. */
export const BAR_LAYOUT = {
  barWidth: "auto",
  maxBarWidth: 48,
  xAxisInnerPadding: 0.15,
  xAxisOuterPadding: 0.05,
} as const;

/** Evenly spaced band labels: Fluent would label every bar of a 30-bar axis. */
export function narrowTicks(labels: readonly string[], max = 5): string[] {
  const step = Math.ceil(labels.length / max);
  return labels.filter((_, i) => i % step === 0);
}
