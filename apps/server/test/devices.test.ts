import { describe, expect, test } from "bun:test";
import { ev, setup, T0, type Client, type TestEnv } from "./helpers.ts";

type Devices = {
  devices: {
    id: number;
    kind: string;
    name: string;
    nameSource: string;
    detectedName: string | null;
    platform: string | null;
  }[];
  profiles: {
    id: number;
    deviceId: number;
    name: string;
    nameSource: string;
    browser: string;
    browserVersion: string;
    tracked: boolean;
  }[];
  apiKeys: { id: number; profileId: number; revokedAt: number | null }[];
  syncedDevices: {
    id: number;
    syncName: string;
    displayName: string | null;
    browser: string;
    lastModified: number;
    linkedDeviceId: number | null;
    hidden: boolean;
    tabCount: number;
    suggestedDeviceId: number | null;
    sameNameDeviceId: number | null;
  }[];
};

const devices = async (s: Client) => (await (await s.get("/api/v1/devices")).json()) as Devices;

async function twoDevices() {
  const env = setup();
  const { user, syncCode } = env.user();
  const a = await env.join(syncCode);
  const b = await env.join(syncCode, { browser: "edge" });
  const s = env.session(user.id);
  const list = await devices(s);
  return { env, s, a, b, user, syncCode, list };
}

const deviceNames = async (s: Client) => (await devices(s)).devices.map((d) => d.name);

describe("devices", () => {
  test("joins with the same detected name get a numeric suffix; the list is per user", async () => {
    const { env, list } = await twoDevices();
    expect(list.devices.map((d) => [d.name, d.kind, d.nameSource, d.detectedName])).toEqual([
      ["Chrome on Windows 11", "tracked", "auto", "Chrome on Windows 11"],
      ["Chrome on Windows 11 (2)", "tracked", "auto", "Chrome on Windows 11"],
    ]);
    expect(list.profiles.map((p) => [p.name, p.browser, p.browserVersion, p.tracked])).toEqual([
      ["Default", "chrome", "131", true],
      ["Default", "edge", "131", true],
    ]);
    expect(list.apiKeys).toHaveLength(2);
    const bob = env.session(env.user("bob").user.id);
    expect(await devices(bob)).toEqual({
      devices: [],
      profiles: [],
      apiKeys: [],
      syncedDevices: [],
    });
  });

  test("rename: user source, clashes are 409 (case-insensitive), validation 422, others' 404", async () => {
    const { env, s, list } = await twoDevices();
    const [d1, d2] = list.devices;
    expect((await s.send("PUT", `/api/v1/devices/${d1?.id}`, { name: "  Desk  " })).status).toBe(
      200,
    );
    expect((await devices(s)).devices.find((d) => d.id === d1?.id)).toMatchObject({
      name: "Desk",
      nameSource: "user",
    });
    const clash = await s.send("PUT", `/api/v1/devices/${d2?.id}`, { name: "DESK" });
    expect([clash.status, await clash.json()]).toEqual([409, { code: "name_taken" }]);
    expect((await s.send("PUT", `/api/v1/devices/${d1?.id}`, { name: "desk" })).status).toBe(200);
    expect((await s.send("PUT", `/api/v1/devices/${d1?.id}`, { name: "" })).status).toBe(422);
    expect(
      (await s.send("PUT", `/api/v1/devices/${d1?.id}`, { name: "x".repeat(121) })).status,
    ).toBe(422);
    const bob = env.session(env.user("bob").user.id);
    expect((await bob.send("PUT", `/api/v1/devices/${d1?.id}`, { name: "Mine" })).status).toBe(404);
    expect((await bob.send("POST", `/api/v1/devices/${d1?.id}/reset-name`)).status).toBe(404);
    expect(await deviceNames(s)).toEqual(["Chrome on Windows 11 (2)", "desk"]);
  });

  test("reset to the detected name; previous names stay searchable as aliases", async () => {
    const { env, s, a, list } = await twoDevices();
    await env.send(a, [ev.sessionStart("s1", T0), ev.visit("v1", T0, "https://a.com/")]);
    const id = list.devices[0]?.id;
    await s.send("PUT", `/api/v1/devices/${id}`, { name: "Work laptop" });
    await s.send("PUT", `/api/v1/devices/${id}`, { name: "Home PC" });
    expect((await s.send("POST", `/api/v1/devices/${id}/reset-name`)).status).toBe(200);
    expect((await devices(s)).devices.find((d) => d.id === id)).toMatchObject({
      name: "Chrome on Windows 11",
      nameSource: "auto",
    });
    for (const q of ['device:"work laptop"', 'device:"home pc"', 'device:"chrome on windows 11"']) {
      const res = (await (await s.get(`/api/v1/visits?q=${encodeURIComponent(q)}`)).json()) as {
        items: { deviceName: string }[];
      };
      expect([q, res.items.map((i) => i.deviceName)]).toEqual([q, ["Chrome on Windows 11"]]);
    }
    expect(env.db.query("SELECT name FROM device_aliases ORDER BY name").all()).toEqual([
      { name: "Home PC" },
      { name: "Work laptop" },
    ]);
  });

  test("reset to a detected name that another device now has gets a suffix", async () => {
    const { s, list } = await twoDevices();
    const [d1, d2] = list.devices;
    await s.send("PUT", `/api/v1/devices/${d1?.id}`, { name: "Desk" });
    await s.send("PUT", `/api/v1/devices/${d2?.id}`, { name: "Chrome on Windows 11" });
    await s.send("POST", `/api/v1/devices/${d1?.id}/reset-name`);
    expect(await deviceNames(s)).toEqual(["Chrome on Windows 11", "Chrome on Windows 11 (2)"]);
  });

  test("removing a device needs a fresh login and deletes its profiles, keys and history", async () => {
    const { env, s, a, user, list } = await twoDevices();
    await env.send(a, [
      ev.sessionStart("s1", T0),
      ev.visit("v1", T0, "https://only-here.example/"),
      ev.interval(T0, T0 + 1000, "active", "v1"),
    ]);
    const id = list.devices[0]?.id;
    const stale = env.session(user.id, "oidc", T0 - 3_600_000);
    expect((await stale.send("DELETE", `/api/v1/devices/${id}`)).status).toBe(403);
    const bob = env.session(env.user("bob").user.id);
    expect((await bob.send("DELETE", `/api/v1/devices/${id}`)).status).toBe(404);
    expect((await s.send("DELETE", `/api/v1/devices/${id}`)).status).toBe(200);
    expect((await s.send("DELETE", `/api/v1/devices/${id}`)).status).toBe(404);
    expect(await deviceNames(s)).toEqual(["Chrome on Windows 11 (2)"]);
    expect((await env.ingest(a.apiKey, "/api/v1/ingest/hello")).status).toBe(401);
    expect([env.count("visits"), env.count("activity_intervals"), env.count("urls")]).toEqual([
      0, 0, 0,
    ]);
  });
});

describe("browser profiles", () => {
  test("rename, and other users' profiles are 404", async () => {
    const { env, s, a, list } = await twoDevices();
    const id = list.profiles[0]?.id;
    expect((await s.send("PUT", `/api/v1/profiles/${id}`, { name: " Work " })).status).toBe(200);
    expect((await devices(s)).profiles[0]).toMatchObject({ name: "Work", nameSource: "user" });
    const hello = (await (await env.ingest(a.apiKey, "/api/v1/ingest/hello")).json()) as {
      profile: { name: string };
    };
    expect(hello.profile.name).toBe("Work");
    const bob = env.session(env.user("bob").user.id);
    expect((await bob.send("PUT", `/api/v1/profiles/${id}`, { name: "Mine" })).status).toBe(404);
    expect((await s.send("PUT", `/api/v1/profiles/${id}`, { name: "" })).status).toBe(422);
  });

  test("move to an existing device removes the device left without profiles", async () => {
    const { env, s, a, b, list } = await twoDevices();
    await env.send(b, [ev.sessionStart("s1", T0), ev.visit("v1", T0, "https://a.com/")]);
    const [d1] = list.devices;
    const p2 = list.profiles[1]?.id;
    const res = await s.send("PUT", `/api/v1/profiles/${p2}/device`, { deviceId: d1?.id });
    expect(await res.json()).toEqual({ ok: true, deviceId: d1?.id });
    const after = await devices(s);
    expect(after.devices.map((d) => d.name)).toEqual(["Chrome on Windows 11"]);
    expect(after.profiles.every((p) => p.deviceId === d1?.id)).toBe(true);
    // History moves with the profile; the keys keep working.
    const visits = (await (await s.get("/api/v1/visits")).json()) as {
      items: { deviceName: string }[];
    };
    expect(visits.items.map((v) => v.deviceName)).toEqual(["Chrome on Windows 11"]);
    expect((await env.ingest(a.apiKey, "/api/v1/ingest/hello")).status).toBe(200);
    expect((await env.ingest(b.apiKey, "/api/v1/ingest/hello")).status).toBe(200);
  });

  test("move to a new device", async () => {
    const { s, list } = await twoDevices();
    const p1 = list.profiles[0]?.id;
    const res = (await (
      await s.send("PUT", `/api/v1/profiles/${p1}/device`, { newDeviceName: "Laptop" })
    ).json()) as { deviceId: number };
    const after = await devices(s);
    expect(after.devices.map((d) => d.name).sort()).toEqual(["Chrome on Windows 11 (2)", "Laptop"]);
    expect(after.profiles.find((p) => p.id === p1)?.deviceId).toBe(res.deviceId);
  });

  test("moves to another user's or the synced placeholder device, or of placeholder profiles, are 404", async () => {
    const { env, s, a, list } = await twoDevices();
    await env.send(a, [ev.detached("y1", T0, "https://phone.example/", "synced")]);
    const placeholder = (await devices(s)).devices.find((d) => d.kind === "synced");
    const syncedProfile = (await devices(s)).profiles.find((p) => !p.tracked);
    const p1 = list.profiles[0]?.id;
    const bob = env.user("bob");
    await env.join(bob.syncCode);
    const bobSession = env.session(bob.user.id);
    const bobDevice = (await devices(bobSession)).devices[0]?.id;
    for (const [profile, body] of [
      [p1, { deviceId: placeholder?.id }],
      [p1, { deviceId: bobDevice }],
      [syncedProfile?.id, { deviceId: list.devices[0]?.id }],
    ] as const) {
      expect((await s.send("PUT", `/api/v1/profiles/${profile}/device`, body)).status).toBe(404);
    }
    expect(
      (await bobSession.send("PUT", `/api/v1/profiles/${p1}/device`, { deviceId: bobDevice }))
        .status,
    ).toBe(404);
    expect((await devices(bobSession)).devices).toHaveLength(1);
  });
});

describe("extension profile reports", () => {
  const report = (extra: Record<string, unknown> = {}) => ({
    detectedDeviceName: "Edge on Windows 11",
    detectedProfileName: "Work",
    browser: "edge",
    browserVersion: "132",
    platform: "win",
    ...extra,
  });
  const put = (env: TestEnv, apiKey: string, body: unknown) =>
    env.ingest(apiKey, "/api/v1/ingest/profile", { method: "PUT", json: body });

  test("detected names replace names only while they are automatic", async () => {
    const { env, s, a, list } = await twoDevices();
    const res = await put(env, a.apiKey, report());
    expect(await res.json()).toMatchObject({
      device: { name: "Edge on Windows 11" },
      profile: { name: "Work" },
    });
    expect((await devices(s)).profiles[0]).toMatchObject({
      browser: "edge",
      browserVersion: "132",
    });
    await s.send("PUT", `/api/v1/devices/${list.devices[0]?.id}`, { name: "Desk" });
    await s.send("PUT", `/api/v1/profiles/${list.profiles[0]?.id}`, { name: "Mine" });
    const kept = await put(env, a.apiKey, report({ detectedDeviceName: "Edge on Windows 10" }));
    expect(await kept.json()).toMatchObject({
      device: { name: "Desk" },
      profile: { name: "Mine" },
    });
    expect((await devices(s)).devices.find((d) => d.name === "Desk")?.detectedName).toBe(
      "Edge on Windows 10",
    );
  });

  test("a user override from the extension renames; a clash is 409", async () => {
    const { env, s, a } = await twoDevices();
    const res = await put(env, a.apiKey, report({ deviceName: "Laptop", profileName: "Private" }));
    expect(await res.json()).toMatchObject({
      device: { name: "Laptop" },
      profile: { name: "Private" },
    });
    expect((await devices(s)).devices.find((d) => d.name === "Laptop")?.nameSource).toBe("user");
    const clash = await put(env, a.apiKey, report({ deviceName: "chrome on windows 11 (2)" }));
    expect(clash.status).toBe(409);
    expect((await put(env, a.apiKey, { ...report(), browser: "netscape" })).status).toBe(422);
  });
});

describe("synced devices", () => {
  const snapshot = (env: TestEnv, apiKey: string, devicesBody: unknown[]) =>
    env.ingest(apiKey, "/api/v1/ingest/synced-tabs", {
      method: "PUT",
      json: { devices: devicesBody },
    });
  const tabsOf = (urls: string[]) => [{ tabs: urls.map((url) => ({ url, title: url })) }];

  async function withSynced() {
    const ctx = await twoDevices();
    const { env, a } = ctx;
    await env.send(a, [
      ev.sessionStart("s1", T0),
      ...["https://a.com/", "https://b.com/", "https://c.com/", "https://d.com/"].map((u, i) =>
        ev.visit(`v${i}`, T0 + i * 1000, u),
      ),
    ]);
    await snapshot(env, a.apiKey, [
      {
        syncName: "DESKTOP-1",
        lastModified: T0,
        windows: tabsOf([
          "https://a.com/",
          "https://b.com/",
          "https://c.com/",
          "https://d.com/",
          "https://e.com/",
        ]),
      },
      {
        syncName: "Pixel 9",
        lastModified: T0 + 1,
        windows: [
          ...tabsOf([
            "https://a.com/",
            "https://b.com/",
            "https://x.com/",
            "https://y.com/",
            "https://z.com/",
          ]),
          ...tabsOf(["https://phone.example/", "chrome://settings", "javascript:alert(1)"]),
        ],
      },
    ]);
    return ctx;
  }

  test("snapshots are listed with tab counts, dropping non-http tabs; suggestions need ≥ 80 % overlap", async () => {
    const { s, list } = await withSynced();
    const synced = (await devices(s)).syncedDevices;
    expect(
      synced.map((d) => [d.syncName, d.browser, d.tabCount, d.suggestedDeviceId, d.hidden]),
    ).toEqual([
      ["Pixel 9", "chrome", 6, null, false],
      ["DESKTOP-1", "chrome", 5, list.devices[0]?.id ?? -1, false],
    ]);
  });

  test("rename, link, unlink, hide and show control the open-tabs panel", async () => {
    const { env, s, list } = await withSynced();
    const synced = (await devices(s)).syncedDevices;
    const pixel = synced.find((d) => d.syncName === "Pixel 9")?.id;
    const desktop = synced.find((d) => d.syncName === "DESKTOP-1")?.id;
    const panel = async () =>
      (
        (await (await s.get("/api/v1/tabs/open")).json()) as {
          synced: { name: string; windows: { tabs: { url: string }[] }[] }[];
        }
      ).synced;
    expect((await panel()).map((d) => d.name)).toEqual(["Pixel 9", "DESKTOP-1"]);
    expect((await panel())[0]?.windows.map((w) => w.tabs.length)).toEqual([5, 1]);

    expect(
      (await s.send("PUT", `/api/v1/synced-devices/${pixel}`, { displayName: "My phone" })).status,
    ).toBe(200);
    expect(
      (
        await s.send("PUT", `/api/v1/synced-devices/${desktop}`, {
          linkedDeviceId: list.devices[0]?.id,
        })
      ).status,
    ).toBe(200);
    expect((await panel()).map((d) => d.name)).toEqual(["My phone"]);
    await s.send("PUT", `/api/v1/synced-devices/${pixel}`, { hidden: true });
    expect(await panel()).toEqual([]);
    await s.send("PUT", `/api/v1/synced-devices/${pixel}`, { hidden: false, displayName: null });
    await s.send("PUT", `/api/v1/synced-devices/${desktop}`, { linkedDeviceId: null });
    expect((await panel()).map((d) => d.name)).toEqual(["Pixel 9", "DESKTOP-1"]);
    const listed = (await devices(s)).syncedDevices.find((d) => d.id === desktop);
    expect(listed).toMatchObject({ linkedDeviceId: null, displayName: null, hidden: false });

    // Linking to an unknown or another user's device is refused.
    const bob = env.user("bob");
    await env.join(bob.syncCode);
    const bobSession = env.session(bob.user.id);
    const bobDevice = (await devices(bobSession)).devices[0]?.id;
    for (const linkedDeviceId of [bobDevice, 999_999]) {
      const r = await s.send("PUT", `/api/v1/synced-devices/${desktop}`, { linkedDeviceId });
      expect([r.status, await r.json()]).toEqual([404, { code: "unknown_device" }]);
    }
    expect(
      (await bobSession.send("PUT", `/api/v1/synced-devices/${pixel}`, { hidden: true })).status,
    ).toBe(404);
    expect((await panel()).length).toBe(2);
    expect((await s.send("PUT", `/api/v1/synced-devices/${pixel}`, { hidden: "yes" })).status).toBe(
      422,
    );
  });

  test("a synced device named like a tracked device is hidden from the open-tabs panel", async () => {
    const { s, list } = await withSynced();
    const tracked = list.devices[0]?.id ?? -1;
    const panelNames = async () =>
      (
        (await (await s.get("/api/v1/tabs/open")).json()) as { synced: { name: string }[] }
      ).synced.map((d) => d.name);
    const sameName = async () =>
      (await devices(s)).syncedDevices.map((d) => [d.syncName, d.sameNameDeviceId]);

    expect((await s.send("PUT", `/api/v1/devices/${tracked}`, { name: "desktop-1" })).status).toBe(
      200,
    );
    expect(await panelNames()).toEqual(["Pixel 9"]);
    expect(await sameName()).toEqual([
      ["Pixel 9", null],
      ["DESKTOP-1", tracked],
    ]);

    // A qualifier after a space still names the same computer; another word doesn't.
    await s.send("PUT", `/api/v1/devices/${tracked}`, { name: "DESKTOP-1 (Brave)" });
    expect(await panelNames()).toEqual(["Pixel 9"]);
    await s.send("PUT", `/api/v1/devices/${tracked}`, { name: "DESKTOP-10" });
    expect(await panelNames()).toEqual(["Pixel 9", "DESKTOP-1"]);
    await s.send("PUT", `/api/v1/devices/${tracked}`, { name: "desktop-1" });

    // A name override on the synced device sets the two apart again.
    const desktop = (await devices(s)).syncedDevices.find((d) => d.syncName === "DESKTOP-1")?.id;
    await s.send("PUT", `/api/v1/synced-devices/${desktop}`, { displayName: "Old desktop" });
    expect(await panelNames()).toEqual(["Pixel 9", "Old desktop"]);
    expect(await sameName()).toEqual([
      ["Pixel 9", null],
      ["DESKTOP-1", null],
    ]);
  });

  test("a synced device linked to a removed device shows up again", async () => {
    const { s, list } = await withSynced();
    const desktop = (await devices(s)).syncedDevices.find((d) => d.syncName === "DESKTOP-1")?.id;
    await s.send("PUT", `/api/v1/synced-devices/${desktop}`, {
      linkedDeviceId: list.devices[1]?.id,
    });
    await s.send("DELETE", `/api/v1/devices/${list.devices[1]?.id}`);
    expect(
      (await devices(s)).syncedDevices.find((d) => d.id === desktop)?.linkedDeviceId,
    ).toBeNull();
  });

  test("snapshots are per user", async () => {
    const { env } = await withSynced();
    const bob = env.session(env.user("bob").user.id);
    expect((await devices(bob)).syncedDevices).toEqual([]);
    expect(
      ((await (await bob.get("/api/v1/tabs/open")).json()) as { synced: unknown[] }).synced,
    ).toEqual([]);
  });

  test("a newer snapshot replaces the tabs; snapshot bodies are validated", async () => {
    const { env, s, a } = await withSynced();
    const res = await snapshot(env, a.apiKey, [
      { syncName: "Pixel 9", lastModified: T0 + 5, windows: tabsOf(["https://new.example/"]) },
    ]);
    expect(await res.json()).toEqual({ updated: 1 });
    expect((await devices(s)).syncedDevices.find((d) => d.syncName === "Pixel 9")).toMatchObject({
      tabCount: 1,
      lastModified: T0 + 5,
    });
    expect(
      (await snapshot(env, a.apiKey, [{ syncName: "", lastModified: T0, windows: [] }])).status,
    ).toBe(422);
  });
});
