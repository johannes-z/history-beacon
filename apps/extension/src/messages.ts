import type { SyncStatus } from "./store/settings.ts";

export type WorkerStatus = SyncStatus & {
  trackingEnabled: boolean;
  pauseReason: "user" | "queue_full" | null;
  pending: number;
  failed: number;
  queueBytesEstimate: number;
  today: { visits: number; activeMs: number };
  serverUrl: string | null;
  /** Events go out over the open socket as they happen; otherwise only at the sync interval. */
  live: boolean;
};

export type WorkerRequest =
  | { type: "status" }
  | { type: "syncNow" }
  | { type: "setTracking"; enabled: boolean }
  | { type: "excludeHost"; host: string }
  | { type: "settingsChanged" }
  | { type: "connected" };

export type WorkerResponse = { ok: true; status: WorkerStatus } | { ok: false; error: string };

export async function ask(request: WorkerRequest): Promise<WorkerStatus> {
  const res: WorkerResponse | undefined = await chrome.runtime.sendMessage(request);
  if (!res) throw new Error("the extension worker did not answer");
  if (!res.ok) throw new Error(res.error);
  return res.status;
}
