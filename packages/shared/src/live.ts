import { Type, type Static } from "@sinclair/typebox";
import { IngestBatch, IngestResponse, literals } from "./telemetry.ts";
import { ListedVisit, ListSpec, OpenTabs, VisitDetail } from "./visits.ts";

export const DEVICE_LIVE_PATH = "/api/v1/ingest/live";
export const WEB_LIVE_PATH = "/api/v1/live";

/** Close codes in the private range: the client decides from them whether to reconnect. */
export const LIVE_CLOSE = {
  badMessage: 4400,
  unauthorized: 4401,
  authTimeout: 4408,
  installationMismatch: 4409,
  rateLimited: 4429,
} as const;

// Browsers can't set headers on a WebSocket: the key travels in the first message, never in the URL.
const DeviceAuth = Type.Object({
  type: Type.Literal("auth"),
  apiKey: Type.String({ maxLength: 200 }),
  installationId: Type.String({ minLength: 8, maxLength: 64 }),
});

export const DeviceClientMessage = Type.Union([
  DeviceAuth,
  Type.Object({ type: Type.Literal("events"), batch: IngestBatch }),
  Type.Object({ type: Type.Literal("ping") }),
]);
export type DeviceClientMessage = Static<typeof DeviceClientMessage>;

export const DeviceServerMessage = Type.Union([
  Type.Object({ type: Type.Literal("ready"), serverTime: Type.Integer({ minimum: 0 }) }),
  Type.Object({ type: Type.Literal("results"), ...IngestResponse.properties }),
  Type.Object({ type: Type.Literal("pong") }),
]);
export type DeviceServerMessage = Static<typeof DeviceServerMessage>;

export const LIVE_KINDS = ["visits", "activity", "devices", "tabs"] as const;
export type LiveKind = (typeof LIVE_KINDS)[number];

export const MAX_WATCHED_LISTS = 4;

/** What a web session shows; the server pushes only data for it. Replaces the previous watch. */
export const WebClientMessage = Type.Object({
  type: Type.Literal("watch"),
  lists: Type.Array(
    Type.Composite([Type.Object({ id: Type.String({ maxLength: 4096 }) }), ListSpec]),
    { maxItems: MAX_WATCHED_LISTS },
  ),
  visitId: Type.Union([Type.Integer(), Type.Null()]),
  tabs: Type.Boolean(),
});
export type WebClientMessage = Static<typeof WebClientMessage>;
export type WebWatch = Omit<WebClientMessage, "type">;

const Ids = Type.Array(Type.Integer());

export const WebServerMessage = Type.Union([
  /** Aggregates over these kinds of data changed; they are refreshed when next shown. */
  Type.Object({
    type: Type.Literal("stale"),
    kinds: Type.Array(literals(LIVE_KINDS), { maxItems: LIVE_KINDS.length }),
  }),
  Type.Object({ type: Type.Literal("removed"), ids: Ids }),
  /** Changed visits of one watched list: rows that match it, and ids that no longer do. */
  Type.Object({
    type: Type.Literal("rows"),
    list: Type.String(),
    upserted: Type.Array(ListedVisit),
    dropped: Ids,
  }),
  Type.Object({ type: Type.Literal("visit"), detail: VisitDetail }),
  Type.Object({ type: Type.Literal("tabs"), tabs: OpenTabs }),
  Type.Object({
    type: Type.Literal("icons"),
    icons: Type.Array(Type.Object({ host: Type.String(), faviconUrl: Type.String() })),
  }),
]);
export type WebServerMessage = Static<typeof WebServerMessage>;
