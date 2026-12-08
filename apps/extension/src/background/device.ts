import { detectBrowser, detectedDeviceName, type BrowserSignals } from "@hb/shared/device";
import type { ProfileReport } from "@hb/shared/telemetry";

type UAData = {
  brands: { brand: string; version: string }[];
  getHighEntropyValues(hints: string[]): Promise<{ platformVersion?: string }>;
};
declare global {
  interface Navigator {
    userAgentData?: UAData;
    brave?: { isBrave(): Promise<boolean> };
  }
}

/** userAgentData and navigator.brave may be missing in a service worker; detection then degrades gracefully. */
async function browserSignals(): Promise<BrowserSignals> {
  const platform = await chrome.runtime.getPlatformInfo();
  const isBrave = (await navigator.brave?.isBrave()) ?? false;
  const brands = navigator.userAgentData?.brands ?? [];
  const high = await navigator.userAgentData?.getHighEntropyValues(["platformVersion"]);
  return { isBrave, brands, os: platform.os, platformVersion: high?.platformVersion ?? null };
}

export async function profileReport(overrides: {
  deviceName: string | null;
  profileName: string | null;
  syncIntervalMs: number;
  trackingEnabled: boolean;
}): Promise<ProfileReport> {
  const signals = await browserSignals();
  const browser = detectBrowser(signals);
  return {
    detectedDeviceName: detectedDeviceName(signals),
    detectedProfileName: "Default",
    browser: browser.browser,
    browserVersion: browser.version,
    platform: signals.os,
    syncIntervalMs: overrides.syncIntervalMs,
    trackingEnabled: overrides.trackingEnabled,
    ...(overrides.deviceName ? { deviceName: overrides.deviceName } : {}),
    ...(overrides.profileName ? { profileName: overrides.profileName } : {}),
  };
}
