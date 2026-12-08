import type { Database } from "bun:sqlite";
import type { OpenTabs } from "@hb/shared/visits";

const DEFAULT_SYNC_INTERVAL_MS = 60_000;

const SYNCED_NAME = "coalesce(sd.display_name, sd.sync_name)";

/** A tracked device named like synced device `sd` ("PC", or "PC (Brave)" for sync name "pc") is that computer, already reporting its tabs live. */
export const SAME_NAME_TRACKED_DEVICE = `SELECT d.id FROM devices d
  WHERE d.user_id = sd.user_id AND d.kind = 'tracked'
    AND (lower(d.name) = lower(${SYNCED_NAME})
      OR lower(substr(d.name, 1, length(${SYNCED_NAME}) + 1)) = lower(${SYNCED_NAME}) || ' ')`;

type TabRow = {
  visitId: number;
  windowId: number | null;
  url: string;
  title: string;
  startedAt: number;
  faviconUrl: string | null;
};

/**
 * Open tabs are derived from visits: those without an end in the profile's latest unfinished
 * browser session. The tab in front is the visit of the profile's latest active/idle interval.
 */
export function openTabs(db: Database, userId: number, now: number): OpenTabs {
  const profiles = db
    .query<
      {
        id: number;
        name: string;
        browser: string;
        device_id: number;
        device_name: string;
        last_seen_at: number | null;
        sync_interval_ms: number | null;
      },
      [number]
    >(
      `SELECT bp.id, bp.name, bp.browser, bp.device_id, d.name AS device_name, bp.last_seen_at, bp.sync_interval_ms
       FROM browser_profiles bp JOIN devices d ON d.id = bp.device_id
       WHERE bp.user_id = ? AND d.kind = 'tracked' ORDER BY d.name, bp.name`,
    )
    .all(userId);

  const latestSession = db.query<{ id: number; ended_at: number | null }, [number]>(
    "SELECT id, ended_at FROM browser_sessions WHERE profile_id = ? ORDER BY started_at DESC LIMIT 1",
  );
  const tabsOf = db.query<TabRow, [number, number]>(
    `SELECT v.id AS visitId, v.window_id AS windowId, u.url, t.text AS title, v.started_at AS startedAt,
       hi.url AS faviconUrl
     FROM visits v JOIN urls u ON u.id = v.url_id JOIN pages p ON p.id = v.page_id JOIN titles t ON t.id = p.title_id
     LEFT JOIN host_icons hi ON hi.user_id = v.user_id AND hi.host_id = v.host_id
     WHERE v.profile_id = ? AND v.session_id = ? AND v.ended_at IS NULL
     ORDER BY v.window_id, v.started_at`,
  );
  const front = db.query<{ visit_id: number | null }, [number]>(
    `SELECT visit_id FROM activity_intervals WHERE profile_id = ? AND state IN ('active', 'idle')
     ORDER BY started_at DESC LIMIT 1`,
  );

  const tracked = profiles.map((p) => {
    const session = latestSession.get(p.id);
    const rows = session && session.ended_at === null ? tabsOf.all(p.id, session.id) : [];
    const frontId = front.get(p.id)?.visit_id ?? null;
    const windows = new Map<
      number | null,
      { windowId: number | null; tabs: (TabRow & { front: boolean })[] }
    >();
    for (const r of rows) {
      const w = windows.get(r.windowId) ?? { windowId: r.windowId, tabs: [] };
      w.tabs.push({ ...r, front: r.visitId === frontId });
      windows.set(r.windowId, w);
    }
    const interval = p.sync_interval_ms ?? DEFAULT_SYNC_INTERVAL_MS;
    return {
      deviceId: p.device_id,
      deviceName: p.device_name,
      profileId: p.id,
      profileName: p.name,
      browser: p.browser,
      live: p.last_seen_at !== null && now - p.last_seen_at <= 2 * interval,
      lastSeenAt: p.last_seen_at,
      windows: [...windows.values()],
    };
  });

  const synced = db
    .query<{ id: number; name: string; browser: string; last_modified: number }, [number]>(
      `SELECT id, coalesce(display_name, sync_name) AS name, browser, last_modified FROM synced_devices sd
       WHERE user_id = ? AND linked_device_id IS NULL AND hidden = 0
         AND NOT EXISTS (${SAME_NAME_TRACKED_DEVICE})
       ORDER BY last_modified DESC`,
    )
    .all(userId)
    .map((d) => {
      const tabs = db
        .query<
          { window_index: number; url: string; title: string; faviconUrl: string | null },
          [number, number]
        >(
          `SELECT s.window_index, u.url, t.text AS title, hi.url AS faviconUrl FROM synced_tabs s
           JOIN pages p ON p.id = s.page_id JOIN urls u ON u.id = p.url_id JOIN titles t ON t.id = p.title_id
           LEFT JOIN host_icons hi ON hi.user_id = ?1 AND hi.host_id = u.host_id
           WHERE s.synced_device_id = ?2 ORDER BY s.window_index, s.position`,
        )
        .all(userId, d.id);
      const windows: { tabs: { url: string; title: string; faviconUrl: string | null }[] }[] = [];
      for (const tab of tabs) {
        const w = (windows[tab.window_index] ??= { tabs: [] });
        w.tabs.push({ url: tab.url, title: tab.title, faviconUrl: tab.faviconUrl });
      }
      return {
        id: d.id,
        name: d.name,
        browser: d.browser,
        lastModified: d.last_modified,
        windows: windows.filter(Boolean),
      };
    });

  return { tracked, synced };
}
