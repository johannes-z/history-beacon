import { describe, expect, test } from "bun:test";
import { detectBrowser, detectedDeviceName, osLabel, type BrowserSignals } from "./device.ts";

const GENERIC = [
  { brand: "Not/A)Brand", version: "8" },
  { brand: "Chromium", version: "131" },
];

const signals = (patch: Partial<BrowserSignals>): BrowserSignals => ({
  isBrave: false,
  brands: GENERIC,
  os: "win",
  platformVersion: "15.0.0",
  ...patch,
});

describe("detectBrowser", () => {
  test("Brave is detected by its API, with the Chromium version", () => {
    expect(detectBrowser(signals({ isBrave: true }))).toEqual({
      browser: "brave",
      label: "Brave",
      version: "131",
    });
    expect(detectBrowser(signals({ isBrave: true, brands: [] })).version).toBe("");
  });

  test("Edge wins over Chrome regardless of brand order", () => {
    const brands = [
      { brand: "Google Chrome", version: "130" },
      ...GENERIC,
      { brand: "Microsoft Edge", version: "131" },
    ];
    expect(detectBrowser(signals({ brands }))).toEqual({
      browser: "edge",
      label: "Edge",
      version: "131",
    });
  });

  test("Chrome by its brand name", () => {
    const brands = [...GENERIC, { brand: "Google Chrome", version: "131" }];
    expect(detectBrowser(signals({ brands }))).toEqual({
      browser: "chrome",
      label: "Chrome",
      version: "131",
    });
  });

  test("another Chromium browser keeps its own brand name", () => {
    const brands = [
      { brand: "Not_A Brand", version: "24" },
      ...GENERIC,
      { brand: "Opera", version: "115" },
    ];
    expect(detectBrowser(signals({ brands }))).toEqual({
      browser: "other",
      label: "Opera",
      version: "115",
    });
  });

  test("only generic brands fall back to Chromium", () => {
    expect(detectBrowser(signals({}))).toEqual({
      browser: "other",
      label: "Chromium",
      version: "131",
    });
    expect(detectBrowser(signals({ brands: [] }))).toEqual({
      browser: "other",
      label: "Chromium",
      version: "",
    });
  });
});

describe("osLabel", () => {
  test.each([
    ["15.0.0", "Windows 11"],
    ["13.0.0", "Windows 11"],
    ["10.0.0", "Windows 10"],
    ["1.0.0", "Windows 10"],
    ["0.3.0", "Windows"],
    ["", "Windows"],
    ["unknown", "Windows"],
  ])("Windows platformVersion %p is %s", (version, label) => {
    expect(osLabel("win", version)).toBe(label);
  });

  test("Windows without a platform version", () => {
    expect(osLabel("win", null)).toBe("Windows");
  });

  test.each([
    ["mac", "macOS"],
    ["linux", "Linux"],
    ["cros", "ChromeOS"],
    ["android", "Android"],
    ["openbsd", "OpenBSD"],
    ["fuchsia", "Fuchsia"],
    ["haiku", "haiku"],
  ])("%s is %s", (os, label) => {
    expect(osLabel(os, "14.0")).toBe(label);
  });
});

describe("detectedDeviceName", () => {
  test("combines browser and OS", () => {
    expect(detectedDeviceName(signals({ isBrave: true, os: "mac", platformVersion: null }))).toBe(
      "Brave on macOS",
    );
    expect(detectedDeviceName(signals({ os: "cros" }))).toBe("Chromium on ChromeOS");
    expect(
      detectedDeviceName(
        signals({ brands: [{ brand: "Vivaldi", version: "7" }], platformVersion: "0.1.0" }),
      ),
    ).toBe("Vivaldi on Windows");
  });
});
