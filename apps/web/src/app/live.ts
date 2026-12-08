import { Value } from "@sinclair/typebox/value";
import { useQueryClient, type QueryClient, type QueryKey } from "@tanstack/react-query";
import { useEffect } from "react";
import { LIVE_KINDS, WEB_LIVE_PATH, WebServerMessage, type LiveKind } from "@hb/shared/live";

const RECORDED: QueryKey[] = [
  ["visits"],
  ["visit"],
  ["stats"],
  ["domains"],
  ["sessions"],
  ["timeline"],
  ["tabs"],
];

/** Query key prefixes whose data a kind of server-side change can affect. */
const KEYS_BY_KIND: Record<LiveKind, QueryKey[]> = {
  visits: RECORDED,
  activity: RECORDED,
  devices: [
    ["devices"],
    ["settings", "devices"],
    ["sessions", "devices"],
    ["timeline", "devices"],
    ["tabs"],
  ],
  tabs: [["tabs"]],
};

/** Invalidates at most once per window: the first change at once, a burst after it in one go. */
export function createInvalidator(qc: QueryClient, windowMs = 1000) {
  let pending = new Set<LiveKind>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastAt = Number.NEGATIVE_INFINITY;

  const fire = () => {
    timer = null;
    lastAt = Date.now();
    const keys = new Map<string, QueryKey>();
    for (const kind of pending)
      for (const key of KEYS_BY_KIND[kind]) keys.set(JSON.stringify(key), key);
    pending = new Set();
    for (const queryKey of keys.values()) void qc.invalidateQueries({ queryKey });
  };

  return {
    add(kinds: readonly LiveKind[]) {
      for (const kind of kinds) pending.add(kind);
      if (timer || pending.size === 0) return;
      const wait = lastAt + windowMs - Date.now();
      if (wait <= 0) fire();
      else timer = setTimeout(fire, wait);
    },
    dispose() {
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}

type LiveOptions = { url: string; minBackoffMs: number; maxBackoffMs: number };

function liveUrl(): string {
  return `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}${WEB_LIVE_PATH}`;
}

/** Keeps one socket open with backoff; after a reconnect everything is refreshed, as changes may have been missed. */
export function connectLive(
  onChanged: (kinds: readonly LiveKind[]) => void,
  opts: LiveOptions = { url: liveUrl(), minBackoffMs: 1000, maxBackoffMs: 60_000 },
): () => void {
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
      if (connectedBefore) onChanged(LIVE_KINDS);
      connectedBefore = true;
    };
    ws.onmessage = (e) => {
      if (stopped) return;
      const message: unknown = typeof e.data === "string" ? parseJson(e.data) : undefined;
      if (Value.Check(WebServerMessage, message)) onChanged(message.kinds);
      else ws.close(4000, "bad_message");
    };
    // A failed handshake fires `error` and then `close`: handling `close` covers both.
    ws.onclose = () => {
      if (socket === ws) socket = null;
      if (!stopped) reconnect();
    };
  }

  open();
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    const ws = socket;
    if (!ws) return;
    // Closing during the handshake logs a browser warning (StrictMode remounts do this): close once open.
    if (ws.readyState === ws.CONNECTING) ws.onopen = () => ws.close(1000, "unmounted");
    else ws.close(1000, "unmounted");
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

/** Mounted once for a signed-in app: server pushes refresh the affected queries. */
export function LiveUpdates(): null {
  const qc = useQueryClient();
  useEffect(() => {
    const invalidator = createInvalidator(qc);
    const disconnect = connectLive((kinds) => invalidator.add(kinds));
    return () => {
      disconnect();
      invalidator.dispose();
    };
  }, [qc]);
  return null;
}
