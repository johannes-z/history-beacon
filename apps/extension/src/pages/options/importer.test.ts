import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { syncedClientId } from "../../background/history.ts";
import {
  fakeHistory,
  fakeServer,
  installChrome,
  type HistoryFixture,
  type RecordedRequest,
  type Reply,
} from "../../testing/fakes.ts";
import { clearJob, loadJob, newJob, runImport, skippedTotal, type ImportJob } from "./importer.ts";

const DAY = 86_400_000;
const STARTED = Date.UTC(2026, 5, 10, 12, 0);
const FROM = STARTED - 3 * DAY;

const Batch = Type.Object({
  installationId: Type.String(),
  events: Type.Array(
    Type.Object({
      eventId: Type.String(),
      visitId: Type.String(),
      url: Type.String(),
      at: Type.Number(),
      source: Type.String(),
    }),
  ),
});
const eventsOf = (req: RecordedRequest) => (Value.Check(Batch, req.body) ? req.body.events : []);

const local = (visitId: string, visitTime: number) => ({
  visitId,
  visitTime,
  transition: "typed",
  isLocal: true,
});
const remote = (visitId: string, visitTime: number) => ({
  visitId,
  visitTime,
  transition: "link",
  isLocal: false,
});

const HISTORY: HistoryFixture[] = [
  { url: "https://a.com/", visits: [local("1", FROM + 1000)] },
  { url: "https://phone.com/", visits: [remote("2", FROM + 2000)] },
  { url: "http://localhost:5173/", visits: [local("3", FROM + DAY + 1000)] },
  {
    url: "https://c.com/",
    visits: [local("4", FROM + 2 * DAY + 1000), local("5", STARTED + 1000)],
  },
];

let server: ReturnType<typeof fakeServer>;
let reply: (req: RecordedRequest) => Reply;
const accept = (req: RecordedRequest): Reply => ({
  status: 200,
  json: {
    results: eventsOf(req).map((e) => ({
      eventId: e.eventId,
      status: "accepted",
    })),
    serverTime: 0,
  },
});
const sentUrls = () => server.requests.map((r) => eventsOf(r).map((e) => e.url));

async function setup(history: HistoryFixture[] = HISTORY) {
  const fake = installChrome({ history: fakeHistory(history) });
  await fake.storage.local.set({
    settings: {
      installationId: "inst-1234",
      trackingStartedAt: STARTED,
      serverUrl: "https://hb.example",
      apiKey: "hb_k",
    },
  });
}

const run = (job: ImportJob, signal = new AbortController().signal) =>
  runImport(job, () => undefined, signal);

beforeEach(async () => {
  await setup();
  reply = accept;
  server = fakeServer((req) => reply(req));
});
afterEach(() => server.restore());

describe("import job", () => {
  test("the range ends where live tracking began and is persisted", async () => {
    const job = await newJob(3, false, STARTED + 5 * DAY);
    expect(job).toEqual({
      from: FROM,
      to: STARTED,
      next: FROM,
      includeSynced: false,
      added: 0,
      skipped: {},
    });
    expect(await loadJob()).toEqual(job);
    await clearJob();
    expect(await loadJob()).toBeNull();
  });

  test("a clock before the tracking start ends the range now", async () => {
    const job = await newJob(1, true, STARTED - DAY);
    expect([job.from, job.to]).toEqual([STARTED - 2 * DAY, STARTED - DAY]);
  });

  test("an unreadable stored job reads as none", async () => {
    await chrome.storage.local.set({ importJob: { from: "yesterday" } });
    expect(await loadJob()).toBeNull();
  });
});

describe("runImport", () => {
  test("walks day windows and sends local visits as import, skipping remote and excluded ones", async () => {
    const job = await run(await newJob(3, false, STARTED));
    expect(sentUrls()).toEqual([["https://a.com/"], ["https://c.com/"]]);
    expect(server.requests.flatMap(eventsOf)[0]).toMatchObject({
      visitId: "import:1",
      source: "import",
      at: FROM + 1000,
    });
    expect(server.requests[0]?.url.pathname).toBe("/api/v1/ingest/events");
    expect(server.requests[0]?.body).toMatchObject({
      installationId: "inst-1234",
    });
    expect(job).toMatchObject({
      next: STARTED,
      added: 2,
      skipped: { synced: 1, local_network: 1 },
    });
    expect(await loadJob()).toEqual(job);
  });

  test("with synced visits included, remote visits are sent as synced", async () => {
    await run(await newJob(3, true, STARTED));
    const events = server.requests.flatMap(eventsOf);
    expect(events.map((e) => [e.url, e.source])).toEqual([
      ["https://a.com/", "import"],
      ["https://phone.com/", "synced"],
      ["https://c.com/", "import"],
    ]);
    expect(events[1]?.visitId).toBe(await syncedClientId("https://phone.com/", FROM + 2000));
  });

  test("an aborted import resumes after the last acknowledged window without resending", async () => {
    const controller = new AbortController();
    const progress: number[] = [];
    const stopped = await runImport(
      await newJob(3, false, STARTED),
      (j) => {
        progress.push(j.next);
        controller.abort();
      },
      controller.signal,
    );
    expect(progress).toEqual([FROM + DAY]);
    expect(await loadJob()).toEqual(stopped);
    const resumed = await loadJob();
    if (!resumed) throw new Error("no stored job");
    const done = await run(resumed);
    expect(sentUrls()).toEqual([["https://a.com/"], ["https://c.com/"]]);
    expect(done).toMatchObject({
      next: STARTED,
      added: 2,
      skipped: { synced: 1, local_network: 1 },
    });
  });

  test("a failed send stops the import with the cursor at the last acknowledged window", async () => {
    reply = (req) =>
      eventsOf(req).some((e) => e.url === "https://c.com/") ? { status: 500 } : accept(req);
    const job = await newJob(3, false, STARTED);
    await expect(run(job)).rejects.toThrow("HTTP 500");
    expect(await loadJob()).toMatchObject({ next: FROM + 2 * DAY, added: 1 });
  });

  test("a large day is sent in batches of at most 500 and refused events are counted", async () => {
    const visits = Array.from({ length: 501 }, (_, i) => local(String(i), FROM + i));
    await setup([{ url: "https://busy.com/", visits }]);
    reply = (req) => ({
      status: 200,
      json: {
        results: eventsOf(req).map((e, i) => ({
          eventId: e.eventId,
          status: i === 0 ? "rejected" : "accepted",
          code: "x",
        })),
        serverTime: 0,
      },
    });
    const job = await run(await newJob(1, false, FROM + DAY));
    expect(server.requests.map((r) => eventsOf(r).length)).toEqual([500, 1]);
    expect(job).toMatchObject({ added: 499, skipped: { rejected: 2 } });
  });

  test("says what was skipped and why, in the browser and on the server", async () => {
    const at = (i: number) => [local(String(i), FROM + i * 1000)];
    await setup([
      { url: "https://new.com/", visits: at(1) },
      { url: "https://dup.com/", visits: at(2) },
      { url: "https://server-rule.com/", visits: at(3) },
      { url: "https://lan-on-server.com/", visits: at(4) },
      { url: "https://ancient.com/", visits: at(5) },
      { url: "https://odd.com/", visits: at(6) },
      { url: "file:///C:/notes.txt", visits: at(7) },
      { url: "https://bank.com/login", visits: at(8) },
      { url: "http://10.0.0.8/", visits: at(9) },
      { url: "http://[fd00::8]/", visits: at(10) },
      { url: "https://phone.com/", visits: [remote("11", FROM + 11_000)] },
    ]);
    const answers: Record<string, { status: string; code?: string }> = {
      "https://dup.com/": { status: "duplicate" },
      "https://server-rule.com/": { status: "rejected", code: "excluded" },
      "https://lan-on-server.com/": { status: "rejected", code: "local_network" },
      "https://ancient.com/": { status: "rejected", code: "timestamp_out_of_range" },
      "https://odd.com/": { status: "deferred", code: "session_unknown" },
    };
    reply = (req) => ({
      status: 200,
      json: {
        results: eventsOf(req).map((e) => ({
          eventId: e.eventId,
          ...(answers[e.url] ?? { status: "accepted" }),
        })),
        serverTime: 0,
      },
    });
    const job = await run(await newJob(1, false, FROM + DAY));
    expect(job.added).toBe(1);
    expect(job.skipped).toEqual({
      duplicate: 1,
      rule: 1,
      local_network: 3,
      too_old: 1,
      rejected: 1,
      scheme: 1,
      sensitive_route: 1,
      synced: 1,
    });
    expect(skippedTotal(job)).toBe(10);
  });

  test("a job stored before skip reasons were kept reads as none", async () => {
    await chrome.storage.local.set({
      importJob: {
        from: 0,
        to: 1,
        next: 0,
        includeSynced: false,
        sent: 0,
        rejected: 0,
        skipped: 0,
      },
    });
    expect(await loadJob()).toBeNull();
  });
});
