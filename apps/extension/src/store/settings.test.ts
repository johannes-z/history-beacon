import { beforeEach, describe, expect, test } from "bun:test";
import { DEFAULT_DISPLAY } from "@hb/shared/preferences";
import { DEFAULT_PRIVACY_RULES, mergeRules, type PrivacyRules } from "@hb/shared/url";
import { installChrome } from "../testing/fakes.ts";
import {
  DEFAULT_SETTINGS,
  DEFAULT_STATUS,
  getServerConfig,
  getSettings,
  getStatus,
  serverOrigin,
  setServerConfig,
  updateSettings,
  updateStatus,
} from "./settings.ts";

test("default local rules leave fragment and local-network choices to the server", () => {
  for (const keepFragment of [true, false]) {
    for (const excludeLocalNetwork of [true, false]) {
      const server: PrivacyRules = {
        exclusions: [],
        allowedParams: [],
        keepFragment,
        excludeLocalNetwork,
      };
      const merged = mergeRules(DEFAULT_SETTINGS.localRules, server);
      expect(merged.keepFragment).toBe(keepFragment);
      expect(merged.excludeLocalNetwork).toBe(excludeLocalNetwork);
    }
  }
});

describe("stored settings", () => {
  beforeEach(() => {
    installChrome({});
  });

  test("the installation id and tracking start are created once and then kept", async () => {
    const first = await getSettings();
    expect(first).toMatchObject(DEFAULT_SETTINGS);
    expect(first.installationId).toMatch(/^[0-9a-f-]{36}$/);
    const second = await getSettings();
    expect(second.installationId).toBe(first.installationId);
    expect(second.trackingStartedAt).toBe(first.trackingStartedAt);
  });

  test("updates are persisted, merged with defaults and never replace the identity", async () => {
    const { installationId } = await getSettings();
    await updateSettings({ serverUrl: "https://hb.example", batchSize: 50 });
    expect(await getSettings()).toMatchObject({
      installationId,
      serverUrl: "https://hb.example",
      batchSize: 50,
      idleSeconds: DEFAULT_SETTINGS.idleSeconds,
    });
  });

  test("settings stored by an older version get defaults for new fields", async () => {
    const fake = installChrome({});
    await fake.storage.local.set({
      settings: { installationId: "inst-1234", trackingStartedAt: 5, apiKey: "k" },
    });
    expect(await getSettings()).toMatchObject({
      ...DEFAULT_SETTINGS,
      installationId: "inst-1234",
      trackingStartedAt: 5,
      apiKey: "k",
    });
  });

  test("status starts from defaults and merges patches", async () => {
    expect(await getStatus()).toEqual(DEFAULT_STATUS);
    await updateStatus({ connection: "error", backoffMs: 30_000 });
    await updateStatus({ lastError: "boom" });
    expect(await getStatus()).toEqual({
      ...DEFAULT_STATUS,
      connection: "error",
      backoffMs: 30_000,
      lastError: "boom",
    });
  });

  test("server config can be stored and cleared", async () => {
    const config = {
      rules: DEFAULT_PRIVACY_RULES,
      display: DEFAULT_DISPLAY,
      publicUrl: "https://hb.example",
      etag: '"1"',
    };
    await setServerConfig(config);
    expect(await getServerConfig()).toEqual(config);
    await setServerConfig(null);
    expect(await getServerConfig()).toBeNull();
  });
});

test("serverOrigin keeps only the origin of a valid URL", () => {
  expect(serverOrigin({ serverUrl: "https://hb.example:8443/some/path?x=1" })).toBe(
    "https://hb.example:8443",
  );
  expect(serverOrigin({ serverUrl: "not a url" })).toBeNull();
  expect(serverOrigin({ serverUrl: null })).toBeNull();
});
