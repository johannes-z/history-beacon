import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Browser, type BrowserContextOptions, type Page } from "playwright";
import { layoutProblems, unrollScrolling } from "../../../tools/e2e/layout.ts";
import { seedRichData } from "../../../tools/e2e/seed.ts";
import {
  arrayField,
  buildWeb,
  generateHistory,
  numberField,
  REPO,
  signIn,
  startServer,
  type TestServer,
} from "../../../tools/e2e/server.ts";

const SCREENSHOTS = join(REPO, "dist/e2e-screenshots/web");

/** Every page must be flawless at all three widths; dark mode is checked once at laptop width. */
const VARIANTS = [
  {
    name: "mobile",
    viewport: { width: 390, height: 844 },
    colorScheme: "light",
  },
  {
    name: "laptop",
    viewport: { width: 1366, height: 768 },
    colorScheme: "light",
  },
  {
    name: "desktop",
    viewport: { width: 1920, height: 1080 },
    colorScheme: "light",
  },
  {
    name: "laptop-dark",
    viewport: { width: 1366, height: 768 },
    colorScheme: "dark",
  },
] as const;

/** Requests the shell needs before any page renders; every other API call is held for the skeleton screenshot. */
const SHELL_API = /\/api\/v1\/(auth\/me|preferences)$/;

type Screen = {
  name: string;
  url: () => string;
  heading: string;
  shows: (page: Page) => Promise<void>;
  /** Opens a dialog, panel or expanded row after the data has loaded. */
  act?: (page: Page) => Promise<void>;
  /** The page fills <main> and scrolls its own list, so <main> itself never scrolls. */
  fills?: true;
  signedOut?: true;
  /** Requests this screen fails on purpose, e.g. a wrong sync code. */
  expectedErrors?: RegExp;
};

/** Switches every chart on the page to its table view. */
async function showChartTables(page: Page) {
  const buttons = page.getByRole("button", { name: "Show table" });
  const count = await buttons.count();
  expect(count).toBeGreaterThan(0);
  for (let i = 0; i < count; i++) await buttons.first().click();
  await page
    .getByRole("button", { name: "Show chart" })
    .nth(count - 1)
    .waitFor();
  // A virtual table that renders no rows still shows its header and an empty body of full height.
  const emptyTables = await page.evaluate(() =>
    [...document.querySelectorAll('div[role="table"]')]
      .filter((table) => table.querySelectorAll('[role="cell"]').length === 0)
      .map((table) => table.getAttribute("aria-label") ?? ""),
  );
  expect(emptyTables).toEqual([]);
}

/** The navigation toggle's icon and every nav item's icon, top to bottom, in the drawer or the rail. */
function navIconBoxes(page: Page) {
  return page.evaluate(() =>
    [
      ...document.querySelectorAll(
        'button[aria-label="Toggle navigation"], .fui-NavItem, nav[aria-label="Main navigation"] a',
      ),
    ].map((el) => {
      const icon = [...el.querySelectorAll("svg")].find((svg) => svg.getBoundingClientRect().width);
      const { x, y, width, height } = (icon ?? el).getBoundingClientRect();
      return { label: el.getAttribute("aria-label") ?? el.textContent ?? "", x, y, width, height };
    }),
  );
}

/** The drawer collapses to the rail with every icon where it was; a phone opens the overlay drawer instead. */
async function toggleNavigation(page: Page) {
  const before = await navIconBoxes(page);
  await page.getByRole("button", { name: "Toggle navigation" }).first().click();
  await page.locator('[aria-current="page"]').first().waitFor();
  if ((page.viewportSize()?.width ?? 0) <= 768) return;
  const after = await navIconBoxes(page);
  expect(after.length).toBe(before.length);
  const moved = before.flatMap((b, i) => {
    const a = after[i];
    const keys = ["x", "y", "width", "height"] as const;
    return a && keys.every((k) => Math.abs(a[k] - b[k]) <= 0.5)
      ? []
      : [`${b.label}: ${JSON.stringify(b)} -> ${JSON.stringify(a)}`];
  });
  expect(moved).toEqual([]);
}

/** Every heatmap cell is square; the grid is one tab stop; a cell opens exactly its visits in History. */
async function drillIntoHeatmap(page: Page) {
  const cells = page.getByRole("grid", { name: /^When you browse/ }).getByRole("link");
  const sizes = await cells.evaluateAll((links) =>
    links.map((l) => [l.getBoundingClientRect().width, l.getBoundingClientRect().height]),
  );
  expect(sizes.length).toBe(7 * 24);
  expect(sizes.filter(([w = 0, h = 0]) => Math.abs(w - h) > 0.5 || w < 10)).toEqual([]);
  const isFocused = (i: number) => cells.nth(i).evaluate((el) => el === document.activeElement);
  await cells.first().focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowDown");
  expect(await isFocused(24 + 1)).toBe(true);
  await page.keyboard.press("Tab");
  expect(await page.evaluate(() => document.activeElement?.closest("table") ?? null)).toBeNull();
  await page.keyboard.press("Shift+Tab");
  expect(await isFocused(24 + 1)).toBe(true);
  // A cell whose visits fit on History's first page, so the loaded count is the cell's count.
  const labels = await cells.evaluateAll((links) => links.map((l) => l.getAttribute("aria-label")));
  const index = labels.findIndex((l) => /: ([1-9]\d?|100)$/.test(l ?? ""));
  expect(index).toBeGreaterThanOrEqual(0);
  const count = (labels[index] ?? "").split(": ").at(-1);
  await cells.nth(index).focus();
  await page.keyboard.press(" ");
  await page.getByRole("heading", { level: 1, name: "History" }).waitFor();
  const params = new URL(page.url()).searchParams;
  expect([params.get("q"), params.get("range")]).toEqual([
    expect.stringMatching(/^weekday:[a-z]{3} hour:\d{1,2}$/),
    "30d",
  ]);
  await page.getByText(`${count} ${count === "1" ? "visit" : "visits"} loaded`).waitFor();
}

/** Hovering, then focusing, a pie slice shows its callout beside it, whole and without scrollbars. */
async function hoverPieSlice(page: Page) {
  const slice = page.locator('path[role="option"]').first();
  // The pie at the bottom of the scrolled area leaves no room below: the worst case for the callout.
  await slice.evaluate((el) => el.scrollIntoView({ block: "end" }));
  const box = await slice.boundingBox();
  if (!box) throw new Error("the pie has no slice on screen");
  const check = async () => {
    const surface = page.locator(".fui-PopoverSurface");
    await surface.waitFor();
    const found = await surface.evaluate((s, p) => {
      const r = s.getBoundingClientRect();
      const main = document.querySelector("main")?.getBoundingClientRect();
      const problems: string[] = [];
      if (s.scrollHeight > s.clientHeight || s.scrollWidth > s.clientWidth)
        problems.push("scrolls");
      if (
        !main ||
        r.top < main.top ||
        r.bottom > main.bottom ||
        r.left < main.left ||
        r.right > main.right
      )
        problems.push(`outside the visible page: ${JSON.stringify(r)}`);
      const gap = Math.max(
        r.left - (p.x + p.width),
        p.x - r.right,
        r.top - (p.y + p.height),
        p.y - r.bottom,
      );
      if (gap > 24) problems.push(`${Math.round(gap)}px away from its slice`);
      return problems;
    }, box);
    expect(found).toEqual([]);
  };
  // One pointer move, as a real pointer arriving at the slice: the first hover used to lose its anchor.
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await check();
  await page.mouse.move(0, 0);
  await page.locator(".fui-PopoverSurface").waitFor({ state: "detached" });
  await slice.focus();
  await check();
}

let server: TestServer;
let browser: Browser;
let signedIn: BrowserContextOptions["storageState"];
let busyDay = "";
let longVisitId = 0;

const SCREENS: Screen[] = [
  {
    name: "history",
    url: () => "/history",
    heading: "History",
    fills: true,
    shows: (p) =>
      p
        .getByRole("link", { name: /pull request title/ })
        .first()
        .waitFor(),
  },
  {
    name: "history-filtered",
    url: () =>
      `/history?q=${encodeURIComponent('site:github.com device:"Surface Laptop" -title:issues')}&group=domain`,
    heading: "History",
    fills: true,
    shows: (p) =>
      p
        .getByRole("link", { name: /pull request title/ })
        .first()
        .waitFor(),
  },
  {
    name: "history-empty",
    url: () => "/history?q=zzzz-no-such-page",
    heading: "History",
    fills: true,
    shows: (p) => p.getByText("No visits match").waitFor(),
  },
  {
    name: "history-open-tabs",
    url: () => "/history?tabs=true",
    heading: "History",
    fills: true,
    shows: (p) => p.getByText("Pixel 9 Pro").first().waitFor(),
  },
  {
    name: "history-visit-detail",
    url: () => `/history?visit=${longVisitId}`,
    heading: "History",
    fills: true,
    shows: (p) =>
      p
        .getByRole("dialog")
        .getByText(/pull request title/)
        .first()
        .waitFor(),
  },
  {
    name: "history-delete-dialog",
    url: () => "/history?q=site:stackoverflow.com",
    heading: "History",
    fills: true,
    shows: (p) =>
      p
        .getByRole("button", { name: /visits to stackoverflow\.com/ })
        .first()
        .waitFor(),
    act: async (p) => {
      const button = p.getByRole("button", { name: "Delete all matching" });
      await button.click();
      await p.getByRole("alertdialog").waitFor();
    },
  },
  {
    name: "history-host-expanded",
    url: () => "/history?q=site:stackoverflow.com&group=date",
    heading: "History",
    fills: true,
    shows: (p) =>
      p
        .getByRole("button", { name: /^Show the \d+ visits to stackoverflow\.com/ })
        .first()
        .waitFor(),
    act: async (p) => {
      await p
        .getByRole("button", { name: /^Show the \d+ visits to stackoverflow\.com/ })
        .first()
        .click();
      await p
        .getByRole("link", { name: /Stack Overflow/ })
        .first()
        .waitFor();
    },
  },
  {
    name: "dashboard",
    url: () => "/dashboard",
    heading: "Dashboard",
    shows: (p) => p.getByText("github.com").first().waitFor(),
  },
  {
    name: "dashboard-tables",
    url: () => "/dashboard",
    heading: "Dashboard",
    shows: (p) => p.getByText("github.com").first().waitFor(),
    act: showChartTables,
  },
  {
    // A wide screen collapses the drawer to the icon rail; a phone opens the overlay drawer.
    name: "nav-toggled",
    url: () => "/dashboard",
    heading: "Dashboard",
    shows: (p) => p.getByText("github.com").first().waitFor(),
    act: toggleNavigation,
  },
  {
    name: "dashboard-pie-hover",
    url: () => "/dashboard",
    heading: "Dashboard",
    shows: (p) => p.getByText("github.com").first().waitFor(),
    act: hoverPieSlice,
  },
  {
    // Ends on History, filtered to the cell's weekday and hour.
    name: "dashboard-heatmap-drill-down",
    url: () => "/dashboard",
    heading: "Dashboard",
    fills: true,
    shows: (p) => p.getByText("github.com").first().waitFor(),
    act: drillIntoHeatmap,
  },
  {
    name: "tabs",
    url: () => "/tabs",
    heading: "Open tabs",
    shows: (p) => p.getByText("Pixel 9 Pro").first().waitFor(),
  },
  {
    name: "timeline-empty",
    url: () => "/timeline?day=2020-01-01",
    heading: "Timeline",
    shows: (p) => p.getByText("No activity on this day.").waitFor(),
  },
  {
    name: "timeline",
    url: () => `/timeline?day=${busyDay}`,
    heading: "Timeline",
    shows: (p) =>
      p
        .getByText(/Surface Laptop Studio/)
        .first()
        .waitFor(),
  },
  {
    name: "timeline-week",
    url: () => `/timeline?day=${busyDay}&zoom=week`,
    heading: "Timeline",
    shows: (p) =>
      p
        .getByText(/Surface Laptop Studio/)
        .first()
        .waitFor(),
  },
  {
    name: "timeline-month",
    url: () => `/timeline?day=${busyDay}&zoom=month`,
    heading: "Timeline",
    shows: (p) =>
      p
        .getByText(/Surface Laptop Studio/)
        .first()
        .waitFor(),
  },
  {
    name: "domains",
    url: () => "/domains",
    heading: "Domains",
    fills: true,
    shows: (p) => p.getByRole("link", { name: "github.com" }).first().waitFor(),
  },
  {
    name: "domain",
    url: () => "/domains/github.com",
    heading: "github.com",
    shows: (p) => p.getByRole("link", { name: "github.com" }).first().waitFor(),
  },
  {
    name: "domain-tables",
    url: () => "/domains/github.com",
    heading: "github.com",
    shows: (p) => p.getByRole("link", { name: "github.com" }).first().waitFor(),
    act: showChartTables,
  },
  {
    name: "sessions",
    url: () => "/sessions",
    heading: "Sessions",
    shows: (p) =>
      p
        .getByRole("button", { name: /Show visits of the session/ })
        .first()
        .waitFor(),
  },
  {
    name: "sessions-expanded",
    url: () => "/sessions",
    heading: "Sessions",
    shows: (p) =>
      p
        .getByRole("button", { name: /Show visits of the session/ })
        .first()
        .waitFor(),
    act: async (p) => {
      await p
        .getByRole("button", { name: /Show visits of the session/ })
        .first()
        .click();
      await p
        .getByRole("link", { name: /pull request title/ })
        .first()
        .waitFor();
    },
  },
  {
    name: "settings-display",
    url: () => "/settings/display",
    heading: "Settings",
    shows: (p) => p.getByRole("radiogroup", { name: "Theme" }).waitFor(),
  },
  {
    name: "settings-devices",
    url: () => "/settings/devices",
    heading: "Settings",
    shows: (p) =>
      p
        .getByText(/Surface Laptop Studio/)
        .first()
        .waitFor(),
  },
  {
    name: "settings-devices-sync-code",
    url: () => "/settings/devices",
    heading: "Settings",
    shows: (p) => p.getByRole("button", { name: "Show sync code" }).waitFor(),
    act: async (p) => {
      await p.getByRole("button", { name: "Show sync code" }).click();
      await p.getByRole("img", { name: /QR/ }).waitFor();
    },
  },
  {
    name: "settings-web-sessions",
    url: () => "/settings/web-sessions",
    heading: "Settings",
    shows: (p) => p.getByText("Chrome on Android").first().waitFor(),
  },
  {
    name: "settings-synced-devices",
    url: () => "/settings/synced-devices",
    heading: "Settings",
    shows: (p) => p.getByText("Pixel 9 Pro").first().waitFor(),
  },
  {
    name: "settings-privacy",
    url: () => "/settings/privacy",
    heading: "Settings",
    shows: (p) => p.getByText("online-banking.example-bank.at").first().waitFor(),
  },
  {
    name: "settings-categories",
    url: () => "/settings/categories",
    heading: "Settings",
    shows: (p) => p.getByText("News & Media").first().waitFor(),
  },
  {
    name: "settings-data",
    url: () => "/settings/data",
    heading: "Settings",
    shows: (p) => p.getByRole("link", { name: "Download export" }).waitFor(),
  },
  {
    name: "settings-diagnostics",
    url: () => "/settings/diagnostics",
    heading: "Settings",
    shows: (p) => p.getByRole("region", { name: / · / }).first().waitFor(),
  },
  {
    name: "settings-admin",
    url: () => "/settings/admin",
    heading: "Settings",
    shows: (p) => p.getByRole("table", { name: "Users" }).waitFor(),
  },
  {
    name: "settings-admin-retention-confirm",
    url: () => "/settings/admin",
    heading: "Settings",
    shows: (p) => p.getByRole("combobox", { name: "Keep history for" }).waitFor(),
    act: async (p) => {
      await p.getByRole("combobox", { name: "Keep history for" }).click();
      await p.getByRole("option", { name: "30 days" }).click();
      await p.getByRole("dialog", { name: "Delete older history?" }).waitFor();
    },
  },
  {
    name: "not-found",
    url: () => "/no-such-page",
    heading: "Page not found",
    shows: (p) => p.getByRole("link", { name: "Go to history" }).waitFor(),
  },
  {
    name: "join",
    url: () => "/join",
    heading: "Join with the sync code",
    signedOut: true,
    shows: (p) => p.getByRole("textbox", { name: "Sync code" }).waitFor(),
  },
  {
    name: "join-wrong-code",
    url: () => "/join",
    heading: "Join with the sync code",
    signedOut: true,
    expectedErrors: /\/api\/v1\/auth\/join$/,
    shows: (p) => p.getByRole("textbox", { name: "Sync code" }).waitFor(),
    act: async (p) => {
      await p.getByRole("textbox", { name: "Sync code" }).fill("AAAAA-BBBBB-CCCCC-DDDDD-EEEEE");
      await p.getByRole("button", { name: "Join", exact: true }).click();
      await p.getByText("This sync code isn't valid.").waitFor();
    },
  },
  {
    name: "signed-out-error",
    url: () => "/history?auth_error=access_denied",
    heading: "",
    signedOut: true,
    expectedErrors: /\/api\/v1\/auth\/me$/,
    shows: (p) => p.getByRole("link", { name: "Sign in" }).waitFor(),
  },
];

beforeAll(async () => {
  buildWeb();
  // Parallel runs (e.g. one per page being restyled) each need their own port.
  server = await startServer(Number(process.env.E2E_PORT ?? 8798));
  generateHistory(server.origin, 45);
  const session = await signIn(server.origin);
  const seedStart = await seedRichData(server.origin, session);
  busyDay = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Vienna",
  }).format(seedStart);
  const long = arrayField(
    await session.get(`/visits?limit=1&q=${encodeURIComponent("title:pull title:request")}`),
    "items",
  )[0];
  longVisitId = numberField(long, "id");

  browser = await chromium.launch({ channel: "chromium" });
  const login = await browser.newContext();
  await (await login.newPage()).goto(`${server.origin}/api/v1/auth/login?returnTo=/`);
  signedIn = await login.storageState();
  await login.close();
}, 240_000);

afterAll(async () => {
  await browser?.close();
  await server?.stop();
});

for (const variant of VARIANTS) {
  describe(variant.name, () => {
    const dir = join(SCREENSHOTS, variant.name);
    mkdirSync(dir, { recursive: true });
    for (const screen of SCREENS) {
      test(`${screen.name} renders flawlessly`, async () => {
        const origin = server.origin;
        const context = await browser.newContext({
          viewport: variant.viewport,
          colorScheme: variant.colorScheme,
          locale: "en-US",
          timezoneId: "Europe/Vienna",
          storageState: screen.signedOut ? undefined : signedIn,
        });
        const page = await context.newPage();
        const problems: string[] = [];
        page.on("pageerror", (err) => problems.push(`page error: ${err.message}`));
        page.on("console", (msg) => {
          const failedOnPurpose =
            msg.type() === "error" &&
            screen.expectedErrors !== undefined &&
            msg.text().startsWith("Failed to load resource");
          if ((msg.type() === "error" || msg.type() === "warning") && !failedOnPurpose)
            problems.push(`console ${msg.type()}: ${msg.text()}`);
        });
        page.on("response", (res) => {
          const path = new URL(res.url()).pathname;
          if (
            res.status() >= 400 &&
            res.url().startsWith(`${origin}/api/`) &&
            !screen.expectedErrors?.test(path)
          )
            problems.push(`HTTP ${res.status()} ${res.url()}`);
        });
        const held: (() => void)[] = [];
        let holding = !screen.signedOut;
        await page.route(`${origin}/api/v1/**`, async (route) => {
          if (holding && !SHELL_API.test(new URL(route.request().url()).pathname))
            await new Promise<void>((release) => held.push(release));
          await route.continue();
        });
        const shot = (suffix: string, fullPage = false) =>
          page.screenshot({
            path: join(dir, `${screen.name}${suffix}.png`),
            fullPage,
          });
        try {
          await page.goto(`${origin}${screen.url()}`);
          if (screen.heading) {
            await page
              .getByRole("heading", { level: 1, name: screen.heading })
              .waitFor({ timeout: 15_000 });
          }
          if (holding) await shot("-loading");
          holding = false;
          for (const release of held.splice(0)) release();
          await screen.shows(page);
          await page.waitForLoadState("networkidle");
          await screen.act?.(page);
          await page.waitForLoadState("networkidle");
          // Loading states are skeletons; no "Loading…" text may be left once the data is in.
          expect(await page.getByText(/^Loading/).count()).toBe(0);
          // Fluent animates dialogs and drawers in; screenshots and geometry need the settled state.
          await page.waitForTimeout(400);
          const found = await layoutProblems(page, {
            fills: screen.fills === true,
            documentScrolls: false,
          });
          await shot("");
          if (await unrollScrolling(page)) await shot("-full", true);
          expect(problems).toEqual([]);
          expect(found).toEqual([]);
        } finally {
          holding = false;
          for (const release of held.splice(0)) release();
          await context.close();
        }
      }, 60_000);
    }
  });
}
