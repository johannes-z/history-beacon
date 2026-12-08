import { Value } from "@sinclair/typebox/value";
import {
  DEVICE_LIVE_PATH,
  DeviceServerMessage,
  LIVE_CLOSE,
  type DeviceClientMessage,
} from "@hb/shared/live";
import { applyResults, pendingBatch, type QueueItem } from "../store/db.ts";
import { getSettings, getStatus, serverOrigin, updateStatus } from "../store/settings.ts";

export type SocketHandlers = {
  open(): void;
  message(data: unknown): void;
  close(code: number, reason: string): void;
};
type SocketHandle = {
  send(data: string): void;
  close(code?: number, reason?: string): void;
};
export type SocketFactory = (url: string, handlers: SocketHandlers) => SocketHandle;

export const browserSocket: SocketFactory = (url, handlers) => {
  const ws = new WebSocket(url);
  ws.onopen = () => handlers.open();
  ws.onmessage = (e) => handlers.message(e.data);
  // A failed connection fires `error` and then `close`: handling `close` covers both.
  ws.onclose = (e) => handlers.close(e.code, e.reason);
  return { send: (data) => ws.send(data), close: (code, reason) => ws.close(code, reason) };
};

type LiveTiming = {
  /** Chrome keeps a worker with an open WebSocket alive only while messages flow at least every 30 s. */
  keepaliveMs: number;
  ackTimeoutMs: number;
  minBackoffMs: number;
  maxBackoffMs: number;
};

const LIVE_TIMING: LiveTiming = {
  keepaliveMs: 20_000,
  ackTimeoutMs: 30_000,
  minBackoffMs: 1_000,
  maxBackoffMs: 60_000,
};

type Phase =
  | { kind: "idle" }
  | { kind: "connecting"; socket: SocketHandle }
  | { kind: "open"; socket: SocketHandle; keepalive: ReturnType<typeof setInterval> }
  | { kind: "waiting"; timer: ReturnType<typeof setTimeout> };

/** At-least-once: events go out as soon as they are queued and leave the queue only on the server's result. */
export function createLiveTransport(connect: SocketFactory, timing: LiveTiming = LIVE_TIMING) {
  let phase: Phase = { kind: "idle" };
  let attempts = 0;
  let inFlight: { items: QueueItem[]; timer: ReturnType<typeof setTimeout> } | null = null;
  let pumping = false;
  let dirty = false;
  let ensuring: Promise<void> | null = null;

  const clearInFlight = () => {
    if (inFlight) clearTimeout(inFlight.timer);
    inFlight = null;
  };

  const teardown = () => {
    if (phase.kind === "open") clearInterval(phase.keepalive);
    if (phase.kind === "waiting") clearTimeout(phase.timer);
    if (phase.kind === "open" || phase.kind === "connecting") phase.socket.close(1000, "stop");
    clearInFlight();
    phase = { kind: "idle" };
  };

  const scheduleReconnect = (minWaitMs: number) => {
    const ceiling = Math.min(timing.maxBackoffMs, timing.minBackoffMs * 2 ** attempts);
    attempts++;
    const wait = Math.max(minWaitMs, timing.minBackoffMs, Math.round(Math.random() * ceiling));
    phase = {
      kind: "waiting",
      timer: setTimeout(() => {
        phase = { kind: "idle" };
        void transport.ensure(true).catch(recordError);
      }, wait),
    };
  };

  const send = (socket: SocketHandle, message: DeviceClientMessage) =>
    socket.send(JSON.stringify(message));

  const onClose = (code: number, reason: string) => {
    if (phase.kind === "open") clearInterval(phase.keepalive);
    clearInFlight();
    phase = { kind: "idle" };
    if (code === LIVE_CLOSE.unauthorized) {
      // Same as a 401 over HTTP: stop sending until the user connects again.
      void updateStatus({
        connection: "disconnected",
        lastError: "invalid_key",
        nextAttemptAt: null,
      });
      return;
    }
    const retryS = code === LIVE_CLOSE.rateLimited ? Number(reason) : 0;
    scheduleReconnect(Number.isFinite(retryS) ? retryS * 1000 : 0);
  };

  /** A protocol failure drops the socket; events stay queued and go out after reconnecting. */
  const drop = (socket: SocketHandle) => {
    socket.close(4000, "client_reset");
    if ("socket" in phase && phase.socket === socket) onClose(4000, "");
  };

  const onResults = async (socket: SocketHandle, message: DeviceServerMessage) => {
    if (message.type !== "results" || !inFlight) return drop(socket);
    const batch = inFlight;
    clearTimeout(batch.timer);
    const settings = await getSettings();
    const now = Date.now();
    await applyResults(batch.items, message.results, now, settings.deferredMaxAgeHours * 3_600_000);
    // Cleared only after the results are stored, so a pump in between can't resend the same events.
    if (inFlight === batch) inFlight = null;
    await updateStatus({ connection: "connected", lastSuccessAt: now, lastError: null });
    const progressed = message.results.some((r) => r.status !== "deferred");
    // Only deferred events left: wait for new events instead of resending them in a loop.
    if (progressed || dirty) await transport.pump();
  };

  const connectNow = async () => {
    const [settings, status] = await Promise.all([getSettings(), getStatus()]);
    const origin = serverOrigin(settings);
    const { apiKey } = settings;
    if (!origin || !apiKey || status.connection === "disconnected") return;
    const url = `${origin.replace(/^http/, "ws")}${DEVICE_LIVE_PATH}`;
    let socket: SocketHandle | null = null;
    const current = () => socket !== null && "socket" in phase && phase.socket === socket;
    socket = connect(url, {
      open: () => {
        if (socket && current())
          send(socket, { type: "auth", apiKey, installationId: settings.installationId });
      },
      message: (data) => {
        if (!socket || !current()) return;
        const parsed = parseJson(data);
        if (!Value.Check(DeviceServerMessage, parsed)) return drop(socket);
        if (parsed.type === "pong") return;
        if (parsed.type === "ready") {
          if (phase.kind !== "connecting") return drop(socket);
          const s = socket;
          attempts = 0;
          phase = {
            kind: "open",
            socket: s,
            keepalive: setInterval(() => send(s, { type: "ping" }), timing.keepaliveMs),
          };
          void transport.pump().catch(recordError);
          return;
        }
        const s = socket;
        // Results that couldn't be stored leave their events queued: start over on a new socket.
        void onResults(s, parsed).catch((err: unknown) => {
          drop(s);
          return recordError(err);
        });
      },
      close: (code, reason) => {
        if (current()) onClose(code, reason);
      },
    });
    phase = { kind: "connecting", socket };
  };

  const transport = {
    isLive: () => phase.kind === "open",

    /** Connects unless already connected, connecting or waiting to reconnect; `wanted: false` disconnects. */
    ensure(wanted: boolean): Promise<void> {
      if (!wanted) {
        teardown();
        return Promise.resolve();
      }
      if (phase.kind !== "idle") return Promise.resolve();
      ensuring ??= connectNow().finally(() => {
        ensuring = null;
      });
      return ensuring;
    },

    /** Sends the oldest pending events if the socket is open and nothing is awaiting its results. */
    async pump(): Promise<void> {
      dirty = true;
      if (phase.kind !== "open" || inFlight || pumping) return;
      pumping = true;
      try {
        dirty = false;
        const settings = await getSettings();
        const items = await pendingBatch(settings.batchSize);
        if (items.length === 0 || phase.kind !== "open") return;
        const { socket } = phase;
        inFlight = { items, timer: setTimeout(() => drop(socket), timing.ackTimeoutMs) };
        send(socket, {
          type: "events",
          batch: {
            installationId: settings.installationId,
            sentAt: Date.now(),
            events: items.map((i) => i.payload),
          },
        });
      } finally {
        pumping = false;
      }
    },

    restart(wanted: boolean): Promise<void> {
      teardown();
      attempts = 0;
      return transport.ensure(wanted);
    },
  };
  return transport;
}

/** Anything that isn't JSON text fails the schema check that follows and drops the socket. */
function parseJson(data: unknown): unknown {
  if (typeof data !== "string") return undefined;
  try {
    return JSON.parse(data);
  } catch (err) {
    if (err instanceof SyntaxError) return undefined;
    throw err;
  }
}

async function recordError(err: unknown) {
  await updateStatus({ lastError: err instanceof Error ? err.message : String(err) });
}
