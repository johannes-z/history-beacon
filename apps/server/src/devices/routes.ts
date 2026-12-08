import { Elysia, t } from "elysia";
import { setSyncCode, showSyncCode } from "../auth/syncCode.ts";
import type { AppContext } from "../context.ts";
import { SAME_NAME_TRACKED_DEVICE } from "../history/tabs.ts";
import { sessionGuard } from "../http.ts";
import { pruneOrphans } from "../ingest/pages.ts";
import { publishChanges } from "../live/publish.ts";
import {
  createDevice,
  deviceOwnedBy,
  listDevices,
  listProfiles,
  NameClashError,
  renameDevice,
  resetDeviceName,
} from "./repo.ts";

const Name = t.String({ minLength: 1, maxLength: 120 });
const Id = t.Object({ id: t.Numeric() });

/** A synced device is suggested for linking when ≥ 80 % of its tabs are open on one tracked profile. */
function linkSuggestions(ctx: AppContext, userId: number) {
  const open = ctx.db
    .query<{ device_id: number; url_id: number }, [number]>(
      `SELECT bp.device_id, v.url_id FROM visits v JOIN browser_profiles bp ON bp.id = v.profile_id
       JOIN devices d ON d.id = bp.device_id
       WHERE v.user_id = ? AND v.ended_at IS NULL AND d.kind = 'tracked'
         AND v.session_id = (SELECT id FROM browser_sessions s WHERE s.profile_id = v.profile_id ORDER BY started_at DESC LIMIT 1)`,
    )
    .all(userId);
  const byDevice = new Map<number, Set<number>>();
  for (const r of open)
    byDevice.set(r.device_id, (byDevice.get(r.device_id) ?? new Set()).add(r.url_id));
  const tabs = ctx.db
    .query<{ synced_device_id: number; url_id: number }, [number]>(
      `SELECT s.synced_device_id, p.url_id FROM synced_tabs s JOIN pages p ON p.id = s.page_id
       JOIN synced_devices sd ON sd.id = s.synced_device_id WHERE sd.user_id = ?`,
    )
    .all(userId);
  const bySynced = new Map<number, number[]>();
  for (const r of tabs)
    bySynced.set(r.synced_device_id, [...(bySynced.get(r.synced_device_id) ?? []), r.url_id]);
  const suggestions = new Map<number, number>();
  for (const [syncedId, urls] of bySynced) {
    for (const [deviceId, openUrls] of byDevice) {
      if (urls.filter((u) => openUrls.has(u)).length / urls.length >= 0.8)
        suggestions.set(syncedId, deviceId);
    }
  }
  return suggestions;
}

export function deviceRoutes(ctx: AppContext) {
  return new Elysia()
    .use(sessionGuard(ctx))
    .get("/devices", ({ session }) => {
      const suggestions = linkSuggestions(ctx, session.userId);
      return {
        devices: listDevices(ctx.db, session.userId),
        profiles: listProfiles(ctx.db, session.userId),
        apiKeys: ctx.db
          .query<
            {
              id: number;
              profileId: number;
              prefix: string;
              createdAt: number;
              expiresAt: number | null;
              lastUsedAt: number | null;
              revokedAt: number | null;
            },
            [number]
          >(
            `SELECT id, profile_id AS profileId, prefix, created_at AS createdAt, expires_at AS expiresAt,
               last_used_at AS lastUsedAt, revoked_at AS revokedAt FROM api_keys WHERE user_id = ? ORDER BY created_at DESC`,
          )
          .all(session.userId),
        syncedDevices: ctx.db
          .query<
            {
              id: number;
              syncName: string;
              displayName: string | null;
              browser: string;
              lastModified: number;
              linkedDeviceId: number | null;
              sameNameDeviceId: number | null;
              hidden: number;
              tabCount: number;
            },
            [number]
          >(
            `SELECT id, sync_name AS syncName, display_name AS displayName, browser, last_modified AS lastModified,
               linked_device_id AS linkedDeviceId, (${SAME_NAME_TRACKED_DEVICE} LIMIT 1) AS sameNameDeviceId, hidden,
               (SELECT count(*) FROM synced_tabs WHERE synced_device_id = sd.id) AS tabCount
             FROM synced_devices sd WHERE user_id = ? ORDER BY last_modified DESC`,
          )
          .all(session.userId)
          .map((d) => ({
            ...d,
            hidden: d.hidden === 1,
            suggestedDeviceId: suggestions.get(d.id) ?? null,
          })),
      };
    })
    .put(
      "/devices/:id",
      ({ session, params, body, status }) => {
        try {
          if (!renameDevice(ctx.db, session.userId, params.id, body.name.trim(), ctx.now())) {
            return status(404, { code: "not_found" });
          }
        } catch (err) {
          if (err instanceof NameClashError) return status(409, { code: "name_taken" });
          throw err;
        }
        return { ok: true };
      },
      { params: Id, body: t.Object({ name: Name }) },
    )
    .post(
      "/devices/:id/reset-name",
      ({ session, params, status }) =>
        resetDeviceName(ctx.db, session.userId, params.id, ctx.now())
          ? { ok: true }
          : status(404, { code: "not_found" }),
      { params: Id },
    )
    .delete(
      "/devices/:id",
      ({ session, params, requireFreshLogin, status }) => {
        if (!requireFreshLogin()) return status(403, { code: "fresh_login_required" });
        const { deleted, removed } = ctx.db.transaction(() => {
          // The device's visits go with it (ON DELETE CASCADE), so their ids are read first.
          const ids = ctx.db
            .query<{ id: number }, [number, number]>(
              `SELECT v.id FROM visits v JOIN browser_profiles bp ON bp.id = v.profile_id
               WHERE bp.device_id = ? AND v.user_id = ?`,
            )
            .all(params.id, session.userId)
            .map((v) => v.id);
          const r = ctx.db
            .query("DELETE FROM devices WHERE id = ? AND user_id = ?")
            .run(params.id, session.userId);
          return { deleted: r.changes > 0, removed: ids };
        })();
        if (!deleted) return status(404, { code: "not_found" });
        pruneOrphans(ctx.db);
        publishChanges(ctx, session.userId, { kinds: ["visits", "activity", "devices"], removed });
        return { ok: true };
      },
      { params: Id },
    )
    .put(
      "/profiles/:id",
      ({ session, params, body, status }) => {
        const r = ctx.db
          .query(
            "UPDATE browser_profiles SET name = ?, name_source = 'user' WHERE id = ? AND user_id = ?",
          )
          .run(body.name.trim(), params.id, session.userId);
        return r.changes ? { ok: true } : status(404, { code: "not_found" });
      },
      { params: Id, body: t.Object({ name: Name }) },
    )
    .put(
      "/profiles/:id/device",
      ({ session, params, body, status }) => {
        const profile = ctx.db
          .query<{ id: number; detected_name: string | null }, [number, number]>(
            "SELECT id, detected_name FROM browser_profiles WHERE id = ? AND user_id = ? AND installation_id IS NOT NULL",
          )
          .get(params.id, session.userId);
        if (!profile) return status(404, { code: "not_found" });
        const deviceId =
          body.deviceId ??
          createDevice(
            ctx.db,
            session.userId,
            { kind: "tracked", detectedName: body.newDeviceName ?? "New device", platform: null },
            ctx.now(),
          );
        const target = deviceOwnedBy(ctx.db, session.userId, deviceId);
        if (!target || target.kind !== "tracked") return status(404, { code: "unknown_device" });
        ctx.db
          .query("UPDATE browser_profiles SET device_id = ? WHERE id = ?")
          .run(deviceId, profile.id);
        // A device left without profiles is removed (it has no history of its own).
        ctx.db.run(
          "DELETE FROM devices WHERE kind = 'tracked' AND id NOT IN (SELECT device_id FROM browser_profiles)",
        );
        return { ok: true, deviceId };
      },
      {
        params: Id,
        body: t.Object({
          deviceId: t.Optional(t.Integer()),
          newDeviceName: t.Optional(Name),
        }),
      },
    )
    .delete(
      "/api-keys/:id",
      ({ session, params, status }) => {
        const r = ctx.db
          .query(
            "UPDATE api_keys SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL",
          )
          .run(ctx.now(), params.id, session.userId);
        return r.changes ? { ok: true } : status(404, { code: "not_found" });
      },
      { params: Id },
    )
    .get("/sync-code", ({ session, requireFreshLogin, status }) => {
      if (!requireFreshLogin()) return status(403, { code: "fresh_login_required" });
      const code = showSyncCode(ctx.db, ctx.config.appSecret, session.userId);
      if (!code) return status(404, { code: "not_found" });
      return { code, joinUrl: new URL(`/join#${code}`, ctx.config.publicUrl).toString() };
    })
    .post(
      "/sync-code/reset",
      ({ session, body, requireFreshLogin, status }) => {
        if (!requireFreshLogin()) return status(403, { code: "fresh_login_required" });
        const now = ctx.now();
        const code = ctx.db.transaction(() => {
          const c = setSyncCode(ctx.db, ctx.config.appSecret, session.userId, now);
          if (body.signOutEverything) {
            ctx.db
              .query("UPDATE api_keys SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL")
              .run(now, session.userId);
            ctx.db
              .query("DELETE FROM sessions WHERE user_id = ? AND id_hash != ?")
              .run(session.userId, session.idHash);
          }
          return c;
        })();
        ctx.log.info("sync code reset", {
          userId: session.userId,
          signOutEverything: body.signOutEverything,
        });
        return { code, joinUrl: new URL(`/join#${code}`, ctx.config.publicUrl).toString() };
      },
      { body: t.Object({ signOutEverything: t.Boolean() }) },
    )
    .get("/web-sessions", ({ session }) => ({
      items: ctx.db
        .query<
          {
            id: string;
            authMethod: string;
            label: string;
            createdAt: number;
            lastSeenAt: number;
            expiresAt: number;
          },
          [number]
        >(
          `SELECT id_hash AS id, auth_method AS authMethod, label, created_at AS createdAt, last_seen_at AS lastSeenAt,
             expires_at AS expiresAt FROM sessions WHERE user_id = ? ORDER BY last_seen_at DESC`,
        )
        .all(session.userId)
        .map((s) => ({ ...s, current: s.id === session.idHash })),
    }))
    .delete(
      "/web-sessions/:id",
      ({ session, params, requireFreshLogin, status }) => {
        if (params.id !== session.idHash && !requireFreshLogin()) {
          return status(403, { code: "fresh_login_required" });
        }
        const r = ctx.db
          .query("DELETE FROM sessions WHERE id_hash = ? AND user_id = ?")
          .run(params.id, session.userId);
        return r.changes ? { ok: true } : status(404, { code: "not_found" });
      },
      { params: t.Object({ id: t.String({ maxLength: 64 }) }) },
    )
    .put(
      "/synced-devices/:id",
      ({ session, params, body, status }) => {
        if (body.linkedDeviceId !== undefined && body.linkedDeviceId !== null) {
          const target = deviceOwnedBy(ctx.db, session.userId, body.linkedDeviceId);
          if (!target || target.kind !== "tracked") return status(404, { code: "unknown_device" });
        }
        const existing = ctx.db
          .query<{ id: number }, [number, number]>(
            "SELECT id FROM synced_devices WHERE id = ? AND user_id = ?",
          )
          .get(params.id, session.userId);
        if (!existing) return status(404, { code: "not_found" });
        if (body.displayName !== undefined) {
          ctx.db
            .query("UPDATE synced_devices SET display_name = ? WHERE id = ?")
            .run(body.displayName, params.id);
        }
        if (body.linkedDeviceId !== undefined) {
          ctx.db
            .query("UPDATE synced_devices SET linked_device_id = ? WHERE id = ?")
            .run(body.linkedDeviceId, params.id);
        }
        if (body.hidden !== undefined) {
          ctx.db
            .query("UPDATE synced_devices SET hidden = ? WHERE id = ?")
            .run(body.hidden ? 1 : 0, params.id);
        }
        return { ok: true };
      },
      {
        params: Id,
        body: t.Object({
          displayName: t.Optional(t.Union([Name, t.Null()])),
          linkedDeviceId: t.Optional(t.Union([t.Integer(), t.Null()])),
          hidden: t.Optional(t.Boolean()),
        }),
      },
    );
}
