import {
  FluentProvider,
  makeStaticStyles,
  webDarkTheme,
  webLightTheme,
} from "@fluentui/react-components";
import { useSyncExternalStore, type ReactNode } from "react";
import type { ThemePreference } from "./preferences.ts";

const DARK_QUERY = "(prefers-color-scheme: dark)";

// The provider fills the viewport, so the browser's default body margin would add a page scrollbar.
const useGlobalStyles = makeStaticStyles({ body: { margin: 0 } });

function subscribe(onChange: () => void) {
  const media = matchMedia(DARK_QUERY);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

function useIsDark(preference: ThemePreference): boolean {
  const systemDark = useSyncExternalStore(subscribe, () => matchMedia(DARK_QUERY).matches);
  return preference === "system" ? systemDark : preference === "dark";
}

export function ThemeProvider(props: {
  preference: ThemePreference;
  language: string;
  children: ReactNode;
}) {
  useGlobalStyles();
  const dark = useIsDark(props.preference);
  return (
    <FluentProvider
      theme={dark ? webDarkTheme : webLightTheme}
      lang={props.language}
      style={{ minHeight: "100vh" }}
    >
      {props.children}
    </FluentProvider>
  );
}
