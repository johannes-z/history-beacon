import {
  Button,
  MessageBar,
  MessageBarBody,
  Spinner,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import { ThemeProvider } from "@hb/shared/theme";
import { Type, type TObject } from "@sinclair/typebox";
import {
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  Outlet,
  redirect,
  useRouterState,
  type ErrorComponentProps,
  type RouteComponent,
} from "@tanstack/react-router";
import { useEffect, type ReactNode } from "react";
import { DashboardPage, dashboardSearch } from "../features/dashboard/DashboardPage.tsx";
import { DomainPage, DomainsPage, domainsSearch } from "../features/domains/DomainsPage.tsx";
import { HistoryPage, historySearch } from "../features/history/HistoryPage.tsx";
import { OpenTabsPage, tabsSearch } from "../features/history/OpenTabsPage.tsx";
import { JoinPage, joinSearch } from "../features/join/JoinPage.tsx";
import { SessionsPage, sessionsSearch } from "../features/sessions/SessionsPage.tsx";
import { SettingsPage, settingsSearch } from "../features/settings/SettingsPage.tsx";
import { TimelinePage, timelineSearch } from "../features/timeline/TimelinePage.tsx";
import { ApiError, loginUrl } from "./api.ts";
import { DisplayProvider, useDisplay, useT } from "./display.tsx";
import { LiveProvider } from "./live/LiveProvider.tsx";
import { shellMessages } from "./messages.ts";
import { GlobalSearch, searchValidator } from "./search.ts";
import { useMe, usePreferences } from "./session.ts";
import { AppShell, AppShellSkeleton } from "./shell/AppShell.tsx";

const useStyles = makeStyles({
  center: {
    padding: tokens.spacingHorizontalXXL,
    display: "grid",
    gap: tokens.spacingVerticalM,
    justifyItems: "start",
  },
});

function Themed(props: { children: ReactNode }) {
  const { prefs, language } = useDisplay();
  return (
    <ThemeProvider preference={prefs.theme} language={language}>
      {props.children}
    </ThemeProvider>
  );
}

function SignedOut(props: { authError: string | null }) {
  const t = useT(shellMessages);
  const styles = useStyles();
  // Without an error from a previous attempt, go straight to the identity provider.
  useEffect(() => {
    if (!props.authError) location.assign(loginUrl());
  }, [props.authError]);
  return (
    <div className={styles.center}>
      {props.authError ? (
        <MessageBar intent="error">
          <MessageBarBody>{t("auth.error", { code: props.authError })}</MessageBarBody>
        </MessageBar>
      ) : (
        <Spinner label={t("state.signedOut")} />
      )}
      <Button appearance="primary" as="a" href={loginUrl()}>
        {t("state.signIn")}
      </Button>
    </div>
  );
}

function Authenticated() {
  const me = useMe();
  const prefs = usePreferences(me.isSuccess);
  const authError = new URLSearchParams(location.search).get("auth_error");
  if (me.error instanceof ApiError && me.error.status === 401) {
    return (
      <DisplayProvider prefs={null}>
        <Themed>
          <SignedOut authError={authError} />
        </Themed>
      </DisplayProvider>
    );
  }
  if (me.error) throw me.error;
  if (!prefs.data) {
    if (prefs.error) throw prefs.error;
    return (
      <DisplayProvider prefs={null}>
        <Themed>
          <AppShellSkeleton />
        </Themed>
      </DisplayProvider>
    );
  }
  return (
    <DisplayProvider prefs={prefs.data}>
      <Themed>
        <LiveProvider>
          <AppShell>
            <Outlet />
          </AppShell>
        </LiveProvider>
      </Themed>
    </DisplayProvider>
  );
}

function Root() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  // /join works without a session: it is how a phone signs in with the sync code.
  if (pathname === "/join") {
    return (
      <DisplayProvider prefs={null}>
        <Themed>
          <Outlet />
        </Themed>
      </DisplayProvider>
    );
  }
  return <Authenticated />;
}

function NotFound() {
  const t = useT(shellMessages);
  const styles = useStyles();
  return (
    <div className={styles.center}>
      <h1>{t("notFound.title")}</h1>
      <Link to="/history">{t("notFound.back")}</Link>
    </div>
  );
}

function ErrorView(props: ErrorComponentProps) {
  const t = useT(shellMessages);
  const styles = useStyles();
  const code =
    props.error instanceof ApiError
      ? props.error.code
      : props.error instanceof Error
        ? props.error.name
        : "error";
  return (
    <div className={styles.center}>
      <MessageBar intent="error">
        <MessageBarBody>{t("state.error", { code })}</MessageBarBody>
      </MessageBar>
      <Button onClick={props.reset}>{t("state.retry")}</Button>
    </div>
  );
}

const rootRoute = createRootRoute({
  component: Root,
  validateSearch: searchValidator(GlobalSearch),
  notFoundComponent: NotFound,
  errorComponent: ErrorView,
});

function page<const P extends string, S extends TObject>(
  path: P,
  component: RouteComponent,
  schema: S,
) {
  return createRoute({
    getParentRoute: () => rootRoute,
    path,
    component,
    validateSearch: searchValidator(Type.Composite([GlobalSearch, schema])),
  });
}

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  beforeLoad: ({ search }) => {
    throw redirect({ to: "/history", search });
  },
});

const routeTree = rootRoute.addChildren([
  indexRoute,
  page("/history", HistoryPage, historySearch),
  page("/tabs", OpenTabsPage, tabsSearch),
  page("/dashboard", DashboardPage, dashboardSearch),
  page("/timeline", TimelinePage, timelineSearch),
  page("/domains", DomainsPage, domainsSearch),
  page("/domains/$domain", DomainPage, domainsSearch),
  page("/sessions", SessionsPage, sessionsSearch),
  page("/settings", SettingsPage, settingsSearch),
  page("/settings/$section", SettingsPage, settingsSearch),
  page("/join", JoinPage, joinSearch),
]);

export const router = createRouter({ routeTree, defaultPreload: "intent" });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
