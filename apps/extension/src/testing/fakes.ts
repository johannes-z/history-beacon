import "fake-indexeddb/auto";
import { spyOn } from "bun:test";
import { openDb } from "../store/db.ts";

export class FakeStorageArea {
  readonly data = new Map<string, unknown>();

  async get(keys?: string | string[] | null): Promise<Record<string, unknown>> {
    const wanted = keys == null ? [...this.data.keys()] : typeof keys === "string" ? [keys] : keys;
    const out: Record<string, unknown> = {};
    for (const k of wanted) if (this.data.has(k)) out[k] = structuredClone(this.data.get(k));
    return out;
  }

  async set(items: Record<string, unknown>): Promise<void> {
    for (const [k, v] of Object.entries(items)) this.data.set(k, structuredClone(v));
  }

  async remove(keys: string | string[]): Promise<void> {
    for (const k of typeof keys === "string" ? [keys] : keys) this.data.delete(k);
  }
}

export class FakeEvent<A extends unknown[]> {
  readonly listeners: ((...args: A) => unknown)[] = [];

  addListener(listener: (...args: A) => unknown): void {
    this.listeners.push(listener);
  }

  removeListener(listener: (...args: A) => unknown): void {
    const at = this.listeners.indexOf(listener);
    if (at !== -1) this.listeners.splice(at, 1);
  }

  fire(...args: A): unknown[] {
    return this.listeners.map((l) => l(...args));
  }
}

/** Modules read the `chrome` global at call time, so each test can install a fresh fake. */
export function installChrome<T extends object>(
  parts: T,
): { storage: { local: FakeStorageArea } } & T {
  const fake = { storage: { local: new FakeStorageArea() }, ...parts };
  // defineProperty instead of assignment: the fake implements only what the code under test calls.
  Object.defineProperty(globalThis, "chrome", { value: fake, configurable: true, writable: true });
  return fake;
}

export async function resetDb(): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(["state", "queue", "meta"], "readwrite");
  for (const name of ["state", "queue", "meta"]) tx.objectStore(name).clear();
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export type HistoryFixture = {
  url: string;
  title?: string;
  visits: { visitId: string; visitTime: number; transition: string; isLocal?: boolean }[];
};

/** chrome.history as the code uses it: search by visit time, then every visit of a URL. */
export function fakeHistory(entries: HistoryFixture[]) {
  return {
    search: async (q: { text: string; startTime?: number; endTime?: number }) =>
      entries
        .filter((e) =>
          e.visits.some(
            (v) => v.visitTime >= (q.startTime ?? 0) && v.visitTime < (q.endTime ?? Infinity),
          ),
        )
        .map((e) => ({
          id: e.url,
          url: e.url,
          title: e.title,
          lastVisitTime: Math.max(...e.visits.map((v) => v.visitTime)),
        })),
    getVisits: async ({ url }: { url: string }) =>
      (entries.find((e) => e.url === url)?.visits ?? []).map((v) => ({
        id: url,
        referringVisitId: "0",
        ...v,
      })),
  };
}

export type SyncedDeviceFixture = {
  deviceName: string;
  sessions: { lastModified: number; window?: { tabs?: { url?: string; title?: string }[] } }[];
};

export type RecordedRequest = {
  method: string;
  url: URL;
  headers: Headers;
  body: unknown;
};

export type Reply = {
  status: number;
  json?: unknown;
  bytes?: Uint8Array<ArrayBuffer>;
  headers?: Record<string, string>;
};

/** Replaces fetch with an in-process handler; a thrown error behaves like a network failure. */
export function fakeServer(handler: (req: RecordedRequest) => Reply | Promise<Reply>) {
  const requests: RecordedRequest[] = [];
  const respond = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const req: RecordedRequest = {
      method: init?.method ?? "GET",
      url: new URL(input instanceof Request ? input.url : String(input)),
      headers: new Headers(init?.headers),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    };
    requests.push(req);
    const reply = await handler(req);
    const headers = new Headers(reply.headers);
    if (reply.json !== undefined) headers.set("content-type", "application/json");
    const body =
      reply.status === 304
        ? null
        : reply.json !== undefined
          ? JSON.stringify(reply.json)
          : (reply.bytes ?? null);
    return new Response(body, { status: reply.status, headers });
  };
  const spy = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(respond, { preconnect: globalThis.fetch.preconnect }),
  );
  return { requests, restore: () => spy.mockRestore() };
}
