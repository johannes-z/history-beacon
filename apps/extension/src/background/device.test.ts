import { afterEach, describe, expect, test } from "bun:test";
import type { Browser } from "@hb/shared/telemetry";
import { installChrome } from "../testing/fakes.ts";
import { profileReport } from "./device.ts";

type Brand = { brand: string; version: string };

/** Sets the navigator signals a Chromium service worker exposes; omitted ones are absent. */
function environment(opts: {
  os: string;
  brands?: Brand[];
  platformVersion?: string;
  brave?: boolean;
}) {
  installChrome({ runtime: { getPlatformInfo: async () => ({ os: opts.os, arch: "x86-64" }) } });
  const uaData =
    opts.brands === undefined
      ? undefined
      : {
          brands: opts.brands,
          getHighEntropyValues: async (hints: string[]) =>
            hints.includes("platformVersion") && opts.platformVersion !== undefined
              ? { platformVersion: opts.platformVersion }
              : {},
        };
  const brave = opts.brave === undefined ? undefined : { isBrave: async () => opts.brave };
  Object.defineProperty(navigator, "userAgentData", { value: uaData, configurable: true });
  Object.defineProperty(navigator, "brave", { value: brave, configurable: true });
}

afterEach(() => {
  Reflect.deleteProperty(navigator, "userAgentData");
  Reflect.deleteProperty(navigator, "brave");
});

const notABrand: Brand = { brand: "Not)A;Brand", version: "99" };
const chromium: Brand = { brand: "Chromium", version: "143" };
const chrome: Brand = { brand: "Google Chrome", version: "143" };
const edge: Brand = { brand: "Microsoft Edge", version: "142" };

const report = () =>
  profileReport({
    deviceName: null,
    profileName: null,
    syncIntervalMs: 60_000,
    trackingEnabled: true,
  });

describe("detected device names", () => {
  const cases: [string, Parameters<typeof environment>[0], Browser, string, string][] = [
    [
      "Chrome on Windows 11",
      { os: "win", brands: [notABrand, chromium, chrome], platformVersion: "15.0.0" },
      "chrome",
      "143",
      "win",
    ],
    [
      "Chrome on Windows 10",
      { os: "win", brands: [chrome, chromium], platformVersion: "10.0.0" },
      "chrome",
      "143",
      "win",
    ],
    [
      "Edge on macOS",
      { os: "mac", brands: [chromium, edge, notABrand], platformVersion: "15.1" },
      "edge",
      "142",
      "mac",
    ],
    [
      "Brave on Linux",
      { os: "linux", brands: [chromium, notABrand], brave: true },
      "brave",
      "143",
      "linux",
    ],
    [
      "Opera on ChromeOS",
      { os: "cros", brands: [chromium, { brand: "Opera", version: "120" }] },
      "other",
      "120",
      "cros",
    ],
    ["Chrome on Windows", { os: "win", brands: [chrome] }, "chrome", "143", "win"],
    ["Chromium on Windows", { os: "win" }, "other", "", "win"],
    ["Chrome on Linux", { os: "linux", brands: [chrome], brave: false }, "chrome", "143", "linux"],
  ];
  for (const [name, env, browser, version, platform] of cases) {
    test(name, async () => {
      environment(env);
      expect(await report()).toEqual({
        detectedDeviceName: name,
        detectedProfileName: "Default",
        browser,
        browserVersion: version,
        platform,
        syncIntervalMs: 60_000,
        trackingEnabled: true,
      });
    });
  }
});

test("user overrides are sent next to the detected names", async () => {
  environment({ os: "mac", brands: [chrome] });
  const r = await profileReport({
    deviceName: "Studio",
    profileName: "Work",
    syncIntervalMs: 120_000,
    trackingEnabled: false,
  });
  expect(r).toMatchObject({
    detectedDeviceName: "Chrome on macOS",
    deviceName: "Studio",
    profileName: "Work",
    syncIntervalMs: 120_000,
    trackingEnabled: false,
  });
});
