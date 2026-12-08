import { Type, type Static } from "@sinclair/typebox";
import { IngestBatch, IngestResponse, literals } from "./telemetry.ts";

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

export const WebServerMessage = Type.Object({
  type: Type.Literal("changed"),
  kinds: Type.Array(literals(LIVE_KINDS), { maxItems: LIVE_KINDS.length }),
});
export type WebServerMessage = Static<typeof WebServerMessage>;
