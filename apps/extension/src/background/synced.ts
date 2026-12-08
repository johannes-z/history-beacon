import { sha256Hex } from "@hb/shared/ids";
import type { SanitizeResult } from "@hb/shared/url";
import { commit, getMeta, setMeta } from "../store/db.ts";
import { getSettings } from "../store/settings.ts";
import { historyVisitEvent, syncedTabs, visitsBetween } from "./history.ts";
import { Type } from "@sinclair/typebox";
import { api } from "../api.ts";

/** Synced visits arrive late; visits synced later than this are only picked up by the import. */
export const RESCAN_WINDOW_MS = 48 * 3_600_000;
const SEEN_KEY = "syncedSeen";
const TABS_HASH_KEY = "syncedTabsHash";

/**
 * Collects the browser account's other devices in every installation: their history visits
 * (isLocal === false) are queued as events; their open tabs are sent as a snapshot (not queued: an
 * outdated snapshot is worthless). Several browsers report the same data; the server stores it once.
 */
export async function collectSynced(sanitize: (url: string) => SanitizeResult, now: number) {
  const settings = await getSettings();
  // Visits from before this installation started tracking are left to the import.
  const since = Math.max(now - RESCAN_WINDOW_MS, settings.trackingStartedAt);
  const seen = (await getMeta(SEEN_KEY, Type.Record(Type.String(), Type.Number()))) ?? {};
  for (const [id, at] of Object.entries(seen)) if (at < now - RESCAN_WINDOW_MS) delete seen[id];

  const events = [];
  for (const v of await visitsBetween(since, now)) {
    if (v.isLocal) continue;
    const event = await historyVisitEvent(v, sanitize);
    if (!event || event.type !== "visit_start" || seen[event.visitId] !== undefined) continue;
    seen[event.visitId] = v.visitTime;
    events.push(event);
  }
  await commit(null, events, now);
  await setMeta(SEEN_KEY, seen);

  if (!settings.apiKey) return;
  const snapshot = await syncedTabs(sanitize);
  const hash = await sha256Hex(JSON.stringify(snapshot));
  if (hash !== (await getMeta(TABS_HASH_KEY, Type.String()))) {
    await api(settings, Type.Unknown(), {
      method: "PUT",
      path: "/ingest/synced-tabs",
      body: snapshot,
    });
    await setMeta(TABS_HASH_KEY, hash);
  }
}
