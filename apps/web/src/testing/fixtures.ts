import type { useMe } from "../app/session.ts";
import type { useVisit, Visit } from "../features/history/queries.ts";
import type { DevicesData } from "../features/settings/queries.ts";

export type Me = NonNullable<ReturnType<typeof useMe>["data"]>;
export type VisitDetail = NonNullable<ReturnType<typeof useVisit>["data"]>;

export const T0 = Date.UTC(2026, 11, 7, 9, 30);

export function visit(patch: Partial<Visit> = {}): Visit {
  return {
    id: 1,
    startedAt: T0,
    endedAt: T0 + 90_000,
    durationMs: 90_000,
    foregroundMs: 60_000,
    activeMs: 45_000,
    url: "https://github.com/oven-sh/bun",
    title: "oven-sh/bun",
    host: "github.com",
    domain: "github.com",
    deviceId: 1,
    deviceName: "Work laptop",
    profileId: 10,
    profileName: "Default",
    browser: "chrome",
    sessionId: 5,
    transition: "link",
    qualifiers: [],
    source: "navigation",
    endReason: "navigated",
    faviconUrl: null,
    groupKey: null,
    order: [patch.startedAt ?? T0, patch.id ?? 1],
    ...patch,
  };
}

export function me(patch: Partial<Me> = {}): Me {
  return {
    user: { id: 1, email: "ada@example.com", name: "Ada", isAdmin: false },
    csrfToken: "csrf-1",
    authMethod: "oidc",
    freshLogin: true,
    oidcAvailable: true,
    ...patch,
  };
}

export const devices: DevicesData = {
  devices: [
    {
      id: 1,
      kind: "tracked",
      name: "Work laptop",
      nameSource: "user",
      detectedName: "Chrome on Windows 11",
      platform: "win",
      createdAt: T0,
    },
    {
      id: 2,
      kind: "tracked",
      name: "Home PC",
      nameSource: "auto",
      detectedName: "Edge on Windows 11",
      platform: "win",
      createdAt: T0,
    },
    {
      id: 3,
      kind: "synced",
      name: "Other synced devices",
      nameSource: "auto",
      detectedName: null,
      platform: null,
      createdAt: T0,
    },
  ],
  profiles: [],
  apiKeys: [],
  syncedDevices: [],
};
