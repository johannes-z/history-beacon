import { Elysia, t } from "elysia";
import { DisplayPreferences } from "@hb/shared/preferences";
import {
  HostIconsUpload,
  IngestBatch,
  JoinDevicesRequest,
  JoinRequest,
  MAX_BATCH_BYTES,
  MAX_BATCH_EVENTS,
  MAX_HOST_ICONS,
  ProfileReport,
  SyncedTabsSnapshot,
} from "@hb/shared/telemetry";
import { isLocalNetworkHost, type PrivacyRules } from "@hb/shared/url";
import { issueKey, revokeInstallationKeys, type IngestPrincipal } from "../auth/apiKeys.ts";
import { userBySyncCode } from "../auth/syncCode.ts";
import type { AppContext } from "../context.ts";
import { sha256 } from "../crypto.ts";
import {
  applyProfileReport,
  createDevice,
  createProfile,
  deviceOwnedBy,
  listDevices,
  NameClashError,
} from "../devices/repo.ts";
import { ingestGuard, ingestLimiter, joinLimiter } from "../http.ts";
import { deviceLiveRoutes } from "../live/device.ts";
import { publishChanges } from "../live/publish.ts";
import { getPreferences } from "../users.ts";
import { ingestEvents } from "./events.ts";
import { missingIcons, storeHostIcons } from "./icons.ts";
import { internPage } from "./pages.ts";

function hello(ctx: AppContext, p: IngestPrincipal) {
  const row = ctx.db
    .query<{ device_name: string; profile_name: string }, [number]>(
      `SELECT d.name AS device_name, p.name AS profile_name
       FROM browser_profiles p JOIN devices d ON d.id = p.device_id WHERE p.id = ?`,
    )
    .get(p.profileId);
  return {
    device: { id: p.deviceId, name: row?.device_name ?? "" },
    profile: { id: p.profileId, name: row?.profile_name ?? "" },
    serverTime: ctx.now(),
    limits: { maxBatchEvents: MAX_BATCH_EVENTS, maxBatchBytes: MAX_BATCH_BYTES },
  };
}

function ingestConfig(ctx: AppContext, p: IngestPrincipal) {
  const prefs = getPreferences(ctx.db, p.userId);
  const rules: PrivacyRules = {
    exclusions: ctx.db
      .query<{ kind: "host" | "suffix" | "pattern"; value: string }, [number, number]>(
        "SELECT kind, value FROM exclusion_rules WHERE user_id = ? AND (profile_id IS NULL OR profile_id = ?) ORDER BY id",
      )
      .all(p.userId, p.profileId),
    allowedParams: ctx.db
      .query<{ domain: string | null; param: string }, [number]>(
        "SELECT domain, param FROM query_param_rules WHERE user_id = ? ORDER BY id",
      )
      .all(p.userId),
    keepFragment: prefs.keepFragment,
    excludeLocalNetwork: prefs.excludeLocalNetwork,
  };
  const display: DisplayPreferences = {
    theme: prefs.theme,
    language: prefs.language,
    regionFormat: prefs.regionFormat,
    dateStyle: prefs.dateStyle,
    numberFormat: prefs.numberFormat,
    hourCycle: prefs.hourCycle,
    weekStart: prefs.weekStart,
    timeZone: prefs.timeZone,
  };
  return { rules, display, publicUrl: ctx.config.publicUrl.origin };
}

export function ingestRoutes(ctx: AppContext) {
  const joinLimit = joinLimiter(ctx);
  const limiter = ingestLimiter(ctx);

  return (
    new Elysia({ prefix: "/ingest" })
      .post(
        "/join/devices",
        ({ body, request, server, set, status }) => {
          const wait = joinLimit(request, server, ctx.now());
          if (wait) {
            set.headers["retry-after"] = String(wait);
            return status(429, { code: "rate_limited" });
          }
          const userId = userBySyncCode(ctx.db, body.syncCode);
          if (userId === null) return status(401, { code: "invalid_sync_code" });
          return {
            devices: listDevices(ctx.db, userId)
              .filter((d) => d.kind === "tracked")
              .map((d) => ({ id: d.id, name: d.name })),
          };
        },
        { body: JoinDevicesRequest },
      )
      .post(
        "/join",
        ({ body, request, server, set, status }) => {
          const now = ctx.now();
          const wait = joinLimit(request, server, now);
          if (wait) {
            set.headers["retry-after"] = String(wait);
            return status(429, { code: "rate_limited" });
          }
          const userId = userBySyncCode(ctx.db, body.syncCode);
          if (userId === null) return status(401, { code: "invalid_sync_code" });
          const result = ctx.db.transaction(() => {
            const existing = ctx.db
              .query<{ id: number; user_id: number; device_id: number }, [string]>(
                "SELECT id, user_id, device_id FROM browser_profiles WHERE installation_id = ?",
              )
              .get(body.installationId);
            if (existing && existing.user_id !== userId) return "installation_taken" as const;
            let profileId: number;
            if (existing) {
              // Reconnecting: same installation keeps its profile and history; the old key stops working.
              revokeInstallationKeys(ctx.db, body.installationId, now);
              profileId = existing.id;
            } else {
              let deviceId: number;
              if (body.deviceId !== undefined) {
                const device = deviceOwnedBy(ctx.db, userId, body.deviceId);
                if (!device || device.kind !== "tracked") return "unknown_device" as const;
                deviceId = device.id;
              } else {
                deviceId = createDevice(
                  ctx.db,
                  userId,
                  {
                    kind: "tracked",
                    detectedName: body.profile.detectedDeviceName,
                    platform: body.profile.platform,
                  },
                  now,
                );
              }
              profileId = createProfile(
                ctx.db,
                { userId, deviceId, installationId: body.installationId, report: body.profile },
                now,
              );
            }
            applyProfileReport(ctx.db, userId, profileId, body.profile, now);
            const apiKey = issueKey(
              ctx.db,
              { userId, profileId, installationId: body.installationId, expiresAt: null },
              now,
            );
            return { apiKey, profileId };
          })();
          if (result === "installation_taken") return status(409, { code: result });
          if (result === "unknown_device") return status(404, { code: result });
          ctx.log.info("extension joined", { profileId: result.profileId });
          publishChanges(ctx, userId, { kinds: ["devices"] });
          return { apiKey: result.apiKey };
        },
        { body: JoinRequest },
      )
      // Authenticates in its first message (browsers can't set WebSocket headers), so it sits before the guard.
      .use(deviceLiveRoutes(ctx, limiter))
      .use(ingestGuard(ctx, limiter))
      .get("/hello", ({ principal }) => hello(ctx, principal))
      .put(
        "/profile",
        ({ principal, body, status }) => {
          try {
            applyProfileReport(ctx.db, principal.userId, principal.profileId, body, ctx.now());
          } catch (err) {
            if (err instanceof NameClashError) return status(409, { code: "name_taken" });
            throw err;
          }
          publishChanges(ctx, principal.userId, { kinds: ["devices"] });
          return hello(ctx, principal);
        },
        { body: ProfileReport },
      )
      .get("/config", ({ principal, headers, set, status }) => {
        ctx.db
          .query("UPDATE browser_profiles SET last_seen_at = ? WHERE id = ?")
          .run(ctx.now(), principal.profileId);
        const config = ingestConfig(ctx, principal);
        const etag = `"${sha256(JSON.stringify(config)).slice(0, 32)}"`;
        set.headers.etag = etag;
        if (headers["if-none-match"] === etag) return status(304, null);
        return config;
      })
      .post(
        "/events",
        ({ principal, body, headers, status }) => {
          if (Number(headers["content-length"] ?? 0) > MAX_BATCH_BYTES)
            return status(413, { code: "too_large" });
          const outcome = ingestEvents(ctx, principal, body);
          if (!outcome.ok) return status(409, { code: outcome.code });
          return { results: outcome.results, serverTime: outcome.serverTime };
        },
        { body: IngestBatch },
      )
      .put(
        "/synced-tabs",
        ({ principal, body }) => {
          const now = ctx.now();
          const browser =
            ctx.db
              .query<{ browser: string }, [number]>(
                "SELECT browser FROM browser_profiles WHERE id = ?",
              )
              .get(principal.profileId)?.browser ?? "other";
          const { excludeLocalNetwork } = getPreferences(ctx.db, principal.userId);
          let updated = 0;
          ctx.db.transaction(() => {
            for (const d of body.devices) {
              const existing = ctx.db
                .query<{ id: number; last_modified: number }, [number, string]>(
                  "SELECT id, last_modified FROM synced_devices WHERE user_id = ? AND sync_name = ?",
                )
                .get(principal.userId, d.syncName);
              // Several reporters converge: only a newer snapshot replaces the stored one.
              if (existing && existing.last_modified >= d.lastModified) continue;
              const row = ctx.db
                .query<{ id: number }, [number, string, string, number, number, number]>(
                  `INSERT INTO synced_devices (user_id, sync_name, browser, last_modified, reported_by_profile_id, reported_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT (user_id, sync_name) DO UPDATE SET browser = ?3, last_modified = ?4,
                   reported_by_profile_id = ?5, reported_at = ?6
                 RETURNING id`,
                )
                .get(
                  principal.userId,
                  d.syncName,
                  browser,
                  d.lastModified,
                  principal.profileId,
                  now,
                );
              if (!row) throw new Error("synced device upsert returned no row");
              ctx.db.query("DELETE FROM synced_tabs WHERE synced_device_id = ?").run(row.id);
              const insert = ctx.db.query(
                "INSERT OR IGNORE INTO synced_tabs (synced_device_id, window_index, position, page_id) VALUES (?, ?, ?, ?)",
              );
              d.windows.forEach((w, wi) =>
                w.tabs.forEach((tab, ti) => {
                  if (!/^https?:\/\//i.test(tab.url) || !URL.canParse(tab.url)) return;
                  if (excludeLocalNetwork && isLocalNetworkHost(new URL(tab.url).hostname)) return;
                  insert.run(row.id, wi, ti, internPage(ctx.db, tab.url, tab.title ?? "").pageId);
                }),
              );
              updated++;
            }
          })();
          if (updated > 0) publishChanges(ctx, principal.userId, { kinds: ["tabs", "devices"] });
          return { updated };
        },
        { body: SyncedTabsSnapshot },
      )
      .get(
        "/icons/missing",
        ({ principal, query }) =>
          missingIcons(ctx.db, principal, query.after ?? "", query.limit ?? MAX_HOST_ICONS),
        {
          query: t.Object({
            after: t.Optional(t.String({ maxLength: 253 })),
            limit: t.Optional(t.Numeric({ minimum: 1, maximum: MAX_HOST_ICONS })),
          }),
        },
      )
      .put(
        "/icons",
        ({ principal, body }) => {
          const iconHosts = storeHostIcons(ctx.db, principal, body);
          if (iconHosts.length > 0)
            publishChanges(ctx, principal.userId, { kinds: ["visits", "tabs"], iconHosts });
          return { stored: iconHosts.length };
        },
        { body: HostIconsUpload },
      )
  );
}
