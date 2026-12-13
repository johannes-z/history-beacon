import { afterAll, beforeAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type BrowserContext, type Page, type Worker } from "playwright";

const root = join(import.meta.dir, "..");
const repo = join(root, "../..");
// Parallel runs each need their own port.
const PORT = Number(process.env.E2E_PORT ?? 8799);
const ORIGIN = `http://localhost:${PORT}`;
const SITE = "https://example.test";
const ICON_SITE = "https://icons.test";

let server: Bun.Subprocess;
let context: BrowserContext;
let worker: Worker;
let extensionId: string;
let cookie: string;
const temp = mkdtempSync(join(tmpdir(), "hb-e2e-"));

async function waitFor<T>(
  what: string,
  probe: () => Promise<T | null | undefined>,
  timeoutMs = 20_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await probe();
    if (value !== null && value !== undefined) return value;
    await Bun.sleep(250);
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function apiGet(path: string): Promise<unknown> {
  const res = await fetch(`${ORIGIN}/api/v1${path}`, { headers: { cookie } });
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return res.json();
}

function stringField(value: unknown, key: string): string {
  const field = value && typeof value === "object" ? Reflect.get(value, key) : undefined;
  if (typeof field !== "string") throw new Error(`missing ${key}`);
  return field;
}

async function sendToWorker(page: Page, type: "syncNow" | "status") {
  await page.evaluate((t) => chrome.runtime.sendMessage({ type: t }), type);
}

beforeAll(async () => {
  const build = Bun.spawnSync(["bun", "build.ts", "--e2e", "--dev"], {
    cwd: root,
    stderr: "inherit",
  });
  if (build.exitCode !== 0) throw new Error("extension build failed");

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
  await waitFor(
    "server",
    async () => (await fetch(`${ORIGIN}/api/health`).catch(() => null))?.ok || null,
  );

  const login = await fetch(`${ORIGIN}/api/v1/auth/login?returnTo=/`, { redirect: "manual" });
  cookie = login.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");

  const dist = join(root, "dist-e2e");
  context = await chromium.launchPersistentContext(join(temp, "profile"), {
    channel: "chromium",
    headless: true,
    args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`],
  });
  // Served by Playwright, so the test needs no internet; the extension sees ordinary https navigations.
  await context.route(`${SITE}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    return route.fulfill({
      contentType: "text/html",
      body: `<title>Page ${path}</title><h1>${path}</h1>`,
    });
  });
  // An inline icon: Chromium loads favicons outside the page, where routes can't serve them.
  const icon = `data:image/png;base64,${readFileSync(join(dist, "icons/16.png")).toString("base64")}`;
  await context.route(`${ICON_SITE}/**`, (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<title>Icon site</title><link rel="icon" href="${icon}"><h1>Icon site</h1>`,
    }),
  );
  worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  extensionId = new URL(worker.url()).host;
}, 120_000);

afterAll(async () => {
  await context?.close();
  server?.kill();
  await server?.exited;
  rmSync(temp, { recursive: true, force: true });
});

test("connects with a sync code, records visits with time and delivers them", async () => {
  const { code } = { code: stringField(await apiGet("/sync-code"), "code") };

  // The worker opens the options page itself on install.
  const options = await waitFor("options page", async () =>
    context.pages().find((p) => p.url().endsWith("/options.html")),
  );
  await options.waitForLoadState();
  await options.getByLabel("Server address").fill(ORIGIN);
  await options.getByLabel("Sync code").fill(code);
  await options.getByRole("button", { name: "Connect", exact: true }).click();
  await options.getByText("Connected", { exact: true }).first().waitFor({ timeout: 20_000 });

  const tab = await context.newPage();
  await tab.goto(`${SITE}/one`);
  await tab.bringToFront();
  await Bun.sleep(1500);
  await tab.goto(`${SITE}/two`);
  await Bun.sleep(1500);
  await tab.close();

  await sendToWorker(options, "syncNow");
  const visits = await waitFor("visits on the server", async () => {
    await sendToWorker(options, "syncNow");
    const body = await apiGet("/visits?limit=50");
    const items = body && typeof body === "object" ? Reflect.get(body, "items") : null;
    if (!Array.isArray(items)) return null;
    const ours = items.filter((v: unknown) => stringField(v, "url").startsWith(SITE));
    return ours.length >= 2 ? ours : null;
  });

  const urls = visits.map((v: unknown) => stringField(v, "url")).sort();
  expect(urls).toEqual([`${SITE}/one`, `${SITE}/two`]);
  const first = visits.find((v: unknown) => stringField(v, "url") === `${SITE}/one`);
  const foreground = first && typeof first === "object" ? Reflect.get(first, "foregroundMs") : null;
  expect(typeof foreground).toBe("number");
  // Without an interactive desktop (CI, remote shells) the OS reports "locked", which correctly earns no foreground time.
  const idle = await worker.evaluate(() => chrome.idle.queryState(60));
  if (idle === "locked") expect(foreground).toBe(0);
  else expect(Number(foreground)).toBeGreaterThan(500);
}, 90_000);

test("with the live connection open, a visit reaches the server without waiting for the interval", async () => {
  const options = await waitFor("options page", async () =>
    context.pages().find((p) => p.url().endsWith("/options.html")),
  );
  await waitFor("live connection", async () => {
    const res: unknown = await options.evaluate(() =>
      chrome.runtime.sendMessage({ type: "status" }),
    );
    const status = res && typeof res === "object" ? Reflect.get(res, "status") : null;
    return status && typeof status === "object" && Reflect.get(status, "live") === true
      ? true
      : null;
  });

  const tab = await context.newPage();
  const started = Date.now();
  await tab.goto(`${SITE}/live`);
  // No "Sync now" here, and the sync alarm fires at most every 30 s.
  await waitFor(
    "the live visit on the server",
    async () => {
      const body = await apiGet("/visits?limit=50");
      const items = body && typeof body === "object" ? Reflect.get(body, "items") : null;
      return Array.isArray(items) &&
        items.some((v: unknown) => stringField(v, "url") === `${SITE}/live`)
        ? true
        : null;
    },
    10_000,
  );
  expect(Date.now() - started).toBeLessThan(10_000);
  await tab.close();
}, 60_000);

test("the history page lists, filters and removes the browser's own history", async () => {
  // A second site keeps the top sites listed while example.test is the chosen one.
  await worker.evaluate(() => chrome.history.addUrl({ url: "https://other.test/" }));
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/history.html`);
  expect(page.url()).toBe(`chrome-extension://${extensionId}/history.html`);
  await expect(
    page.getByRole("link", { name: "Open History Beacon" }).getAttribute("href"),
  ).resolves.toBe(`${ORIGIN}/history`);
  const today = page.getByRole("region", { name: "Today" });
  // Consecutive pages of example.test form one collapsed host group.
  await today.getByRole("button", { name: /^Show the \d+ pages from example\.test$/ }).click();
  await today.getByRole("link", { name: "Page /one" }).waitFor();
  await today.getByRole("link", { name: "Page /two" }).waitFor();

  // Quick filters: a time range toggles off when clicked again; a site stays until its tag is dismissed.
  const filters = page.getByRole("group", { name: "Quick filters" });
  await filters.getByRole("button", { name: "Yesterday" }).click();
  await page.getByText("Nothing found.").waitFor();
  await filters.getByRole("button", { name: "Yesterday" }).click();
  await today.getByRole("link", { name: "Page /one" }).waitFor();
  const topSite = filters.getByRole("button", { name: /^example\.test \d+$/ });
  await topSite.click();
  await filters.getByRole("button", { name: /^other\.test \d+$/ }).waitFor();
  const clearHost = filters.getByRole("button", {
    name: "Show all sites again, not only example.test",
  });
  await clearHost.click();
  await clearHost.waitFor({ state: "detached" });
  // The site's top-site tag comes back unselected.
  expect(await topSite.getAttribute("aria-pressed")).toBe("false");
  expect(
    await filters.getByRole("button", { name: "Yesterday" }).getAttribute("aria-pressed"),
  ).toBe("false");

  // Inside a word: Chrome's own search matches word prefixes only and would find nothing.
  await page.getByRole("searchbox").fill("wo");
  await page.getByRole("link", { name: "Page /one" }).waitFor({ state: "detached" });
  await page.getByRole("link", { name: "Page /two" }).waitFor();

  await page.getByRole("button", { name: "Remove Page /two from the browser history" }).click();
  await page.getByText("Nothing found.").waitFor();
  const left = await worker.evaluate(
    (url) => chrome.history.search({ text: url, startTime: 0 }),
    `${SITE}/two`,
  );
  expect(left).toEqual([]);

  // The test browser has no synced devices.
  await page.getByRole("tab", { name: "Tabs from other devices" }).click();
  await page.getByText(/^No tabs from other devices\./).waitFor();

  // A click anywhere on a row opens its page, not only one on the title.
  await page.getByRole("tab", { name: "History" }).click();
  await page.getByRole("searchbox").fill("one");
  await page
    .getByRole("listitem")
    .filter({ has: page.getByRole("link", { name: "Page /one" }) })
    .click({ position: { x: 8, y: 8 } });
  await page.waitForURL(`${SITE}/one`);
});

test("hosts without an icon on the server get the one the browser has cached", async () => {
  const options = await waitFor("options page", async () =>
    context.pages().find((p) => p.url().endsWith("/options.html")),
  );
  const iconOf = async (url: string) => {
    const body = await apiGet("/visits?limit=50");
    const items = body && typeof body === "object" ? Reflect.get(body, "items") : null;
    if (!Array.isArray(items)) return undefined;
    const visit = items.find((v: unknown) => stringField(v, "url") === url);
    return visit === undefined ? undefined : (Reflect.get(visit, "faviconUrl") ?? null);
  };

  const tab = await context.newPage();
  await tab.goto(`${ICON_SITE}/`);
  await Bun.sleep(1500);
  await tab.close();
  // The tab reports its icon first; removing it on the server leaves the host as one without an icon.
  await waitFor("the tab's icon on the server", async () => {
    await sendToWorker(options, "syncNow");
    const icon = await iconOf(`${ICON_SITE}/`);
    return typeof icon === "string" ? icon : null;
  });
  const db = new Database(join(temp, "e2e.db"));
  db.run(
    "DELETE FROM host_icons WHERE host_id = (SELECT id FROM hosts WHERE hostname = 'icons.test')",
  );
  db.close();
  expect(await iconOf(`${ICON_SITE}/`)).toBeNull();

  const backfilled = await waitFor("the backfilled icon", async () => {
    await sendToWorker(options, "syncNow");
    const icon = await iconOf(`${ICON_SITE}/`);
    return typeof icon === "string" ? icon : null;
  });
  expect(backfilled).toStartWith("data:image/");
  // example.test serves no icon: Chromium's default icon must not be taken for one.
  expect(await iconOf(`${SITE}/one`)).toBeNull();
}, 60_000);
