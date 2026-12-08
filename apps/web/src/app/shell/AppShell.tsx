import {
  Avatar,
  Button,
  Hamburger,
  makeStyles,
  mergeClasses,
  Menu,
  MenuGroup,
  MenuGroupHeader,
  MenuItem,
  MenuItemRadio,
  MenuList,
  MenuPopover,
  MenuTrigger,
  MessageBar,
  MessageBarBody,
  NavDrawer,
  NavDrawerBody,
  NavDrawerHeader,
  NavDivider,
  NavItem,
  SearchBox,
  Skeleton,
  SkeletonItem,
  Subtitle2,
  tokens,
  Tooltip,
} from "@fluentui/react-components";
import {
  DataBarVertical20Filled,
  DataBarVertical20Regular,
} from "@fluentui/react-icons/svg/data-bar-vertical";
import { Globe20Filled, Globe20Regular } from "@fluentui/react-icons/svg/globe";
import { History20Filled, History20Regular } from "@fluentui/react-icons/svg/history";
import { Layer20Filled, Layer20Regular } from "@fluentui/react-icons/svg/layer";
import { Settings20Filled, Settings20Regular } from "@fluentui/react-icons/svg/settings";
import {
  TabDesktopMultiple20Filled,
  TabDesktopMultiple20Regular,
} from "@fluentui/react-icons/svg/tab-desktop-multiple";
import { Timeline20Filled, Timeline20Regular } from "@fluentui/react-icons/svg/timeline";
import { bundleIcon } from "@fluentui/react-icons/utils";
import { THEMES } from "@hb/shared/preferences";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate, useRouterState, useSearch } from "@tanstack/react-router";
import { Fragment, useState, type ReactNode } from "react";
import { api, unwrap } from "../api.ts";
import { useT } from "../display.tsx";
import { useLiveStatus } from "../live/LiveProvider.tsx";
import { shellMessages } from "../messages.ts";
import type { RangeKey } from "../search.ts";
import { useMe, usePreferences, useSavePreferences } from "../session.ts";
import { NavRail } from "./NavRail.tsx";
import { PageError } from "./PageError.tsx";
import { RangePicker } from "./RangePicker.tsx";
import { useCompact, useNarrow } from "./useNarrow.ts";

const NAV = [
  { path: "/history", key: "nav.history", icon: bundleIcon(History20Filled, History20Regular) },
  {
    path: "/tabs",
    key: "nav.tabs",
    icon: bundleIcon(TabDesktopMultiple20Filled, TabDesktopMultiple20Regular),
  },
  {
    path: "/dashboard",
    key: "nav.dashboard",
    icon: bundleIcon(DataBarVertical20Filled, DataBarVertical20Regular),
  },
  { path: "/timeline", key: "nav.timeline", icon: bundleIcon(Timeline20Filled, Timeline20Regular) },
  { path: "/domains", key: "nav.domains", icon: bundleIcon(Globe20Filled, Globe20Regular) },
  { path: "/sessions", key: "nav.sessions", icon: bundleIcon(Layer20Filled, Layer20Regular) },
  { path: "/settings", key: "nav.settings", icon: bundleIcon(Settings20Filled, Settings20Regular) },
] as const;

/** Pages the search and date range don't apply to: a search from them opens History. */
const UNFILTERED = ["/tabs", "/settings"];

/** Pages without a range in the URL use their own default: all history, otherwise the last 30 days. */
function defaultRange(pathname: string): RangeKey {
  return pathname.startsWith("/history") || pathname === "/" ? "all" : "30d";
}

const useStyles = makeStyles({
  root: { display: "flex", height: "100vh", overflow: "hidden" },
  main: { flex: 1, display: "flex", flexDirection: "column", minWidth: 0 },
  bar: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: tokens.spacingHorizontalM,
    padding: `${tokens.spacingVerticalMNudge} ${tokens.spacingHorizontalXXL}`,
    backgroundColor: tokens.colorNeutralBackground1,
    borderBottom: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
  },
  barNarrow: { padding: `${tokens.spacingVerticalMNudge} ${tokens.spacingHorizontalL}` },
  search: { flex: "1 1 320px" },
  // Pages lay their cards out on the neutral canvas below the white top bar.
  content: {
    flex: 1,
    overflow: "auto",
    padding: `${tokens.spacingVerticalXL} ${tokens.spacingHorizontalXXL} ${tokens.spacingVerticalXXXL}`,
    backgroundColor: tokens.colorNeutralBackground3,
  },
  contentNarrow: { padding: `${tokens.spacingVerticalXL} ${tokens.spacingHorizontalL}` },
  banner: { marginBottom: tokens.spacingVerticalL },
  navHeader: { display: "flex", alignItems: "center", gap: tokens.spacingHorizontalXS },
  grow: { flexGrow: 1 },
  narrowTools: {
    flexBasis: "100%",
    display: "flex",
    flexWrap: "wrap",
    gap: tokens.spacingHorizontalM,
  },
  // Same width as Fluent's inline NavDrawer.
  navPlaceholder: {
    width: "260px",
    flexShrink: 0,
    display: "grid",
    alignContent: "start",
    gap: tokens.spacingVerticalL,
    padding: `56px ${tokens.spacingHorizontalL}`,
    boxSizing: "border-box",
    backgroundColor: tokens.colorNeutralBackground4,
  },
  // Same width as the collapsed NavRail.
  railPlaceholder: { width: "56px", padding: `56px ${tokens.spacingHorizontalM}` },
  brandPlaceholder: { width: "120px" },
  contentPlaceholder: { display: "grid", alignContent: "start", gap: tokens.spacingVerticalM },
  titlePlaceholder: { width: "30%" },
});

function GlobalSearchBox() {
  const t = useT(shellMessages);
  const styles = useStyles();
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const q = useSearch({ strict: false }).q ?? "";
  const [draft, setDraft] = useState(q);
  const [lastQ, setLastQ] = useState(q);
  // The URL is the source of truth: a change there (e.g. a removed filter chip) replaces the draft.
  if (q !== lastQ) {
    setLastQ(q);
    setDraft(q);
  }
  const submit = () => {
    const target = NAV.some((n) => pathname.startsWith(n.path) && !UNFILTERED.includes(n.path))
      ? "."
      : "/history";
    void navigate({ to: target, search: (prev) => ({ ...prev, q: draft.trim() || undefined }) });
  };
  return (
    <SearchBox
      className={styles.search}
      aria-label={t("search.label")}
      placeholder={t("search.placeholder")}
      value={draft}
      onChange={(_, d) => {
        setDraft(d.value);
        if (d.value === "")
          void navigate({ to: ".", search: (prev) => ({ ...prev, q: undefined }) });
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") submit();
      }}
    />
  );
}

function UserMenu() {
  const t = useT(shellMessages);
  const me = useMe();
  const prefs = usePreferences(true);
  const save = useSavePreferences();
  const qc = useQueryClient();
  const logout = async () => {
    const { logoutUrl } = await unwrap(api.auth.logout.post());
    qc.clear();
    location.assign(logoutUrl ?? "/");
  };
  return (
    <Menu
      checkedValues={{ theme: [prefs.data?.theme ?? "system"] }}
      onCheckedValueChange={(_, d) => {
        const theme = THEMES.find((x) => x === d.checkedItems[0]);
        if (theme) save.mutate({ theme });
      }}
    >
      <MenuTrigger disableButtonEnhancement>
        <Tooltip content={me.data?.user.name ?? t("user.menu")} relationship="label">
          <Button
            appearance="transparent"
            shape="circular"
            size="large"
            icon={<Avatar name={me.data?.user.name ?? undefined} color="brand" size={24} />}
          />
        </Tooltip>
      </MenuTrigger>
      <MenuPopover>
        <MenuList>
          {me.data?.authMethod === "sync_code" && (
            <MenuGroupHeader>{t("user.syncCodeSession")}</MenuGroupHeader>
          )}
          <MenuGroup>
            <MenuGroupHeader>{t("user.theme")}</MenuGroupHeader>
            {THEMES.map((theme) => (
              <MenuItemRadio key={theme} name="theme" value={theme}>
                {t(`theme.${theme}`)}
              </MenuItemRadio>
            ))}
          </MenuGroup>
          <MenuItem onClick={() => void logout()}>{t("user.logout")}</MenuItem>
        </MenuList>
      </MenuPopover>
    </Menu>
  );
}

/** The shell's layout with placeholders, shown until the session and preferences are known. */
export function AppShellSkeleton() {
  const t = useT(shellMessages);
  const styles = useStyles();
  const compact = useCompact();
  const narrow = useNarrow();
  return (
    <Skeleton className={styles.root} aria-label={t("state.loading")}>
      {!compact && (
        <div className={styles.navPlaceholder}>
          {NAV.map((n) => (
            <SkeletonItem key={n.path} size={24} />
          ))}
        </div>
      )}
      {compact && !narrow && (
        <div className={mergeClasses(styles.navPlaceholder, styles.railPlaceholder)}>
          {NAV.map((n) => (
            <SkeletonItem key={n.path} size={32} />
          ))}
        </div>
      )}
      <div className={styles.main}>
        <div className={styles.bar}>
          <SkeletonItem size={20} className={styles.brandPlaceholder} />
          <SkeletonItem size={32} className={styles.search} />
        </div>
        <div className={mergeClasses(styles.content, styles.contentPlaceholder)}>
          <SkeletonItem size={32} className={styles.titlePlaceholder} />
          <SkeletonItem size={16} />
          <SkeletonItem size={16} />
          <SkeletonItem size={16} className={styles.titlePlaceholder} />
        </div>
      </div>
    </Skeleton>
  );
}

export function AppShell(props: { children: ReactNode }) {
  const t = useT(shellMessages);
  const styles = useStyles();
  const narrow = useNarrow();
  const compact = useCompact();
  // Below a wide desktop the navigation starts collapsed, leaving the width to tables and charts.
  const [open, setNavOpen] = useState(!compact);
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const selected = NAV.find((n) => pathname.startsWith(n.path))?.path ?? "/history";
  const liveStatus = useLiveStatus();
  const tools = (
    <>
      <GlobalSearchBox />
      {!UNFILTERED.some((p) => pathname.startsWith(p)) && (
        <RangePicker fallback={defaultRange(pathname)} fill={narrow} />
      )}
    </>
  );

  return (
    <div className={styles.root}>
      {/* Collapsed on a wider screen, the drawer gives way to the icon rail at once, so the page never waits on its slide-out. */}
      {narrow || open ? (
        <NavDrawer
          type={narrow ? "overlay" : "inline"}
          // Fluent slides the drawer in on mount; the nav should be in place at first paint and only animate on toggle.
          surfaceMotion={{ children: (Motion, props) => <Motion {...props} appear={false} /> }}
          open={open}
          onOpenChange={(_, d) => setNavOpen(d.open)}
          selectedValue={selected}
          onNavItemSelect={(_, d) => {
            void navigate({
              to: String(d.value),
              search: (prev) => ({ q: prev.q, range: prev.range, from: prev.from, to: prev.to }),
            });
            if (narrow) setNavOpen(false);
          }}
        >
          <NavDrawerHeader>
            <div className={styles.navHeader}>
              <Hamburger aria-label={t("nav.toggle")} onClick={() => setNavOpen(!open)} />
              <Subtitle2>{t("appName")}</Subtitle2>
            </div>
          </NavDrawerHeader>
          <NavDrawerBody>
            {NAV.map((n) => (
              <Fragment key={n.path}>
                {n.path === "/settings" && <NavDivider />}
                <NavItem value={n.path} icon={<n.icon />}>
                  {t(n.key)}
                </NavItem>
              </Fragment>
            ))}
          </NavDrawerBody>
        </NavDrawer>
      ) : (
        <NavRail
          label={t("nav.label")}
          toggleLabel={t("nav.toggle")}
          items={NAV.map((n) => ({
            path: n.path,
            label: t(n.key),
            icon: n.icon,
            separated: n.path === "/settings",
          }))}
          selected={selected}
          onExpand={() => setNavOpen(true)}
        />
      )}
      <div className={styles.main}>
        <header className={mergeClasses(styles.bar, narrow && styles.barNarrow)}>
          {/* The open drawer shows the app name beside its own toggle; the rail has its toggle but no room for the name. */}
          {narrow && <Hamburger aria-label={t("nav.toggle")} onClick={() => setNavOpen(true)} />}
          {(!open || narrow) && (
            <Subtitle2 className={narrow ? styles.grow : undefined}>{t("appName")}</Subtitle2>
          )}
          {!narrow && tools}
          {/* Fluent caps the search box's width; the account menu stays at the bar's end. */}
          {!narrow && <div className={styles.grow} />}
          <UserMenu />
          {/* On a phone the menu stays beside the title; search and range get their own row. */}
          {narrow && <div className={styles.narrowTools}>{tools}</div>}
        </header>
        <main className={mergeClasses(styles.content, narrow && styles.contentNarrow)}>
          {liveStatus === "down" && (
            <MessageBar intent="warning" className={styles.banner}>
              <MessageBarBody>{t("live.down")}</MessageBarBody>
            </MessageBar>
          )}
          <PageError />
          {props.children}
        </main>
      </div>
    </div>
  );
}
