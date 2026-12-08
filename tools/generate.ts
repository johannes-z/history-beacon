import { parseArgs } from "node:util";
import { Value } from "@sinclair/typebox/value";
import { uuidv7 } from "@hb/shared/ids";
import { IngestResponse, MAX_BATCH_EVENTS, type TelemetryEvent } from "@hb/shared/telemetry";

const { values: args } = parseArgs({
  options: {
    server: { type: "string", default: "http://localhost:8787" },
    days: { type: "string", default: "30" },
    seed: { type: "string", default: "1" },
  },
});
const origin = new URL(args.server).origin;
const days = Math.max(1, Number(args.days));

/** Deterministic PRNG (mulberry32): the same seed produces the same history. */
let state = Number(args.seed) >>> 0;
function random() {
  state = (state + 0x6d2b79f5) >>> 0;
  let t = state;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const between = (min: number, max: number) => min + Math.floor(random() * (max - min + 1));
const pick = <T>(items: readonly T[]): T => {
  const item = items[Math.floor(random() * items.length)];
  if (item === undefined) throw new Error("pick from empty list");
  return item;
};

const SITES = [
  {
    host: "github.com",
    paths: ["/org/repo/pull/12", "/org/repo/issues", "/notifications", "/org/app"],
    title: "GitHub",
    weight: 8,
  },
  { host: "docs.github.com", paths: ["/en/actions", "/en/rest"], title: "GitHub Docs", weight: 2 },
  {
    host: "stackoverflow.com",
    paths: ["/questions/11227809", "/questions/927358"],
    title: "Stack Overflow",
    weight: 4,
  },
  {
    host: "developer.mozilla.org",
    paths: ["/en-US/docs/Web/API/fetch", "/en-US/docs/Web/CSS/grid"],
    title: "MDN Web Docs",
    weight: 4,
  },
  { host: "react.dev", paths: ["/learn", "/reference/react/useState"], title: "React", weight: 3 },
  { host: "news.ycombinator.com", paths: ["/", "/item?id=4242"], title: "Hacker News", weight: 3 },
  { host: "www.youtube.com", paths: ["/watch?v=dQw4w9WgXcQ", "/"], title: "YouTube", weight: 3 },
  {
    host: "en.wikipedia.org",
    paths: ["/wiki/SQLite", "/wiki/Vienna"],
    title: "Wikipedia",
    weight: 2,
  },
  { host: "mail.example.com", paths: ["/inbox"], title: "Mail", weight: 4 },
  { host: "www.derstandard.at", paths: ["/", "/wirtschaft"], title: "derStandard", weight: 2 },
] as const;
const WEIGHTED = SITES.flatMap((s) => Array.from({ length: s.weight }, () => s));

const svg = (body: string) =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16">${body}</svg>`)}`;
const GITHUB_ICON = svg(
  '<circle cx="8" cy="8" r="8" fill="#24292f"/><path d="M5 12.5c0-2 1-3 3-3s3 1 3 3M5.2 6.5 5 3.5l2 1.3h2l2-1.3-.2 3" stroke="#fff" stroke-width="1.4" fill="none"/>',
);
/** Inline icons, so pages show favicons without loading anything from the sites. Mail has none: it keeps the initial. */
const ICONS: Partial<Record<(typeof SITES)[number]["host"], string>> = {
  "github.com": GITHUB_ICON,
  "docs.github.com": GITHUB_ICON,
  "stackoverflow.com": svg(
    '<path d="M3 10v4h9v-4" stroke="#bcbbbb" stroke-width="1.5" fill="none"/><path d="M5 11.5h5M5.3 9.3l4.9 1M6 6.9l4.5 2.1M7.2 4.6l3.8 3.1M9 2.6l2.8 4" stroke="#f48024" stroke-width="1.5"/>',
  ),
  "developer.mozilla.org": svg(
    '<rect width="16" height="16" rx="2" fill="#1b1b1b"/><path d="M3 12 6 4M6.5 12l3-8M10 4v8M13 4v8" stroke="#fff" stroke-width="1.6"/>',
  ),
  "react.dev": svg(
    '<rect width="16" height="16" rx="3" fill="#23272f"/><g fill="none" stroke="#58c4dc" stroke-width=".9"><ellipse cx="8" cy="8" rx="6.5" ry="2.5"/><ellipse cx="8" cy="8" rx="6.5" ry="2.5" transform="rotate(60 8 8)"/><ellipse cx="8" cy="8" rx="6.5" ry="2.5" transform="rotate(120 8 8)"/></g><circle cx="8" cy="8" r="1.3" fill="#58c4dc"/>',
  ),
  "news.ycombinator.com": svg(
    '<rect width="16" height="16" fill="#ff6600"/><path d="M4.5 3.5 8 9l3.5-5.5M8 9v4" stroke="#fff" stroke-width="1.8" fill="none"/>',
  ),
  "www.youtube.com": svg(
    '<rect y="2.5" width="16" height="11" rx="3" fill="#ff0000"/><path d="M6.5 5.5v5l4.3-2.5z" fill="#fff"/>',
  ),
  "en.wikipedia.org": svg(
    '<circle cx="8" cy="8" r="7.5" fill="#fff" stroke="#a2a9b1"/><path d="M3.5 5.5 6 11.5l2-5 2 5 2.5-6" stroke="#202122" stroke-width="1.2" fill="none"/>',
  ),
  "www.derstandard.at": svg(
    '<rect width="16" height="16" rx="2" fill="#f6c6bd"/><path d="M10.5 3v10M10.5 8.5a3 3 0 1 0 0 1" stroke="#1a1a1a" stroke-width="1.8" fill="none"/>',
  ),
};

async function json(res: Response): Promise<unknown> {
  if (!res.ok) throw new Error(`${res.url}: HTTP ${res.status} ${await res.text()}`);
  return res.json();
}

function field(value: unknown, key: string): string {
  const v = value && typeof value === "object" ? Reflect.get(value, key) : undefined;
  if (typeof v !== "string") throw new Error(`response has no ${key}`);
  return v;
}

/** Signs in through DEV_AUTH_USER: the generator is meant for local development servers only. */
async function syncCode(): Promise<string> {
  const login = await fetch(`${origin}/api/v1/auth/login?returnTo=/`, { redirect: "manual" });
  const cookie = login.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  if (!cookie) throw new Error("no session cookie: is the server running with DEV_AUTH_USER?");
  return field(
    await json(await fetch(`${origin}/api/v1/sync-code`, { headers: { cookie } })),
    "code",
  );
}

type Browser = { apiKey: string; installationId: string };

async function join(code: string, device: string, browser: "chrome" | "brave"): Promise<Browser> {
  const installationId = crypto.randomUUID();
  const body = await json(
    await fetch(`${origin}/api/v1/ingest/join`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        syncCode: code,
        installationId,
        profile: {
          detectedDeviceName: device,
          detectedProfileName: "Default",
          browser,
          browserVersion: "131",
          platform: "win",
        },
      }),
    }),
  );
  return { apiKey: field(body, "apiKey"), installationId };
}

async function send(browser: Browser, events: TelemetryEvent[]) {
  let rejected = 0;
  for (let i = 0; i < events.length; i += MAX_BATCH_EVENTS) {
    const batch = events.slice(i, i + MAX_BATCH_EVENTS);
    for (;;) {
      const res = await fetch(`${origin}/api/v1/ingest/events`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${browser.apiKey}` },
        body: JSON.stringify({
          installationId: browser.installationId,
          sentAt: Date.now(),
          events: batch,
        }),
      });
      if (res.status === 429) {
        await Bun.sleep(Number(res.headers.get("retry-after") ?? 1) * 1000);
        continue;
      }
      const body = await json(res);
      if (!Value.Check(IngestResponse, body)) throw new Error("unexpected ingest response");
      rejected += body.results.filter((r) => r.status === "rejected").length;
      break;
    }
  }
  return rejected;
}

let visitSeq = 0;

/** One browsing session: visits one after another, each with active time and sometimes an idle tail. */
function session(
  start: number,
  visits: number,
  sessionId: string,
): { events: TelemetryEvent[]; end: number } {
  const events: TelemetryEvent[] = [
    { type: "session_start", eventId: uuidv7(start), sessionId, at: start },
  ];
  let at = start;
  const iconSent = new Set<string>();
  for (let i = 0; i < visits; i++) {
    const site = pick(WEIGHTED);
    const path = pick(site.paths);
    const visitId = `gen:${++visitSeq}`;
    const active = between(5, 240) * 1000;
    const idle = random() < 0.15 ? between(30, 600) * 1000 : 0;
    events.push({
      type: "visit_start",
      eventId: uuidv7(at),
      visitId,
      sessionId,
      tabId: 1,
      windowId: 1,
      url: `https://${site.host}${path}`,
      title: `${site.title} – ${path}`,
      at,
      transition: i === 0 || random() < 0.2 ? "typed" : "link",
      qualifiers: [],
      source: "navigation",
    });
    const icon = ICONS[site.host];
    // The server keeps one icon per site: once per session is plenty.
    if (icon && !iconSent.has(site.host)) {
      iconSent.add(site.host);
      events.push({ type: "visit_favicon", eventId: uuidv7(at), visitId, favIconUrl: icon, at });
    }
    events.push({
      type: "interval",
      eventId: uuidv7(at),
      start: at,
      end: at + active,
      state: "active",
      visitId,
    });
    if (idle)
      events.push({
        type: "interval",
        eventId: uuidv7(at),
        start: at + active,
        end: at + active + idle,
        state: "idle",
        visitId,
      });
    at += active + idle;
    events.push({ type: "visit_end", eventId: uuidv7(at), visitId, at, reason: "navigated" });
    at += between(1, 20) * 1000;
  }
  events.push({ type: "session_end", eventId: uuidv7(at), sessionId, at, reason: "shutdown" });
  return { events, end: at };
}

const code = await syncCode();
const browsers = [
  await join(code, "Desktop (generated)", "chrome"),
  await join(code, "Laptop (generated)", "brave"),
];
const today = new Date();
today.setHours(0, 0, 0, 0);

let total = 0;
let rejected = 0;
for (const [b, browser] of browsers.entries()) {
  const events: TelemetryEvent[] = [];
  for (let d = days; d >= 1; d--) {
    const day = today.getTime() - d * 86_400_000;
    const weekend = [0, 6].includes(new Date(day).getDay());
    if (random() < (weekend ? 0.5 : 0.1) + b * 0.3) continue;
    let at = day + between(7, 10) * 3_600_000 + between(0, 59) * 60_000;
    for (let s = 0; s < between(1, 3); s++) {
      const result = session(at, between(8, 40), `gen:${b}:${d}:${s}`);
      events.push(...result.events);
      at = result.end + between(1, 4) * 3_600_000;
    }
  }
  total += events.length;
  rejected += await send(browser, events);
}

process.stdout.write(
  `generated ${total} events for ${browsers.length} browsers over ${days} days (${rejected} rejected)\n`,
);
