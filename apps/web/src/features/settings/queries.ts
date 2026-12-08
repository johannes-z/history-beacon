import { BROWSERS, type Browser } from "@hb/shared/telemetry";
import { queryOptions } from "@tanstack/react-query";
import { api, unwrap } from "../../app/api.ts";

const fetchDevices = () => unwrap(api.devices.get());

export const devicesQuery = queryOptions({
  queryKey: ["settings", "devices"],
  queryFn: fetchDevices,
});

export type DevicesData = Awaited<ReturnType<typeof fetchDevices>>;
export type Device = DevicesData["devices"][number];
export type Profile = DevicesData["profiles"][number];
export type ApiKey = DevicesData["apiKeys"][number];
export type SyncedDevice = DevicesData["syncedDevices"][number];

const DEFAULT_SYNC_INTERVAL_MS = 60_000;

/** A profile seen within 2× its sync interval is live (PLAN: Freshness); `now` is when the list was fetched. */
export function isLive(profile: Profile, now: number) {
  return (
    profile.lastSeenAt !== null &&
    now - profile.lastSeenAt <= 2 * (profile.syncIntervalMs ?? DEFAULT_SYNC_INTERVAL_MS)
  );
}

export function browserOf(value: string): Browser {
  return BROWSERS.find((b) => b === value) ?? "other";
}
