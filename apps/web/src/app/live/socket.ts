import { Value } from "@sinclair/typebox/value";
import { WEB_LIVE_PATH, WebServerMessage, type WebClientMessage } from "@hb/shared/live";

/** `connecting` only before the first connection; after a loss it stays `down` until reconnected. */
export type LiveStatus = "connecting" | "open" | "down";

type LiveHandlers = {
  /** `reconnected` after a loss: changes may have been missed meanwhile. */
  open(reconnected: boolean): void;
  message(message: WebServerMessage): void;
  status(status: LiveStatus): void;
};

type LiveOptions = { url: string; minBackoffMs: number; maxBackoffMs: number };

function liveUrl(): string {
  return `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}${WEB_LIVE_PATH}`;
}

/** Keeps one socket open with backoff; `send` returns false while it isn't open. */
export function connectLive(
  handlers: LiveHandlers,
  opts: LiveOptions = { url: liveUrl(), minBackoffMs: 1000, maxBackoffMs: 60_000 },
) {
  let socket: WebSocket | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let attempts = 0;
  let connectedBefore = false;
  let stopped = false;

  const reconnect = () => {
    const ceiling = Math.min(opts.maxBackoffMs, opts.minBackoffMs * 2 ** attempts);
    attempts++;
    timer = setTimeout(open, Math.max(opts.minBackoffMs, Math.round(Math.random() * ceiling)));
  };

  function open() {
    timer = null;
    const ws = new WebSocket(opts.url);
    socket = ws;
    ws.onopen = () => {
      attempts = 0;
      handlers.status("open");
      handlers.open(connectedBefore);
      connectedBefore = true;
    };
    ws.onmessage = (e) => {
      if (stopped) return;
      const message: unknown = typeof e.data === "string" ? parseJson(e.data) : undefined;
      if (Value.Check(WebServerMessage, message)) handlers.message(message);
      else ws.close(4000, "bad_message");
    };
    // A failed handshake fires `error` and then `close`: handling `close` covers both.
    ws.onclose = () => {
      if (socket === ws) socket = null;
      if (stopped) return;
      handlers.status("down");
      reconnect();
    };
  }

  open();
  return {
    send(message: WebClientMessage): boolean {
      if (!socket || socket.readyState !== socket.OPEN) return false;
      socket.send(JSON.stringify(message));
      return true;
    },
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      const ws = socket;
      if (!ws) return;
      // Closing during the handshake logs a browser warning (StrictMode remounts do this): close once open.
      if (ws.readyState === ws.CONNECTING) ws.onopen = () => ws.close(1000, "unmounted");
      else ws.close(1000, "unmounted");
    },
  };
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (err) {
    if (err instanceof SyntaxError) return undefined;
    throw err;
  }
}
