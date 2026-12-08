import { HttpError, JoinDevices, Joined, requestJson } from "../../api.ts";
import { profileReport } from "../../background/device.ts";
import { ask } from "../../messages.ts";
import { getSettings, updateSettings, updateStatus } from "../../store/settings.ts";

export type JoinDevice = { id: number; name: string };

/** https anywhere; plain http only for this machine (matches the server's ALLOW_INSECURE_LOCALHOST). */
export function parseServerUrl(input: string): string | null {
  const raw = /^[a-z]+:\/\//i.test(input.trim()) ? input.trim() : `https://${input.trim()}`;
  if (!URL.canParse(raw)) return null;
  const url = new URL(raw);
  const loopback =
    url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
  if (url.protocol === "https:" || (url.protocol === "http:" && loopback)) return url.origin;
  return null;
}

/** Must run first in a click handler: Chrome only shows the permission prompt during a user gesture. */
export async function requestHostAccess(origin: string): Promise<boolean> {
  return chrome.permissions.request({ origins: [`${origin}/*`] });
}

export async function joinDevices(origin: string, syncCode: string): Promise<JoinDevice[]> {
  const res = await requestJson(`${origin}/api/v1/ingest/join/devices`, JoinDevices, {
    method: "POST",
    body: { syncCode: syncCode.trim() },
  });
  return res.body?.devices ?? [];
}

/** deviceId null creates a new device named after this computer. */
export async function join(
  origin: string,
  syncCode: string,
  deviceId: number | null,
): Promise<void> {
  const settings = await getSettings();
  const profile = await profileReport({
    deviceName: settings.deviceNameOverride,
    profileName: settings.profileNameOverride,
    syncIntervalMs: settings.syncIntervalSec * 1000,
    trackingEnabled: true,
  });
  const res = await requestJson(`${origin}/api/v1/ingest/join`, Joined, {
    method: "POST",
    body: {
      syncCode: syncCode.trim(),
      installationId: settings.installationId,
      profile,
      ...(deviceId === null ? {} : { deviceId }),
    },
  });
  if (!res.body) throw new HttpError(res.status, "invalid_response", null);
  await updateSettings({ serverUrl: origin, apiKey: res.body.apiKey });
  await ask({ type: "connected" });
}

export async function disconnect(): Promise<void> {
  await updateSettings({ apiKey: null });
  await updateStatus({
    connection: "unconfigured",
    deviceName: null,
    profileName: null,
    lastError: null,
    nextAttemptAt: null,
  });
  await ask({ type: "settingsChanged" });
}
