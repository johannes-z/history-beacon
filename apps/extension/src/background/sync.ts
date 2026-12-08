import { parseDisplay } from "@hb/shared/preferences";
import { IngestResponse, type OutgoingBatch } from "@hb/shared/telemetry";
import { api, Hello, HttpError, IngestConfig } from "../api.ts";
import { applyResults, expireOld, pendingBatch } from "../store/db.ts";
import {
  getServerConfig,
  getSettings,
  getStatus,
  serverOrigin,
  setServerConfig,
  updateSettings,
  updateStatus,
  type Settings,
} from "../store/settings.ts";
import { profileReport } from "./device.ts";

const MIN_BACKOFF_MS = 30_000;
const MAX_BACKOFF_MS = 3_600_000;
const MAX_BATCHES_PER_FLUSH = 20;

function fullJitter(backoffMs: number) {
  return Math.round(Math.random() * backoffMs);
}

/** Classifies a failure: auth errors disconnect, 429 honors Retry-After, everything else backs off. */
async function recordFailure(err: unknown, now: number) {
  const status = await getStatus();
  if (err instanceof HttpError && (err.status === 401 || err.status === 403)) {
    await updateStatus({
      connection: "disconnected",
      lastError: err.code ?? `HTTP ${err.status}`,
      nextAttemptAt: null,
    });
    return;
  }
  const backoffMs = Math.min(MAX_BACKOFF_MS, Math.max(MIN_BACKOFF_MS, status.backoffMs * 2));
  const wait =
    err instanceof HttpError && err.status === 429 && err.retryAfterS
      ? err.retryAfterS * 1000
      : fullJitter(backoffMs);
  await updateStatus({
    connection: "error",
    lastError: err instanceof Error ? err.message : String(err),
    backoffMs,
    nextAttemptAt: now + Math.max(wait, 1000),
  });
}

type FlushResult = { sent: number; configChanged: boolean };

/** Sends queued events in batches. Never throws for delivery failures: they're recorded in the status. */
export async function flush(opts: { manual: boolean }): Promise<FlushResult> {
  let settings = await getSettings();
  const status = await getStatus();
  const now = Date.now();
  if (!settings.apiKey || !serverOrigin(settings)) return { sent: 0, configChanged: false };
  if (status.connection === "disconnected") return { sent: 0, configChanged: false };
  if (!opts.manual && status.nextAttemptAt !== null && status.nextAttemptAt > now)
    return { sent: 0, configChanged: false };

  await expireOld(settings.maxQueueAgeDays * 86_400_000, now);
  let sent = 0;
  let configChanged = false;
  try {
    configChanged = await refreshConfig(settings);
    for (let i = 0; i < MAX_BATCHES_PER_FLUSH; i++) {
      const items = await pendingBatch(settings.batchSize);
      if (items.length === 0) break;
      const batch: OutgoingBatch = {
        installationId: settings.installationId,
        sentAt: Date.now(),
        events: items.map((it) => it.payload),
      };
      try {
        const res = await api(settings, IngestResponse, {
          method: "POST",
          path: "/ingest/events",
          body: batch,
        });
        await applyResults(
          items,
          res.body?.results ?? [],
          Date.now(),
          settings.deferredMaxAgeHours * 3_600_000,
        );
        sent += items.length;
        const progressed = res.body?.results.some((r) => r.status !== "deferred") ?? false;
        if (!progressed) break;
      } catch (err) {
        if (err instanceof HttpError && err.status === 413 && settings.batchSize > 1) {
          settings = await updateSettings({
            batchSize: Math.max(1, Math.floor(settings.batchSize / 2)),
          });
          continue;
        }
        throw err;
      }
    }
    await updateStatus({
      connection: "connected",
      lastSuccessAt: Date.now(),
      lastError: null,
      backoffMs: 0,
      nextAttemptAt: null,
    });
  } catch (err) {
    await recordFailure(err, Date.now());
  }
  return { sent, configChanged };
}

/** Pulls server rules and display preferences (ETag); also marks this profile as seen for the "Live" badge. */
export async function refreshConfig(settings: Settings): Promise<boolean> {
  const cached = await getServerConfig();
  const res = await api(settings, IngestConfig, {
    method: "GET",
    path: "/ingest/config",
    headers: cached?.etag ? { "if-none-match": cached.etag } : {},
  });
  if (res.status === 304 || !res.body) return false;
  await setServerConfig({
    rules: res.body.rules,
    display: parseDisplay(res.body.display),
    publicUrl: res.body.publicUrl,
    etag: res.headers.get("etag"),
  });
  return JSON.stringify(cached?.rules) !== JSON.stringify(res.body.rules);
}

export async function reportProfile(trackingEnabled: boolean): Promise<void> {
  const settings = await getSettings();
  const report = await profileReport({
    deviceName: settings.deviceNameOverride,
    profileName: settings.profileNameOverride,
    syncIntervalMs: settings.syncIntervalSec * 1000,
    trackingEnabled,
  });
  const res = await api(settings, Hello, { method: "PUT", path: "/ingest/profile", body: report });
  if (res.body)
    await updateStatus({ deviceName: res.body.device.name, profileName: res.body.profile.name });
  // Overrides are applied once; the server is the source of truth for names afterwards.
  if (settings.deviceNameOverride || settings.profileNameOverride) {
    await updateSettings({ deviceNameOverride: null, profileNameOverride: null });
  }
}
