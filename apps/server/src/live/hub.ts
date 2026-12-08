import { LIVE_CLOSE, type LiveKind, type WebServerMessage } from "@hb/shared/live";

const SWEEP_MS = 30_000;

type LiveConnection = {
  userId: number;
  /** Web sessions receive change notifications; device sockets are only swept. */
  listens: boolean;
  isValid(now: number): boolean;
  send(data: string): void;
  close(code: number, reason: string): void;
};

/** Tracks open sockets: pushes "data changed" to the owning user's web sessions and closes revoked ones. */
export function createLiveHub(now: () => number) {
  const connections = new Set<LiveConnection>();
  let sweeper: ReturnType<typeof setInterval> | null = null;

  const closeIfInvalid = (c: LiveConnection, at: number) => {
    if (c.isValid(at)) return false;
    connections.delete(c);
    c.close(LIVE_CLOSE.unauthorized, "unauthorized");
    return true;
  };

  const sweep = () => {
    const at = now();
    for (const c of connections) closeIfInvalid(c, at);
    if (connections.size === 0) stopSweeper();
  };

  const stopSweeper = () => {
    if (sweeper) clearInterval(sweeper);
    sweeper = null;
  };

  return {
    add(c: LiveConnection): () => void {
      connections.add(c);
      sweeper ??= setInterval(sweep, SWEEP_MS);
      return () => {
        connections.delete(c);
        if (connections.size === 0) stopSweeper();
      };
    },
    notify(userId: number, kinds: Iterable<LiveKind>) {
      const unique = [...new Set(kinds)];
      if (unique.length === 0) return;
      const message: WebServerMessage = { type: "changed", kinds: unique };
      const data = JSON.stringify(message);
      const at = now();
      for (const c of connections) {
        if (c.userId !== userId || !c.listens) continue;
        if (!closeIfInvalid(c, at)) c.send(data);
      }
    },
    sweep,
  };
}

export type LiveHub = ReturnType<typeof createLiveHub>;
