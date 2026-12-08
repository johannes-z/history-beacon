import { sha256Hex, uuidv7 } from "@hb/shared/ids";
import type { SyncedTabsSnapshot, TelemetryEvent } from "@hb/shared/telemetry";
import type { SanitizeResult } from "@hb/shared/url";
import { mapTransition } from "./tracker.ts";

export type HistoryVisit = {
  visitId: string;
  visitTime: number;
  transition: string;
  isLocal: boolean;
  url: string;
  title: string;
};

/** chrome.history visits in [start, end), one entry per individual visit. */
export async function visitsBetween(start: number, end: number): Promise<HistoryVisit[]> {
  const items = await chrome.history.search({
    text: "",
    startTime: start,
    endTime: end,
    maxResults: 0,
  });
  const out: HistoryVisit[] = [];
  for (const item of items) {
    if (!item.url || (item.lastVisitTime ?? 0) < start) continue;
    for (const v of await chrome.history.getVisits({ url: item.url })) {
      const time = v.visitTime ?? 0;
      if (time < start || time >= end) continue;
      out.push({
        visitId: v.visitId,
        visitTime: time,
        transition: v.transition,
        isLocal: v.isLocal ?? true,
        url: item.url,
        title: item.title ?? "",
      });
    }
  }
  return out.sort((a, b) => a.visitTime - b.visitTime);
}

/**
 * Chrome's visitId is local to each history database; synced visits use an id derived from the
 * sanitized URL and visit time so two reporting browsers produce the same key.
 */
export async function syncedClientId(sanitizedUrl: string, visitTime: number) {
  return `synced:${(await sha256Hex(sanitizedUrl)).slice(0, 32)}:${Math.round(visitTime)}`;
}

export async function historyVisitEvent(
  v: HistoryVisit,
  sanitize: (url: string) => SanitizeResult,
): Promise<TelemetryEvent | null> {
  const s = sanitize(v.url);
  if (!s.ok) return null;
  const synced = !v.isLocal;
  return {
    type: "visit_start",
    eventId: uuidv7(),
    visitId: synced ? await syncedClientId(s.url, v.visitTime) : `import:${v.visitId}`,
    url: s.url,
    ...(v.title ? { title: v.title.slice(0, 1024) } : {}),
    at: Math.round(v.visitTime),
    transition: mapTransition(v.transition),
    qualifiers: [],
    source: synced ? "synced" : "import",
  };
}

/** The other synced devices' open tabs, sanitized; excluded and non-http(s) tabs are dropped. */
export async function syncedTabs(
  sanitize: (url: string) => SanitizeResult,
): Promise<SyncedTabsSnapshot> {
  const devices = await chrome.sessions.getDevices();
  return {
    devices: devices.slice(0, 50).map((d) => ({
      syncName: d.deviceName.slice(0, 200),
      lastModified: Math.max(0, ...d.sessions.map((s) => s.lastModified * 1000)),
      windows: d.sessions
        .flatMap((s) => (s.window ? [s.window] : []))
        .slice(0, 50)
        .map((w) => ({
          tabs: (w.tabs ?? [])
            .flatMap((t) => {
              const r = t.url ? sanitize(t.url) : null;
              return r?.ok
                ? [{ url: r.url, ...(t.title ? { title: t.title.slice(0, 1024) } : {}) }]
                : [];
            })
            .slice(0, 500),
        })),
    })),
  };
}
