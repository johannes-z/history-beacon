import { LIVE_CLOSE, type WebServerMessage, type WebWatch } from "@hb/shared/live";

const SWEEP_MS = 30_000;

type LiveConnection = {
  userId: number;
  /** What a web session shows; device sockets have none and are only swept. */
  watch: (() => WebWatch) | null;
  isValid(now: number): boolean;
  send(data: string): void;
  close(code: number, reason: string): void;
};

/** Tracks open sockets: pushes changes to the owning user's web sessions and closes revoked ones. */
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
    /** Sends each of the user's web sessions the messages built for what it watches. */
    publish(userId: number, messagesFor: (watch: WebWatch) => WebServerMessage[]) {
      const at = now();
      for (const c of connections) {
        if (c.userId !== userId || !c.watch || closeIfInvalid(c, at)) continue;
        for (const message of messagesFor(c.watch())) c.send(JSON.stringify(message));
      }
    },
    sweep,
    closeAll(code: number, reason: string) {
      for (const c of connections) c.close(code, reason);
      connections.clear();
      stopSweeper();
    },
  };
}

export type LiveHub = ReturnType<typeof createLiveHub>;
