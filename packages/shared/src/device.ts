import type { Browser } from "./telemetry.ts";

export type BrowserSignals = {
  isBrave: boolean;
  brands: readonly { brand: string; version: string }[];
  os: string;
  platformVersion: string | null;
};

const BROWSER_LABELS: Record<Browser, string> = {
  chrome: "Chrome",
  edge: "Edge",
  brave: "Brave",
  other: "Chromium",
};

const OS_LABELS: Record<string, string> = {
  mac: "macOS",
  linux: "Linux",
  cros: "ChromeOS",
  android: "Android",
  openbsd: "OpenBSD",
  fuchsia: "Fuchsia",
};

const GENERIC_BRANDS = /not.?a.?brand|chromium/i;

export function detectBrowser(s: BrowserSignals): {
  browser: Browser;
  label: string;
  version: string;
} {
  const find = (name: string) => s.brands.find((b) => b.brand === name);
  const chromium = find("Chromium");
  if (s.isBrave) return { browser: "brave", label: "Brave", version: chromium?.version ?? "" };
  const edge = find("Microsoft Edge");
  if (edge) return { browser: "edge", label: BROWSER_LABELS.edge, version: edge.version };
  const chrome = find("Google Chrome");
  if (chrome) return { browser: "chrome", label: BROWSER_LABELS.chrome, version: chrome.version };
  const other = s.brands.find((b) => !GENERIC_BRANDS.test(b.brand));
  return {
    browser: "other",
    label: other?.brand ?? BROWSER_LABELS.other,
    version: other?.version ?? chromium?.version ?? "",
  };
}

/** Microsoft maps platformVersion major ≥ 13 to Windows 11 and 1–10 to Windows 10. */
export function osLabel(os: string, platformVersion: string | null): string {
  if (os !== "win") return OS_LABELS[os] ?? os;
  const major = platformVersion ? Number(platformVersion.split(".")[0]) : Number.NaN;
  if (major >= 13) return "Windows 11";
  if (major >= 1) return "Windows 10";
  return "Windows";
}

export function detectedDeviceName(s: BrowserSignals): string {
  return `${detectBrowser(s).label} on ${osLabel(s.os, s.platformVersion)}`;
}
