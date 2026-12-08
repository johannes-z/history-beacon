import { useSyncExternalStore } from "react";

function useMedia(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const media = matchMedia(query);
      media.addEventListener("change", onChange);
      return () => media.removeEventListener("change", onChange);
    },
    () => matchMedia(query).matches,
  );
}

/** Phone-width layout: navigation becomes an overlay, lists become cards. */
export function useNarrow(): boolean {
  return useMedia("(max-width: 768px)");
}

/** Room for a side panel next to the navigation and the full history table (~1020px of columns). */
export function useRoomForPanel(): boolean {
  return useMedia("(min-width: 1700px)");
}

/** Below a wide desktop: toolbars show icon-only buttons so they stay on one line. */
export function useCompact(): boolean {
  return useMedia("(max-width: 1279px)");
}
