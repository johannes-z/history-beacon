import type { Database } from "bun:sqlite";
import type { Browser, ProfileReport } from "@hb/shared/telemetry";

const SYNCED_DEVICE_NAME = "Other synced devices";
const SYNCED_PROFILE_NAMES: Record<Browser, string> = {
  chrome: "Chrome Sync",
  edge: "Edge Sync",
  brave: "Brave Sync",
  other: "Browser Sync",
};

export class NameClashError extends Error {}

function nameTaken(db: Database, userId: number, name: string, exceptId: number | null) {
  return (
    db
      .query<{ id: number }, [number, string, number]>(
        "SELECT id FROM devices WHERE user_id = ? AND name = ? AND id != ?",
      )
      .get(userId, name, exceptId ?? 0) !== null
  );
}

/** A duplicate detected name within one user gets a numeric suffix. */
function uniqueName(db: Database, userId: number, base: string, exceptId: number | null): string {
  let name = base;
  for (let n = 2; nameTaken(db, userId, name, exceptId); n++) name = `${base} (${n})`;
  return name;
}

export function createDevice(
  db: Database,
  userId: number,
  d: { kind: "tracked" | "synced"; detectedName: string; platform: string | null },
  now: number,
): number {
  const row = db
    .query<{ id: number }, [number, string, string, string, string | null, number]>(
      `INSERT INTO devices (user_id, kind, name, name_source, detected_name, platform, created_at)
       VALUES (?, ?, ?, 'auto', ?, ?, ?) RETURNING id`,
    )
    .get(
      userId,
      d.kind,
      uniqueName(db, userId, d.detectedName, null),
      d.detectedName,
      d.platform,
      now,
    );
  if (!row) throw new Error("device insert returned no row");
  return row.id;
}

export function deviceOwnedBy(db: Database, userId: number, deviceId: number) {
  return db
    .query<
      { id: number; name: string; kind: string; name_source: string; detected_name: string | null },
      [number, number]
    >("SELECT id, name, kind, name_source, detected_name FROM devices WHERE id = ? AND user_id = ?")
    .get(deviceId, userId);
}

/** Renames keep the old name as an alias so saved `device:"Old name"` searches still match. */
export function renameDevice(
  db: Database,
  userId: number,
  deviceId: number,
  name: string,
  now: number,
) {
  const device = deviceOwnedBy(db, userId, deviceId);
  if (!device) return false;
  if (nameTaken(db, userId, name, deviceId)) throw new NameClashError();
  db.transaction(() => {
    if (device.name.toLowerCase() !== name.toLowerCase()) {
      db.query(
        "INSERT INTO device_aliases (device_id, name, replaced_at) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET replaced_at = excluded.replaced_at",
      ).run(deviceId, device.name, now);
      db.query("DELETE FROM device_aliases WHERE device_id = ? AND name = ?").run(deviceId, name);
    }
    db.query("UPDATE devices SET name = ?, name_source = 'user' WHERE id = ?").run(name, deviceId);
  })();
  return true;
}

export function resetDeviceName(db: Database, userId: number, deviceId: number, now: number) {
  const device = deviceOwnedBy(db, userId, deviceId);
  if (!device?.detected_name) return false;
  const name = uniqueName(db, userId, device.detected_name, deviceId);
  renameDevice(db, userId, deviceId, name, now);
  db.query("UPDATE devices SET name_source = 'auto' WHERE id = ?").run(deviceId);
  return true;
}

export function createProfile(
  db: Database,
  p: {
    userId: number;
    deviceId: number;
    installationId: string | null;
    report: Pick<ProfileReport, "detectedProfileName" | "browser" | "browserVersion">;
  },
  now: number,
): number {
  const row = db
    .query<{ id: number }, [number, number, string, string, string, string, string | null, number]>(
      `INSERT INTO browser_profiles (device_id, user_id, name, name_source, detected_name, browser, browser_version, installation_id, created_at)
       VALUES (?, ?, ?, 'auto', ?, ?, ?, ?, ?) RETURNING id`,
    )
    .get(
      p.deviceId,
      p.userId,
      p.report.detectedProfileName,
      p.report.detectedProfileName,
      p.report.browser,
      p.report.browserVersion,
      p.installationId,
      now,
    );
  if (!row) throw new Error("profile insert returned no row");
  return row.id;
}

/** Applies a profile report from the extension: detected names replace names only while their source is auto. */
export function applyProfileReport(
  db: Database,
  userId: number,
  profileId: number,
  r: ProfileReport,
  now: number,
) {
  const profile = db
    .query<{ device_id: number }, [number]>("SELECT device_id FROM browser_profiles WHERE id = ?")
    .get(profileId);
  if (!profile) return;
  db.transaction(() => {
    db.query(
      `UPDATE browser_profiles SET detected_name = ?1, browser = ?2, browser_version = ?3,
         name = CASE WHEN name_source = 'auto' THEN ?1 ELSE name END
       WHERE id = ?4`,
    ).run(r.detectedProfileName, r.browser, r.browserVersion, profileId);
    if (r.profileName) {
      db.query("UPDATE browser_profiles SET name = ?, name_source = 'user' WHERE id = ?").run(
        r.profileName,
        profileId,
      );
    }
    if (r.syncIntervalMs !== undefined) {
      db.query("UPDATE browser_profiles SET sync_interval_ms = ? WHERE id = ?").run(
        r.syncIntervalMs,
        profileId,
      );
    }
    if (r.trackingEnabled !== undefined) {
      db.query("UPDATE browser_profiles SET tracking_enabled = ? WHERE id = ?").run(
        r.trackingEnabled ? 1 : 0,
        profileId,
      );
    }
    const device = deviceOwnedBy(db, userId, profile.device_id);
    if (!device) return;
    db.query("UPDATE devices SET detected_name = ?, platform = ? WHERE id = ?").run(
      r.detectedDeviceName,
      r.platform,
      device.id,
    );
    if (r.deviceName) renameDevice(db, userId, device.id, r.deviceName, now);
    else if (device.name_source === "auto" && device.name !== r.detectedDeviceName) {
      db.query("UPDATE devices SET name = ? WHERE id = ?").run(
        uniqueName(db, userId, r.detectedDeviceName, device.id),
        device.id,
      );
    }
  })();
}

/** "Other synced devices" placeholder: one device per user, one profile per reporting browser. */
export function syncedProfile(db: Database, userId: number, browser: Browser, now: number): number {
  const existing = db
    .query<{ id: number }, [number, string]>(
      `SELECT p.id FROM browser_profiles p JOIN devices d ON d.id = p.device_id
       WHERE d.user_id = ? AND d.kind = 'synced' AND p.browser = ?`,
    )
    .get(userId, browser);
  if (existing) return existing.id;
  const device =
    db
      .query<{ id: number }, [number]>(
        "SELECT id FROM devices WHERE user_id = ? AND kind = 'synced'",
      )
      .get(userId)?.id ??
    createDevice(
      db,
      userId,
      { kind: "synced", detectedName: SYNCED_DEVICE_NAME, platform: null },
      now,
    );
  return createProfile(
    db,
    {
      userId,
      deviceId: device,
      installationId: null,
      report: { detectedProfileName: SYNCED_PROFILE_NAMES[browser], browser, browserVersion: "" },
    },
    now,
  );
}

export function listDevices(db: Database, userId: number) {
  return db
    .query<
      {
        id: number;
        kind: string;
        name: string;
        name_source: string;
        detected_name: string | null;
        platform: string | null;
        created_at: number;
      },
      [number]
    >(
      "SELECT id, kind, name, name_source, detected_name, platform, created_at FROM devices WHERE user_id = ? ORDER BY kind DESC, name",
    )
    .all(userId)
    .map((d) => ({
      id: d.id,
      kind: d.kind === "synced" ? ("synced" as const) : ("tracked" as const),
      name: d.name,
      nameSource: d.name_source === "user" ? ("user" as const) : ("auto" as const),
      detectedName: d.detected_name,
      platform: d.platform,
      createdAt: d.created_at,
    }));
}

export function listProfiles(db: Database, userId: number) {
  return db
    .query<
      {
        id: number;
        device_id: number;
        name: string;
        name_source: string;
        detected_name: string | null;
        browser: string;
        browser_version: string;
        installation_id: string | null;
        last_seen_at: number | null;
        sync_interval_ms: number | null;
        tracking_enabled: number;
      },
      [number]
    >("SELECT * FROM browser_profiles WHERE user_id = ? ORDER BY device_id, name")
    .all(userId)
    .map((p) => ({
      id: p.id,
      deviceId: p.device_id,
      name: p.name,
      nameSource: p.name_source === "user" ? ("user" as const) : ("auto" as const),
      detectedName: p.detected_name,
      browser: p.browser,
      browserVersion: p.browser_version,
      tracked: p.installation_id !== null,
      lastSeenAt: p.last_seen_at,
      syncIntervalMs: p.sync_interval_ms,
      trackingEnabled: p.tracking_enabled === 1,
    }));
}
