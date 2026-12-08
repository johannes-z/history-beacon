import { makeStyles, tokens } from "@fluentui/react-components";

/** Card, heading and row styles shared by the history and the other devices' tabs. */
export const useListStyles = makeStyles({
  // Not a Card: Card clips its overflow, which would stop the heading from sticking.
  card: {
    backgroundColor: tokens.colorNeutralBackground1,
    borderRadius: tokens.borderRadiusMedium,
    boxShadow: tokens.shadow4,
  },
  heading: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "baseline",
    columnGap: tokens.spacingHorizontalS,
    position: "sticky",
    top: 0,
    // Above the rows' raised controls scrolling under it.
    zIndex: 2,
    margin: 0,
    padding: `${tokens.spacingVerticalMNudge} ${tokens.spacingHorizontalL}`,
    backgroundColor: tokens.colorNeutralBackground2,
    borderBottom: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
    borderRadius: `${tokens.borderRadiusMedium} ${tokens.borderRadiusMedium} 0 0`,
  },
  list: { listStyle: "none", margin: 0, padding: 0 },
  row: {
    borderBottom: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke3}`,
    ":last-child": {
      borderBottom: "none",
      borderRadius: `0 0 ${tokens.borderRadiusMedium} ${tokens.borderRadiusMedium}`,
    },
  },
  item: {
    position: "relative",
    display: "grid",
    gridTemplateColumns: "4.5em 20px minmax(0, 1fr) auto",
    alignItems: "center",
    columnGap: tokens.spacingHorizontalM,
    padding: `${tokens.spacingVerticalSNudge} ${tokens.spacingHorizontalS} ${tokens.spacingVerticalSNudge} ${tokens.spacingHorizontalL}`,
    ":hover": { backgroundColor: tokens.colorNeutralBackground1Hover },
  },
  // The row's main control covers the whole (positioned) row, so a click anywhere on it acts as one on the control.
  stretched: {
    "::after": { content: '""', position: "absolute", top: 0, right: 0, bottom: 0, left: 0 },
  },
  // Other controls of the row stay clickable above the stretched one.
  raised: { position: "relative", zIndex: 1 },
  favicon: { justifySelf: "center" },
  text: {
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
  },
  title: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    maxWidth: "100%",
  },
  muted: { color: tokens.colorNeutralForeground3 },
  empty: {
    margin: 0,
    padding: tokens.spacingVerticalXXL,
    textAlign: "center",
    color: tokens.colorNeutralForeground3,
  },
});

/** Served by Chromium for extensions with the "favicon" permission. */
export function faviconUrl(pageUrl: string): string {
  const url = new URL(chrome.runtime.getURL("/_favicon/"));
  url.searchParams.set("pageUrl", pageUrl);
  url.searchParams.set("size", "16");
  return url.toString();
}
