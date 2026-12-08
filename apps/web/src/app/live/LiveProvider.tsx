import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { LiveContext, useLive } from "./context.ts";
import { createLive } from "./live.ts";
import type { LiveStatus } from "./socket.ts";

/** Mounted once for a signed-in app: one live channel for every view. */
export function LiveProvider(props: { children: ReactNode }) {
  const qc = useQueryClient();
  const [live] = useState(() => createLive(qc));
  useEffect(() => live.connect(), [live]);
  return <LiveContext value={live}>{props.children}</LiveContext>;
}

export function useLiveStatus(): LiveStatus {
  const live = useLive();
  return useSyncExternalStore(live.subscribeStatus, live.status);
}
