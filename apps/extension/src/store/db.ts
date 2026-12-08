import { Type, type Static, type TSchema } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import type { TelemetryEvent } from "@hb/shared/telemetry";
import type { TrackerState } from "../background/tracker.ts";

export type QueueItem = {
  seq: number;
  eventId: string;
  type: TelemetryEvent["type"];
  payload: TelemetryEvent;
  createdAt: number;
  status: "pending" | "failed";
  attempts: number;
  lastError: string | null;
  firstDeferredAt: number | null;
};

const DB_NAME = "history-beacon";
const STATE_KEY = "tracker";

function promised<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error("transaction aborted"));
    tx.onerror = () => reject(tx.error);
  });
}

let opening: Promise<IDBDatabase> | null = null;

/** One database: tracker state, the event queue and small metadata (synced seen-set, counters). */
export function openDb(): Promise<IDBDatabase> {
  opening ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      db.createObjectStore("state");
      const queue = db.createObjectStore("queue", { keyPath: "seq", autoIncrement: true });
      queue.createIndex("status", "status");
      db.createObjectStore("meta");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return opening;
}

export async function loadState(): Promise<TrackerState | null> {
  const db = await openDb();
  const value: unknown = await promised(
    db.transaction("state").objectStore("state").get(STATE_KEY),
  );
  return (value as TrackerState | undefined) ?? null;
}

/** New state and its emitted events are written in one transaction: a crash can't separate them. */
export async function commit(
  state: TrackerState | null,
  events: TelemetryEvent[],
  now: number,
): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(["state", "queue"], "readwrite");
  try {
    if (state) tx.objectStore("state").put(state, STATE_KEY);
    const queue = tx.objectStore("queue");
    for (const e of events) {
      queue.add({
        eventId: e.eventId,
        type: e.type,
        payload: e,
        createdAt: now,
        status: "pending",
        attempts: 0,
        lastError: null,
        firstDeferredAt: null,
      } satisfies Omit<QueueItem, "seq">);
    }
  } catch (err) {
    // A synchronous put/add failure (e.g. DataCloneError) doesn't abort the transaction by itself.
    tx.abort();
    throw err;
  }
  await done(tx);
}

export async function pendingBatch(limit: number): Promise<QueueItem[]> {
  const db = await openDb();
  const index = db.transaction("queue").objectStore("queue").index("status");
  return promised(index.getAll(IDBKeyRange.only("pending"), limit)) as Promise<QueueItem[]>;
}

export async function countByStatus(status: QueueItem["status"]): Promise<number> {
  const db = await openDb();
  return promised(
    db.transaction("queue").objectStore("queue").index("status").count(IDBKeyRange.only(status)),
  );
}

type DeliveryResult = {
  eventId: string;
  status: "accepted" | "duplicate" | "rejected" | "deferred";
  code?: string;
};

/** accepted/duplicate → removed; rejected → failed (kept for the user); deferred → retried until too old. */
export async function applyResults(
  items: QueueItem[],
  results: DeliveryResult[],
  now: number,
  deferredMaxAgeMs: number,
) {
  const db = await openDb();
  const tx = db.transaction("queue", "readwrite");
  const queue = tx.objectStore("queue");
  const byId = new Map(results.map((r) => [r.eventId, r]));
  // The live socket and the interval upload may both deliver an item: an update never revives a removed one.
  const updateIfQueued = (item: QueueItem) => {
    const existing = queue.getKey(item.seq);
    existing.onsuccess = () => {
      if (existing.result !== undefined) queue.put(item);
    };
  };
  for (const item of items) {
    const r = byId.get(item.eventId);
    if (!r) continue;
    if (r.status === "accepted" || r.status === "duplicate") {
      queue.delete(item.seq);
    } else if (r.status === "rejected") {
      updateIfQueued({
        ...item,
        status: "failed",
        attempts: item.attempts + 1,
        lastError: r.code ?? "rejected",
      });
    } else {
      const firstDeferredAt = item.firstDeferredAt ?? now;
      const expired = now - firstDeferredAt > deferredMaxAgeMs;
      updateIfQueued({
        ...item,
        status: expired ? "failed" : "pending",
        attempts: item.attempts + 1,
        lastError: r.code ?? "deferred",
        firstDeferredAt,
      });
    }
  }
  await done(tx);
}

/** Events older than the retention move to "failed" (visible, exportable); nothing is deleted silently. */
export async function expireOld(maxAgeMs: number, now: number): Promise<number> {
  const db = await openDb();
  const tx = db.transaction("queue", "readwrite");
  const index = tx.objectStore("queue").index("status");
  let expired = 0;
  await new Promise<void>((resolve, reject) => {
    const req = index.openCursor(IDBKeyRange.only("pending"));
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) return resolve();
      const item = cursor.value as QueueItem;
      if (now - item.createdAt <= maxAgeMs) return resolve();
      cursor.update({ ...item, status: "failed", lastError: "expired" });
      expired++;
      cursor.continue();
    };
  });
  await done(tx);
  return expired;
}

export async function failedItems(limit = 500): Promise<QueueItem[]> {
  const db = await openDb();
  return promised(
    db
      .transaction("queue")
      .objectStore("queue")
      .index("status")
      .getAll(IDBKeyRange.only("failed"), limit),
  ) as Promise<QueueItem[]>;
}

export async function retryFailed(): Promise<void> {
  const db = await openDb();
  const tx = db.transaction("queue", "readwrite");
  const store = tx.objectStore("queue");
  for (const item of await promised(store.index("status").getAll(IDBKeyRange.only("failed")))) {
    store.put({ ...(item as QueueItem), status: "pending", firstDeferredAt: null });
  }
  await done(tx);
}

export async function deleteFailed(): Promise<void> {
  const db = await openDb();
  const tx = db.transaction("queue", "readwrite");
  const store = tx.objectStore("queue");
  for (const key of await promised(store.index("status").getAllKeys(IDBKeyRange.only("failed"))))
    store.delete(key);
  await done(tx);
}

/** Stored values outlive code versions: anything not matching the current schema reads as absent. */
export async function getMeta<S extends TSchema>(
  key: string,
  schema: S,
): Promise<Static<S> | undefined> {
  const db = await openDb();
  const value: unknown = await promised(db.transaction("meta").objectStore("meta").get(key));
  return Value.Check(schema, value) ? value : undefined;
}

export async function setMeta(key: string, value: unknown): Promise<void> {
  const db = await openDb();
  const tx = db.transaction("meta", "readwrite");
  tx.objectStore("meta").put(value, key);
  await done(tx);
}

const FIXTURES_KEY = "fixtures";
const MAX_FIXTURES = 5000;
const Fixture = Type.Object({ at: Type.Number(), input: Type.Unknown() });

/** Debug recorder: keeps the newest tracker inputs (unsanitized, local only) for building test fixtures. */
export async function appendFixture(fixture: Static<typeof Fixture>): Promise<void> {
  const list = (await getMeta(FIXTURES_KEY, Type.Array(Fixture))) ?? [];
  list.push(fixture);
  await setMeta(FIXTURES_KEY, list.slice(-MAX_FIXTURES));
}

export async function fixtures(): Promise<Static<typeof Fixture>[]> {
  return (await getMeta(FIXTURES_KEY, Type.Array(Fixture))) ?? [];
}

export async function clearFixtures(): Promise<void> {
  await setMeta(FIXTURES_KEY, []);
}
