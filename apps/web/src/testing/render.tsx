import { FluentProvider, webLightTheme } from "@fluentui/react-components";
import { DEFAULT_PREFERENCES, type Preferences } from "@hb/shared/preferences";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  type RouteComponent,
} from "@tanstack/react-router";
import { render, renderHook } from "@testing-library/react/pure";
import { useState, type ReactNode } from "react";
import { DisplayProvider } from "../app/display.tsx";
import { LiveContext } from "../app/live/context.ts";
import { createLive } from "../app/live/live.ts";

/** Fixed zone and language so formatted dates are deterministic. */
export const TEST_PREFERENCES: Preferences = {
  ...DEFAULT_PREFERENCES,
  language: "en",
  regionFormat: "en-US",
  timeZone: "UTC",
};

function createQueryClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

/** The live channel is never connected in tests: views register what they show, nothing is pushed. */
function Providers(props: { prefs: Preferences; client: QueryClient; children: ReactNode }) {
  const [live] = useState(() => createLive(props.client));
  return (
    <QueryClientProvider client={props.client}>
      <LiveContext value={live}>
        <DisplayProvider prefs={props.prefs}>
          <FluentProvider theme={webLightTheme}>{props.children}</FluentProvider>
        </DisplayProvider>
      </LiveContext>
    </QueryClientProvider>
  );
}

/** Renders inside the app's real providers; `prefs` defaults to TEST_PREFERENCES. */
export function renderWithProviders(ui: ReactNode, options: { prefs?: Preferences } = {}) {
  const client = createQueryClient();
  const result = render(
    <Providers prefs={options.prefs ?? TEST_PREFERENCES} client={client}>
      {ui}
    </Providers>,
  );
  return { ...result, client };
}

export function renderHookWithProviders<T>(hook: () => T, options: { prefs?: Preferences } = {}) {
  const client = createQueryClient();
  const prefs = options.prefs ?? TEST_PREFERENCES;
  const result = renderHook(hook, {
    wrapper: (props: { children: ReactNode }) => (
      <Providers prefs={prefs} client={client}>
        {props.children}
      </Providers>
    ),
  });
  return { ...result, client };
}

/**
 * Renders `component` as the route `path` of an in-memory router starting at `url`,
 * so components read and write real search params; assert on `router.state.location`.
 */
export async function renderRoute(
  component: RouteComponent,
  options: { path: string; url: string; prefs?: Preferences; client?: QueryClient },
) {
  const rootRoute = createRootRoute({ component: Outlet });
  const route = createRoute({ getParentRoute: () => rootRoute, path: options.path, component });
  const router = createRouter({
    routeTree: rootRoute.addChildren([route]),
    history: createMemoryHistory({ initialEntries: [options.url] }),
  });
  await router.load();
  const client = options.client ?? createQueryClient();
  const result = render(
    <Providers prefs={options.prefs ?? TEST_PREFERENCES} client={client}>
      <RouterProvider router={router} />
    </Providers>,
  );
  return { ...result, router, client };
}
