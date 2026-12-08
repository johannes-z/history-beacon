import type { DisplayPreferences } from "@hb/shared/preferences";
import type { PrivacyRules } from "@hb/shared/url";

/** Stored in chrome.storage.local only (never sync storage); readable by extension pages and the worker. */
export type Settings = {
  installationId: string;
  /** First run of this installation: an import ends here, live tracking covers the time after. */
  trackingStartedAt: number;
  serverUrl: string | null;
  apiKey: string | null;
  idleSeconds: number;
  syncIntervalSec: number;
  batchSize: number;
  maxQueueEvents: number;
  maxQueueAgeDays: number;
  deferredMaxAgeHours: number;
  localRules: PrivacyRules;
  /** Names typed by the user; sent with nameSource user. */
  deviceNameOverride: string | null;
  profileNameOverride: string | null;
  /** Debug only: logs normalized tracker inputs for fixtures. */
  recordFixtures: boolean;
};

export type ServerConfig = {
  rules: PrivacyRules;
  display: DisplayPreferences;
  publicUrl: string;
  etag: string | null;
};

export type SyncStatus = {
  connection: "unconfigured" | "connected" | "disconnected" | "error";
  deviceName: string | null;
  profileName: string | null;
  lastSuccessAt: number | null;
  lastError: string | null;
  nextAttemptAt: number | null;
  backoffMs: number;
  lastRuntimeError: string | null;
};

export const DEFAULT_SETTINGS: Omit<Settings, "installationId" | "trackingStartedAt"> = {
  serverUrl: null,
  apiKey: null,
  idleSeconds: 60,
  syncIntervalSec: 60,
  batchSize: 200,
  maxQueueEvents: 100_000,
  maxQueueAgeDays: 90,
  deferredMaxAgeHours: 24,
  // Neutral under mergeRules (union of exclusions, every keepFragment, some excludeLocalNetwork): the server decides.
  localRules: { exclusions: [], allowedParams: [], keepFragment: true, excludeLocalNetwork: false },
  deviceNameOverride: null,
  profileNameOverride: null,
  recordFixtures: false,
};

export const DEFAULT_STATUS: SyncStatus = {
  connection: "unconfigured",
  deviceName: null,
  profileName: null,
  lastSuccessAt: null,
  lastError: null,
  nextAttemptAt: null,
  backoffMs: 0,
  lastRuntimeError: null,
};

type Stored = {
  settings?: Partial<Settings>;
  serverConfig?: ServerConfig;
  status?: Partial<SyncStatus>;
};

async function stored(): Promise<Stored> {
  return chrome.storage.local.get(["settings", "serverConfig", "status"]);
}

export async function getSettings(): Promise<Settings> {
  const s = (await stored()).settings ?? {};
  if (!s.installationId || !s.trackingStartedAt) {
    s.installationId ??= crypto.randomUUID();
    s.trackingStartedAt ??= Date.now();
    await chrome.storage.local.set({ settings: s });
  }
  return {
    ...DEFAULT_SETTINGS,
    ...s,
    installationId: s.installationId,
    trackingStartedAt: s.trackingStartedAt,
  };
}

export async function updateSettings(
  patch: Partial<Omit<Settings, "installationId" | "trackingStartedAt">>,
): Promise<Settings> {
  const next = { ...(await getSettings()), ...patch };
  await chrome.storage.local.set({ settings: next });
  return next;
}

export async function getServerConfig(): Promise<ServerConfig | null> {
  return (await stored()).serverConfig ?? null;
}

export async function setServerConfig(config: ServerConfig | null): Promise<void> {
  if (config) await chrome.storage.local.set({ serverConfig: config });
  else await chrome.storage.local.remove("serverConfig");
}

export async function getStatus(): Promise<SyncStatus> {
  return { ...DEFAULT_STATUS, ...(await stored()).status };
}

export async function updateStatus(patch: Partial<SyncStatus>): Promise<SyncStatus> {
  const next = { ...(await getStatus()), ...patch };
  await chrome.storage.local.set({ status: next });
  return next;
}

export function serverOrigin(settings: Pick<Settings, "serverUrl">): string | null {
  return settings.serverUrl && URL.canParse(settings.serverUrl)
    ? new URL(settings.serverUrl).origin
    : null;
}
