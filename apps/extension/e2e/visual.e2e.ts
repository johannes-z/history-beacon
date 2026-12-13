import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type BrowserContext, type Page } from "playwright";
import { layoutProblems } from "../../../tools/e2e/layout.ts";
import { LONG_TITLE } from "../../../tools/e2e/seed.ts";
import {
  REPO,
  signIn,
  startServer,
  stringField,
  waitFor,
  type TestServer,
} from "../../../tools/e2e/server.ts";

const root = join(import.meta.dir, "..");
const SCREENSHOTS = join(REPO, "dist/e2e-screenshots/extension");
const SITE = "https://example.test";

const WIDTHS = [
  { name: "mobile", viewport: { width: 390, height: 844 } },
  { name: "laptop", viewport: { width: 1366, height: 768 } },
  { name: "desktop", viewport: { width: 1920, height: 1080 } },
] as const;
// Chrome sizes a popup to its content (360px wide here), so it has one real size.
const POPUP_VIEWPORT = { width: 360, height: 600 };

let server: TestServer;
let context: BrowserContext;
let extensionId = "";
const temp = mkdtempSync(join(tmpdir(), "hb-ext-visual-"));

// Language and theme follow the browser while the server's display settings are "system".
async function germanDark(page: Page) {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.addInitScript(() =>
    Object.defineProperty(Navigator.prototype, "languages", { get: () => ["de-DE", "de"] }),
  );
}

/** Opens an extension page, waits for it to be ready, screenshots it and returns what went wrong. */
async function capture(
  path: string,
  name: string,
  viewport: { width: number; height: number },
  ready: (page: Page) => Promise<void>,
  hooks: { act?: (page: Page) => Promise<void>; prepare?: (page: Page) => Promise<void> } = {},
): Promise<string[]> {
  const page = await context.newPage();
  const problems: string[] = [];
  page.on("pageerror", (err) => problems.push(`page error: ${err.message}`));
  page.on("console", (msg) => {
    if (msg.type() === "error" || msg.type() === "warning")
      problems.push(`console ${msg.type()}: ${msg.text()}`);
  });
  try {
    await page.setViewportSize(viewport);
    await hooks.prepare?.(page);
    await page.goto(`chrome-extension://${extensionId}/${path}`);
    await ready(page);
    await hooks.act?.(page);
    await page.waitForTimeout(400);
    const found = await layoutProblems(page, {
      fills: false,
      documentScrolls: true,
    });
    mkdirSync(join(SCREENSHOTS, name.split("/")[0] ?? ""), { recursive: true });
    await page.screenshot({
      path: join(SCREENSHOTS, `${name}.png`),
      fullPage: true,
    });
    return [...problems, ...found];
  } finally {
    await page.close();
  }
}

beforeAll(async () => {
  const build = Bun.spawnSync(["bun", "build.ts", "--e2e", "--dev"], {
    cwd: root,
    stderr: "inherit",
  });
  if (build.exitCode !== 0) throw new Error("extension build failed");
  // Parallel runs each need their own port.
  server = await startServer(Number(process.env.E2E_PORT ?? 8795));

  const dist = join(root, "dist-e2e");
  context = await chromium.launchPersistentContext(join(temp, "profile"), {
    channel: "chromium",
    headless: true,
    locale: "en-US",
    timezoneId: "Europe/Vienna",
    args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`],
  });
  await context.route(`${SITE}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    const title = path === "/long" ? LONG_TITLE : `Page ${path}`;
    return route.fulfill({
      contentType: "text/html",
      body: `<title>${title}</title><h1>${path}</h1>`,
    });
  });
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  extensionId = new URL(worker.url()).host;
  // The worker opens the options page on install; the captures use their own pages.
  const welcome = await waitFor("options page", async () =>
    context.pages().find((p) => p.url().endsWith("/options.html")),
  );
  await welcome.close();
}, 120_000);

afterAll(async () => {
  await context?.close();
  await server?.stop();
  rmSync(temp, { recursive: true, force: true });
});

const optionsReady = (p: Page) => p.getByLabel("Server address").waitFor();

test("options before connecting renders flawlessly at every width", async () => {
  for (const w of WIDTHS)
    expect(
      await capture("options.html", `${w.name}/options-unconfigured`, w.viewport, optionsReady),
    ).toEqual([]);
  expect(
    await capture("popup.html", "popup/unconfigured", POPUP_VIEWPORT, (p) =>
      p.getByRole("button", { name: "Connect" }).waitFor(),
    ),
  ).toEqual([]);
}, 120_000);

test("connected pages render flawlessly at every width", async () => {
  const session = await signIn(server.origin);
  const code = stringField(await session.get("/sync-code"), "code");
  const options = await context.newPage();
  await options.goto(`chrome-extension://${extensionId}/options.html`);
  await options.getByLabel("Server address").fill(server.origin);
  await options.getByLabel("Sync code").fill(code);
  await options.getByRole("button", { name: "Connect", exact: true }).click();
  await options.getByText("Connected", { exact: true }).first().waitFor({ timeout: 20_000 });
  await options.close();

  const tab = await context.newPage();
  for (const path of ["/one", "/two", "/long"]) {
    await tab.goto(`${SITE}${path}`);
    await Bun.sleep(300);
  }
  await tab.close();

  const connected = (p: Page) => p.getByText("Connected", { exact: true }).first().waitFor();
  const connectedDe = (p: Page) => p.getByText("Verbunden", { exact: true }).first().waitFor();
  const history = async (p: Page) => {
    const today = p.getByRole("region", { name: "Today" });
    await today.getByRole("button", { name: /^Show the \d+ pages from example\.test$/ }).click();
    await today.getByRole("link", { name: LONG_TITLE }).waitFor();
  };
  const chooseDevice = async (p: Page) => {
    await p.getByRole("button", { name: "Connect again" }).click();
    await p.getByLabel("Sync code").fill(code);
    await p.getByRole("button", { name: "Connect", exact: true }).click();
    await p.getByRole("radio", { name: "A new device" }).waitFor();
  };
  for (const w of WIDTHS) {
    expect(
      await capture("options.html", `${w.name}/options-connected`, w.viewport, connected),
    ).toEqual([]);
    expect(
      await capture("options.html", `${w.name}/options-choose-device`, w.viewport, connected, {
        act: chooseDevice,
      }),
    ).toEqual([]);
    expect(
      await capture(
        "options.html",
        `${w.name}/options-connected-de-dark`,
        w.viewport,
        connectedDe,
        {
          prepare: germanDark,
        },
      ),
    ).toEqual([]);
    expect(await capture("history.html", `${w.name}/history`, w.viewport, history)).toEqual([]);
    expect(
      await capture("history.html", `${w.name}/history-empty-search`, w.viewport, history, {
        act: async (p) => {
          await p.getByRole("searchbox").fill("zzzz-nothing");
          await p.getByText("Nothing found.").waitFor();
        },
      }),
    ).toEqual([]);
    expect(
      await capture("history.html", `${w.name}/history-quick-filters`, w.viewport, history, {
        act: async (p) => {
          const filters = p.getByRole("group", { name: "Quick filters" });
          await filters.getByRole("button", { name: "Today" }).click();
          await filters.getByRole("button", { name: /^example\.test \d+$/ }).click();
          await filters
            .getByRole("button", { name: "Show all sites again, not only example.test" })
            .waitFor();
        },
      }),
    ).toEqual([]);
    expect(
      await capture("history.html", `${w.name}/history-other-devices`, w.viewport, history, {
        act: async (p) => {
          await p.getByRole("tab", { name: "Tabs from other devices" }).click();
          await p.getByText(/^No tabs from other devices\./).waitFor();
        },
      }),
    ).toEqual([]);
  }
  expect(await capture("popup.html", "popup/connected", POPUP_VIEWPORT, connected)).toEqual([]);
  expect(
    await capture("popup.html", "popup/connected-de-dark", POPUP_VIEWPORT, connectedDe, {
      prepare: germanDark,
    }),
  ).toEqual([]);
  expect(
    await capture("popup.html", "popup/paused", POPUP_VIEWPORT, connected, {
      act: async (p) => {
        await p.getByRole("switch", { name: "Collect activity" }).click();
        await p.getByRole("switch", { name: "Collect activity", checked: false }).waitFor();
        await p.getByText("Paused", { exact: true }).waitFor();
      },
    }),
  ).toEqual([]);
}, 240_000);
