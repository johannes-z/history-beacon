import { Value } from "@sinclair/typebox/value";
import { uuidv7 } from "@hb/shared/ids";
import {
  IngestResponse,
  type EventOf,
  type SyncedTabsSnapshot,
  type TelemetryEvent,
} from "@hb/shared/telemetry";
import { arrayField, numberField, stringField, type Session } from "./server.ts";

const MIN = 60_000;

/** Text that stresses layouts: long unbroken words, long URLs, non-Latin scripts and umlauts. */
export const LONG_TITLE =
  "Fix: extremely long pull request title that keeps going to check truncation in tables, cards, panels and dialogs across every layout (#4242)";
export const LONG_URL =
  "https://github.com/a-rather-long-organisation-name/an-even-longer-repository-name-for-testing/pull/4242/files?diff=split";
export const LONG_DEVICE = "Surface Laptop Studio 2 – Work (15-inch, Windows 11 Enterprise)";
// Inline, so screenshots show a site icon without loading anything; the other sites keep their initial.
const GITHUB_ICON = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="8" fill="#24292f"/><path d="M5 12.5c0-2 1-3 3-3s3 1 3 3M5.2 6.5 5 3.5l2 1.3h2l2-1.3-.2 3" stroke="#fff" stroke-width="1.4" fill="none"/></svg>',
)}`;

type Browser = { apiKey: string; installationId: string };

async function join(
  origin: string,
  syncCode: string,
  profile: { device: string; browser: "chrome" | "edge" | "brave" },
): Promise<Browser> {
  const installationId = crypto.randomUUID();
  const res = await fetch(`${origin}/api/v1/ingest/join`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      syncCode,
      installationId,
      profile: {
        detectedDeviceName: profile.device,
        detectedProfileName: "Work",
        browser: profile.browser,
        browserVersion: "131.0.2903.70",
        platform: "win",
      },
    }),
  });
  if (!res.ok) throw new Error(`join: HTTP ${res.status}`);
  return { apiKey: stringField(await res.json(), "apiKey"), installationId };
}

async function ingest(origin: string, browser: Browser, path: string, init: RequestInit) {
  const res = await fetch(`${origin}/api/v1/ingest${path}`, {
    ...init,
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${browser.apiKey}`,
    },
  });
  if (!res.ok) throw new Error(`ingest${path}: HTTP ${res.status} ${await res.text()}`);
  return res.json();
}

async function send(origin: string, browser: Browser, events: TelemetryEvent[]) {
  const body = await ingest(origin, browser, "/events", {
    method: "POST",
    body: JSON.stringify({ installationId: browser.installationId, sentAt: Date.now(), events }),
  });
  if (!Value.Check(IngestResponse, body)) throw new Error("unexpected ingest response");
  const refused = body.results.filter((r) => r.status !== "accepted");
  if (refused.length) throw new Error(`seed events refused: ${JSON.stringify(refused)}`);
}

let seq = 0;
function visit(
  at: number,
  url: string,
  title: string,
  extra: Partial<EventOf<"visit_start">> = {},
): EventOf<"visit_start"> {
  return {
    type: "visit_start",
    eventId: uuidv7(at),
    visitId: `seed:${++seq}`,
    sessionId: "seed:today",
    tabId: 1,
    windowId: 1,
    url,
    title,
    at,
    transition: "link",
    qualifiers: [],
    source: "navigation",
    ...extra,
  };
}

const interval = (
  start: number,
  end: number,
  state: "active" | "idle" | "locked" | "unfocused",
  visitId?: string,
): TelemetryEvent => ({
  type: "interval",
  eventId: uuidv7(start),
  start,
  end,
  state,
  ...(visitId ? { visitId } : {}),
});

const end = (v: { visitId: string }, at: number): TelemetryEvent => ({
  type: "visit_end",
  eventId: uuidv7(at),
  visitId: v.visitId,
  at,
  reason: "navigated",
});

/**
 * Today's live session of a third browser that is still open (open tabs in two windows),
 * plus imported and synced visits, synced phones' tabs, categories, privacy rules and a
 * second web session: every page then has content in each of its states.
 * Returns the start of today's session, the busiest day for the timeline.
 */
export async function seedRichData(origin: string, session: Session): Promise<number> {
  const syncCode = stringField(await session.get("/sync-code"), "code");
  const work = await join(origin, syncCode, { device: LONG_DEVICE, browser: "edge" });

  const now = Date.now();
  const start = now - 150 * MIN;
  const pr = visit(start, LONG_URL, LONG_TITLE, { transition: "typed" });
  const docs = visit(
    start + 20 * MIN,
    "https://developer.mozilla.org/de/docs/Web/CSS/grid",
    "CSS Grid Layout – Größenänderung und Überläufe | MDN",
    { tabId: 2 },
  );
  const news = visit(
    start + 40 * MIN,
    "https://www.derstandard.at/wirtschaft",
    "Wirtschaft – derStandard.at › Nachrichten",
    { tabId: 3, windowId: 2 },
  );
  const jp = visit(
    start + 60 * MIN,
    "https://ja.wikipedia.org/wiki/SQLite",
    "SQLite – ウィキペディア",
    { tabId: 4, windowId: 2 },
  );
  const closed = visit(
    start + 70 * MIN,
    "https://stackoverflow.com/questions/927358",
    "How do I undo the most recent local commits in Git? – Stack Overflow",
    { tabId: 5, transition: "form_submit" },
  );
  const front = visit(
    start + 100 * MIN,
    "https://github.com/org/repo/issues?q=is%3Aopen",
    "Issues · org/repo",
    { tabId: 2, openerVisitId: docs.visitId },
  );

  await send(origin, work, [
    { type: "session_start", eventId: uuidv7(start), sessionId: "seed:today", at: start },
    pr,
    interval(start, start + 15 * MIN, "active", pr.visitId),
    interval(start + 15 * MIN, start + 20 * MIN, "idle", pr.visitId),
    docs,
    interval(start + 20 * MIN, start + 35 * MIN, "active", docs.visitId),
    interval(start + 35 * MIN, start + 40 * MIN, "unfocused"),
    news,
    interval(start + 40 * MIN, start + 55 * MIN, "active", news.visitId),
    interval(start + 55 * MIN, start + 60 * MIN, "locked"),
    jp,
    interval(start + 60 * MIN, start + 70 * MIN, "active", jp.visitId),
    closed,
    interval(start + 70 * MIN, start + 80 * MIN, "active", closed.visitId),
    end(closed, start + 80 * MIN),
    {
      type: "gap",
      eventId: uuidv7(start + 80 * MIN),
      start: start + 80 * MIN,
      end: start + 100 * MIN,
      cause: "crash",
    },
    front,
    {
      type: "visit_favicon",
      eventId: uuidv7(start + 100 * MIN),
      visitId: front.visitId,
      favIconUrl: GITHUB_ICON,
      at: start + 100 * MIN,
    },
    interval(start + 100 * MIN, now - 2 * MIN, "active", front.visitId),
  ]);

  const day = 86_400_000;
  await send(origin, work, [
    visit(now - 20 * day, "https://en.wikipedia.org/wiki/Vienna", "Vienna – Wikipedia", {
      source: "import",
      sessionId: undefined,
      tabId: undefined,
      windowId: undefined,
    }),
    visit(
      now - 2 * day,
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      "Rick Astley – Never Gonna Give You Up (Official Music Video)",
      { source: "synced", sessionId: undefined, tabId: undefined, windowId: undefined },
    ),
    visit(
      now - 1 * day,
      "https://news.ycombinator.com/item?id=4242",
      "Show HN: A self-hosted browser history | Hacker News",
      { source: "synced", sessionId: undefined, tabId: undefined, windowId: undefined },
    ),
  ]);
  // A sync call marks the browser as live in the open-tabs panel.
  await ingest(origin, work, "/config", { method: "GET" });

  const snapshot: SyncedTabsSnapshot = {
    devices: [
      {
        syncName: "Pixel 9 Pro",
        lastModified: now - 25 * MIN,
        windows: [
          {
            tabs: [
              {
                url: "https://www.derstandard.at/",
                title: "derStandard.at – Nachrichten in Echtzeit",
              },
              { url: LONG_URL, title: LONG_TITLE },
              { url: "https://maps.google.com/", title: "Google Maps" },
            ],
          },
        ],
      },
      {
        syncName: "iPad Air",
        lastModified: now - 3 * day,
        windows: [
          { tabs: [{ url: "https://en.wikipedia.org/wiki/SQLite", title: "SQLite – Wikipedia" }] },
        ],
      },
    ],
  };
  await ingest(origin, work, "/synced-tabs", { method: "PUT", body: JSON.stringify(snapshot) });

  const dev = numberField(
    await session.send("POST", "/categories", { name: "Development", color: "#0f6cbd" }),
    "id",
  );
  const newsCategory = numberField(
    await session.send("POST", "/categories", { name: "News & Media", color: "#c50f1f" }),
    "id",
  );
  const video = numberField(
    await session.send("POST", "/categories", { name: "Video", color: "#8764b8" }),
    "id",
  );
  for (const [categoryId, kind, value] of [
    [dev, "suffix", "github.com"],
    [dev, "domain", "stackoverflow.com"],
    [dev, "domain", "developer.mozilla.org"],
    [newsCategory, "domain", "derstandard.at"],
    [newsCategory, "domain", "ycombinator.com"],
  ] as const)
    await session.send("POST", "/category-rules", { categoryId, kind, value });
  await session.send("PUT", "/domains/youtube.com/category", { categoryId: video });

  for (const [kind, value] of [
    ["host", "online-banking.example-bank.at"],
    ["suffix", "internal.corp.example"],
    ["pattern", "https://*/admin/*"],
  ] as const)
    await session.send("POST", "/exclusions", { kind, value });
  for (const [domain, param] of [
    ["youtube.com", "v"],
    ["google.com", "q"],
    [null, "page"],
  ] as const)
    await session.send("POST", "/query-params", { domain, param });

  // A phone signed in with the sync code, so the web-sessions list has more than "This session".
  const phone = await fetch(`${origin}/api/v1/auth/join`, {
    method: "POST",
    headers: {
      origin,
      "content-type": "application/json",
      "user-agent":
        "Mozilla/5.0 (Linux; Android 15; Pixel 9 Pro) Chrome/131.0 Mobile Safari/537.36",
    },
    body: JSON.stringify({ syncCode }),
  });
  if (!phone.ok) throw new Error(`auth/join: HTTP ${phone.status}`);

  if (arrayField(await session.get("/visits?limit=1"), "items").length === 0)
    throw new Error("seeded history is missing");
  return start;
}
