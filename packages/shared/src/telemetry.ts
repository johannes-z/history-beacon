import { Kind, Type, type Static } from "@sinclair/typebox";

export const MAX_BATCH_EVENTS = 500;
export const MAX_BATCH_BYTES = 1_000_000;

const Ms = Type.Integer({ minimum: 0 });
const ClientId = Type.String({ minLength: 1, maxLength: 160 });
const EventId = Type.String({ minLength: 1, maxLength: 64 });
const Url = Type.String({ minLength: 1, maxLength: 4096 });
const Title = Type.String({ maxLength: 1024 });
const ChromeId = Type.Integer();

// Only web and inline image icons: chrome://, file: and other schemes must never be loaded by the web app.
const FAVICON_PATTERN = "^(?:https?://|data:image/)";
export const FAVICON_MAX_LENGTH = 2048;
const FavIconUrl = Type.String({
  minLength: 1,
  maxLength: FAVICON_MAX_LENGTH,
  pattern: FAVICON_PATTERN,
});

export function isFavIconUrl(url: string): boolean {
  return url.length <= FAVICON_MAX_LENGTH && new RegExp(FAVICON_PATTERN).test(url);
}

export const TRANSITIONS = [
  "link",
  "typed",
  "auto_bookmark",
  "auto_subframe",
  "manual_subframe",
  "generated",
  "auto_toplevel",
  "form_submit",
  "reload",
  "keyword",
  "keyword_generated",
  "back_forward",
  "spa",
  "fragment",
  "restored",
  "other",
] as const;
export type Transition = (typeof TRANSITIONS)[number];

export const VISIT_SOURCES = ["navigation", "observed", "import", "synced"] as const;

export const VISIT_END_REASONS = [
  "navigated",
  "tab_closed",
  "window_closed",
  "paused",
  "excluded",
  "recovered",
] as const;

export const INTERVAL_STATES = ["active", "idle", "locked", "unfocused"] as const;
export type IntervalState = (typeof INTERVAL_STATES)[number];

export const GAP_CAUSES = ["sleep", "crash", "sw_lost", "queue_full", "paused"] as const;
export type GapCause = (typeof GAP_CAUSES)[number];

// A plain Union of a mapped array resolves to `never` in Elysia's route types, so the static type is carried separately.
export const literals = <const T extends string>(values: readonly T[]) =>
  Type.Unsafe<T>({ [Kind]: "Union", anyOf: values.map((v) => Type.Literal(v)) });

export const SessionStartEvent = Type.Object({
  type: Type.Literal("session_start"),
  eventId: EventId,
  sessionId: ClientId,
  at: Ms,
});

export const SessionEndEvent = Type.Object({
  type: Type.Literal("session_end"),
  eventId: EventId,
  sessionId: ClientId,
  at: Ms,
  reason: Type.Union([Type.Literal("shutdown"), Type.Literal("recovered")]),
});

export const VisitStartEvent = Type.Object({
  type: Type.Literal("visit_start"),
  eventId: EventId,
  visitId: ClientId,
  sessionId: Type.Optional(ClientId),
  tabId: Type.Optional(ChromeId),
  windowId: Type.Optional(ChromeId),
  url: Url,
  title: Type.Optional(Title),
  at: Ms,
  transition: literals(TRANSITIONS),
  qualifiers: Type.Array(Type.String({ maxLength: 40 }), { maxItems: 10 }),
  source: literals(VISIT_SOURCES),
  openerVisitId: Type.Optional(ClientId),
});

export const VisitTitleEvent = Type.Object({
  type: Type.Literal("visit_title"),
  eventId: EventId,
  visitId: ClientId,
  title: Title,
  at: Ms,
});

/** The page's icon, sent when the browser reports it; the server keeps the latest one per host. */
export const VisitFaviconEvent = Type.Object({
  type: Type.Literal("visit_favicon"),
  eventId: EventId,
  visitId: ClientId,
  favIconUrl: FavIconUrl,
  at: Ms,
});

export const MAX_HOST_ICONS = 100;
const Hostname = Type.String({ minLength: 1, maxLength: 253 });

/** A page of the hosts the user visited that have no icon yet, each with its latest visited URL. */
export const MissingIcons = Type.Object({
  items: Type.Array(Type.Object({ host: Hostname, url: Url }), { maxItems: MAX_HOST_ICONS }),
  next: Type.Union([Hostname, Type.Null()]),
});

/** Icons the extension read from the browser's favicon cache for hosts that had none. */
export const HostIconsUpload = Type.Object({
  icons: Type.Array(Type.Object({ host: Hostname, favIconUrl: FavIconUrl }), {
    maxItems: MAX_HOST_ICONS,
  }),
});
export type HostIconsUpload = Static<typeof HostIconsUpload>;

export const VisitEndEvent = Type.Object({
  type: Type.Literal("visit_end"),
  eventId: EventId,
  visitId: ClientId,
  at: Ms,
  reason: literals(VISIT_END_REASONS),
});

export const IntervalEvent = Type.Object({
  type: Type.Literal("interval"),
  eventId: EventId,
  start: Ms,
  end: Ms,
  state: literals(INTERVAL_STATES),
  visitId: Type.Optional(ClientId),
});

export const GapEvent = Type.Object({
  type: Type.Literal("gap"),
  eventId: EventId,
  start: Ms,
  end: Ms,
  cause: literals(GAP_CAUSES),
});

export const TelemetryEvent = Type.Union([
  SessionStartEvent,
  SessionEndEvent,
  VisitStartEvent,
  VisitTitleEvent,
  VisitFaviconEvent,
  VisitEndEvent,
  IntervalEvent,
  GapEvent,
]);
export type TelemetryEvent = Static<typeof TelemetryEvent>;
export type VisitStartEvent = Static<typeof VisitStartEvent>;
export type IntervalEvent = Static<typeof IntervalEvent>;
export type EventOf<T extends TelemetryEvent["type"]> = Extract<TelemetryEvent, { type: T }>;

// Events are validated one by one on the server so one invalid event rejects only itself.
export const IngestBatch = Type.Object({
  installationId: Type.String({ minLength: 8, maxLength: 64 }),
  sentAt: Ms,
  events: Type.Array(Type.Unknown(), { maxItems: MAX_BATCH_EVENTS }),
});
export type OutgoingBatch = { installationId: string; sentAt: number; events: TelemetryEvent[] };

const EVENT_RESULT_STATUSES = ["accepted", "duplicate", "rejected", "deferred"] as const;
export type EventResult =
  | { eventId: string; status: "accepted" | "duplicate" }
  | { eventId: string; status: "rejected" | "deferred"; code: string };

export const IngestResponse = Type.Object({
  results: Type.Array(
    Type.Object({
      eventId: Type.String(),
      status: literals(EVENT_RESULT_STATUSES),
      code: Type.Optional(Type.String()),
    }),
  ),
  serverTime: Ms,
});

export const BROWSERS = ["chrome", "edge", "brave", "other"] as const;
export type Browser = (typeof BROWSERS)[number];

export const ProfileReport = Type.Object({
  detectedDeviceName: Type.String({ minLength: 1, maxLength: 120 }),
  detectedProfileName: Type.String({ minLength: 1, maxLength: 120 }),
  browser: literals(BROWSERS),
  browserVersion: Type.String({ maxLength: 40 }),
  platform: Type.String({ maxLength: 40 }),
  deviceName: Type.Optional(Type.String({ minLength: 1, maxLength: 120 })),
  profileName: Type.Optional(Type.String({ minLength: 1, maxLength: 120 })),
  syncIntervalMs: Type.Optional(Type.Integer({ minimum: 30_000, maximum: 86_400_000 })),
  trackingEnabled: Type.Optional(Type.Boolean()),
});
export type ProfileReport = Static<typeof ProfileReport>;

export const JoinDevicesRequest = Type.Object({ syncCode: Type.String({ maxLength: 64 }) });

export const JoinRequest = Type.Object({
  syncCode: Type.String({ maxLength: 64 }),
  installationId: Type.String({ minLength: 8, maxLength: 64 }),
  deviceId: Type.Optional(Type.Integer({ minimum: 1 })),
  profile: ProfileReport,
});
export type JoinRequest = Static<typeof JoinRequest>;

export const SyncedTabsSnapshot = Type.Object({
  devices: Type.Array(
    Type.Object({
      syncName: Type.String({ minLength: 1, maxLength: 200 }),
      lastModified: Ms,
      windows: Type.Array(
        Type.Object({
          tabs: Type.Array(Type.Object({ url: Url, title: Type.Optional(Title) }), {
            maxItems: 500,
          }),
        }),
        { maxItems: 50 },
      ),
    }),
    { maxItems: 50 },
  ),
});
export type SyncedTabsSnapshot = Static<typeof SyncedTabsSnapshot>;
