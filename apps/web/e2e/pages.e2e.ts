import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type BrowserContextOptions, type Page } from "playwright";

const repo = join(import.meta.dir, "../../..");
const PORT = 8798;
const ORIGIN = `http://localhost:${PORT}`;
const SCREENSHOTS = join(repo, "dist/e2e-screenshots");

const LAYOUTS = [
  { name: "wide", viewport: { width: 2560, height: 1300 }, colorScheme: "light" },
  { name: "laptop", viewport: { width: 1100, height: 800 }, colorScheme: "light" },
  { name: "dark", viewport: { width: 1400, height: 900 }, colorScheme: "dark" },
  { name: "phone", viewport: { width: 390, height: 844 }, colorScheme: "light" },
] as const;

/** Requests the shell needs before any page renders; every other API call is held for the skeleton screenshot. */
const SHELL_API = /\/api\/v1\/(auth\/me|preferences)$/;

/** Every page of the web app with something it must show once its data has loaded. */
const PAGES: {
  path: string;
  name?: string;
  search?: () => string;
  heading: string;
  shows: (page: Page) => Promise<void>;
  /** The page fills <main> and scrolls its own list, so <main> itself never scrolls. */
  fills?: true;
}[] = [
  {
    path: "/history",
    heading: "History",
    fills: true,
    shows: (p) =>
      p
        .getByRole("link", { name: /GitHub/ })
        .first()
        .waitFor(),
  },
  {
    path: "/dashboard",
    heading: "Dashboard",
    shows: (p) => p.getByText("github.com").first().waitFor(),
  },
  {
    path: "/timeline",
    heading: "Timeline",
    shows: (p) => p.getByText("No activity on this day.").waitFor(),
  },
  {
    path: "/timeline",
    name: "/timeline-busy-day",
    search: () => `?day=${busyDay}`,
    heading: "Timeline",
    shows: (p) => p.getByText("Laptop (generated)").first().waitFor(),
  },
  {
    path: "/domains",
    heading: "Domains",
    shows: (p) => p.getByRole("link", { name: "github.com" }).first().waitFor(),
  },
  {
    path: "/domains/github.com",
    heading: "github.com",
    shows: (p) => p.getByText("/org/repo/issues").first().waitFor(),
  },
  {
    path: "/sessions",
    heading: "Sessions",
    shows: (p) =>
      p
        .getByRole("button", { name: /Show visits of the session/ })
        .first()
        .waitFor(),
  },
  {
    path: "/settings/display",
    heading: "Settings",
    shows: (p) => p.getByRole("combobox", { name: "Theme" }).waitFor(),
  },
  {
    path: "/settings/devices",
    heading: "Settings",
    shows: (p) => p.getByRole("button", { name: "Show sync code" }).waitFor(),
  },
  {
    path: "/settings/web-sessions",
    heading: "Settings",
    shows: (p) => p.getByText("This session").first().waitFor(),
  },
  {
    path: "/settings/synced-devices",
    heading: "Settings",
    shows: (p) => p.getByText(/^No synced devices yet/).waitFor(),
  },
  {
    path: "/settings/privacy",
    heading: "Settings",
    shows: (p) => p.getByRole("button", { name: "Add" }).first().waitFor(),
  },
  {
    path: "/settings/categories",
    heading: "Settings",
    shows: (p) => p.getByRole("button", { name: "Add" }).first().waitFor(),
  },
  {
    path: "/settings/data",
    heading: "Settings",
    shows: (p) => p.getByRole("link", { name: "Download export" }).waitFor(),
  },
  {
    path: "/settings/admin",
    heading: "Settings",
    shows: (p) => p.getByRole("table", { name: "Users" }).waitFor(),
  },
  {
    path: "/join",
    heading: "Join with the sync code",
    shows: (p) => p.getByRole("textbox", { name: "Sync code" }).waitFor(),
  },
];

let server: Bun.Subprocess;
let browser: Browser;
let signedIn: BrowserContextOptions["storageState"];
/** The latest day with generated history (the generator ends yesterday and skips some days). */
let busyDay = "";
const temp = mkdtempSync(join(tmpdir(), "hb-web-e2e-"));

async function waitForServer() {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if ((await fetch(`${ORIGIN}/api/health`).catch(() => null))?.ok) return;
    await Bun.sleep(250);
  }
  throw new Error("server did not start");
}

function run(cmd: string[], cwd: string) {
  const result = Bun.spawnSync(cmd, { cwd, stdout: "inherit", stderr: "inherit" });
  if (result.exitCode !== 0) throw new Error(`${cmd.join(" ")} failed`);
}

beforeAll(async () => {
  run(["bun", "run", "build"], join(repo, "apps/web"));
  server = Bun.spawn(["bun", "apps/server/src/index.ts"], {
    cwd: repo,
    env: {
      ...process.env,
      NODE_ENV: "development",
      PUBLIC_URL: ORIGIN,
      ALLOW_INSECURE_LOCALHOST: "true",
      HOST: "127.0.0.1",
      PORT: String(PORT),
      APP_SECRET: "e2e-secret-e2e-secret-e2e-secret-e2e-secret",
      DEV_AUTH_USER: "e2e",
      DATABASE_PATH: join(temp, "e2e.db"),
      WEB_DIST: join(repo, "dist/web"),
      LOG_LEVEL: "warn",
    },
    stdout: "inherit",
    stderr: "inherit",
  });
  await waitForServer();
  run(["bun", "generate.ts", "--server", ORIGIN, "--days", "45"], join(repo, "tools"));

  mkdirSync(SCREENSHOTS, { recursive: true });
  browser = await chromium.launch({ channel: "chromium" });
  const login = await browser.newContext();
  await (await login.newPage()).goto(`${ORIGIN}/api/v1/auth/login?returnTo=/`);
  signedIn = await login.storageState();
  const latest: unknown = await (await login.request.get(`${ORIGIN}/api/v1/visits?limit=1`)).json();
  const startedAt = Reflect.get(
    Reflect.get(Reflect.get(Object(latest), "items"), 0) ?? {},
    "startedAt",
  );
  if (typeof startedAt !== "number") throw new Error("no generated visits");
  busyDay = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Vienna" }).format(startedAt);
  await login.close();
}, 180_000);

afterAll(async () => {
  await browser?.close();
  server?.kill();
  await server?.exited;
  rmSync(temp, { recursive: true, force: true });
});

for (const layout of LAYOUTS) {
  describe(`${layout.name} layout`, () => {
    for (const target of PAGES) {
      const name = target.name ?? target.path;
      test(`${name} renders without errors`, async () => {
        const context = await browser.newContext({
          viewport: layout.viewport,
          colorScheme: layout.colorScheme,
          locale: "en-US",
          timezoneId: "Europe/Vienna",
          storageState: signedIn,
        });
        const page = await context.newPage();
        const problems: string[] = [];
        page.on("pageerror", (err) => problems.push(`page error: ${err.message}`));
        page.on("console", (msg) => {
          if (msg.type() === "error" || msg.type() === "warning")
            problems.push(`console ${msg.type()}: ${msg.text()}`);
        });
        page.on("response", (res) => {
          if (res.status() >= 400 && res.url().startsWith(`${ORIGIN}/api/`))
            problems.push(`HTTP ${res.status()} ${res.url()}`);
        });
        const held: (() => void)[] = [];
        let holding = true;
        await page.route(`${ORIGIN}/api/v1/**`, async (route) => {
          if (holding && !SHELL_API.test(new URL(route.request().url()).pathname))
            await new Promise<void>((release) => held.push(release));
          await route.continue();
        });
        const shot = (suffix: string) =>
          page.screenshot({
            path: join(SCREENSHOTS, `${layout.name}${name.replaceAll("/", "_")}${suffix}.png`),
          });
        try {
          await page.goto(`${ORIGIN}${target.path}${target.search?.() ?? ""}`);
          const heading = page.getByRole("heading", { level: 1, name: target.heading });
          await heading.waitFor({ timeout: 15_000 });
          if (target.path !== "/join") await shot("-loading");
          holding = false;
          for (const release of held.splice(0)) release();
          await target.shows(page);
          await page.waitForLoadState("networkidle");
          // Loading states are skeletons; no "Loading…" text may be left once the data is in.
          expect(await page.getByText(/^Loading/).count()).toBe(0);

          const layoutProblems = await page.evaluate((fills) => {
            const found: string[] = [];
            const doc = document.documentElement;
            // The shell fills the viewport and scrolls inside <main>; the document itself never scrolls.
            if (doc.scrollHeight > window.innerHeight) found.push("document scrolls vertically");
            if (doc.scrollWidth > window.innerWidth) found.push("document scrolls horizontally");
            const main = document.querySelector("main");
            if (main && main.scrollWidth > main.clientWidth)
              found.push("main scrolls horizontally");
            if (fills && main && main.scrollHeight > main.clientHeight)
              found.push("main scrolls although the page scrolls its own list");
            for (const table of document.querySelectorAll('[role="table"], table')) {
              const box = table.parentElement;
              if (box && box.scrollWidth > box.clientWidth && window.innerWidth > 768)
                found.push(`table scrolls horizontally: ${table.getAttribute("aria-label") ?? ""}`);
            }
            // Virtualized history table: header cells and the first row's cells share their columns.
            const header = document.querySelector('[role="rowgroup"] [role="row"]');
            const row = document
              .querySelectorAll('[role="rowgroup"]')[1]
              ?.querySelector('[role="row"]');
            if (header && row) {
              const lefts = (r: Element) =>
                [...r.children].map((c) => Math.round(c.getBoundingClientRect().left));
              const a = lefts(header);
              const b = lefts(row);
              if (a.length === b.length && a.some((x, i) => Math.abs(x - (b[i] ?? x)) > 1))
                found.push(`table columns misaligned: header ${a.join(",")} vs row ${b.join(",")}`);
            }
            // Div-based tables clip overflowing rows instead of scrolling, hiding the last columns.
            for (const table of document.querySelectorAll('div[role="table"]')) {
              const right = table.getBoundingClientRect().right;
              const last = table.querySelector('[role="row"] > :last-child');
              if (last && last.getBoundingClientRect().right > right + 1)
                found.push(`row wider than its table: ${table.getAttribute("aria-label") ?? ""}`);
            }
            return found;
          }, target.fills === true);
          await shot("");
          const scrolled = await page.evaluate(() => {
            const main = document.querySelector("main");
            if (!main || main.scrollHeight <= main.clientHeight) return false;
            main.scrollTop = main.scrollHeight;
            return true;
          });
          if (scrolled) await shot("-end");
          expect(problems).toEqual([]);
          expect(layoutProblems).toEqual([]);
        } finally {
          holding = false;
          for (const release of held.splice(0)) release();
          await context.close();
        }
      }, 60_000);
    }
  });
}
