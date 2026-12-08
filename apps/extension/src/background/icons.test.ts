import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { FAVICON_MAX_LENGTH } from "@hb/shared/telemetry";
import { DEFAULT_PRIVACY_RULES, sanitizeUrl } from "@hb/shared/url";
import { updateSettings } from "../store/settings.ts";
import { fakeServer, installChrome, type RecordedRequest, type Reply } from "../testing/fakes.ts";
import { backfillIcons } from "./icons.ts";

const EXTENSION = "chrome-extension://hb";
/** A PNG-signed stand-in for an icon of `length` bytes. */
const png = (fill: number, length: number) => {
  const b = new Uint8Array(length).fill(fill);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return b;
};
const dataUrl = (b: Uint8Array) => `data:image/png;base64,${Buffer.from(b).toString("base64")}`;

type Sizes = Record<number, Uint8Array<ArrayBuffer>>;
const DEFAULT_ICON: Sizes = { 32: png(0, 40), 16: png(0, 20) };
const GITHUB = { 32: png(1, 300), 16: png(1, 100) };
// Over the size limit once base64-encoded at 32 px, within it at 16 px.
const HEAVY = { 32: png(2, FAVICON_MAX_LENGTH), 16: png(2, 200) };

const sanitize = (url: string) =>
  sanitizeUrl(url, {
    ...DEFAULT_PRIVACY_RULES,
    exclusions: [{ kind: "host", value: "bank.example" }],
  });

const isIconRead = (req: RecordedRequest) => req.url.href.startsWith(`${EXTENSION}/_favicon/?`);

let server: ReturnType<typeof fakeServer>;
let missingPages: Record<string, { items: { host: string; url: string }[]; next: string | null }>;
let cache: Record<string, Sizes>;

function respond(req: RecordedRequest): Reply {
  if (isIconRead(req)) {
    const icons = cache[req.url.searchParams.get("pageUrl") ?? ""] ?? DEFAULT_ICON;
    const icon = icons[Number(req.url.searchParams.get("size"))];
    // Like Chromium: no content type.
    return icon ? { status: 200, bytes: icon } : { status: 404 };
  }
  if (req.url.pathname === "/api/v1/ingest/icons/missing") {
    const page = missingPages[req.url.searchParams.get("after") ?? ""];
    return page ? { status: 200, json: page } : { status: 404 };
  }
  if (req.url.pathname === "/api/v1/ingest/icons") return { status: 200, json: { stored: 1 } };
  return { status: 500 };
}

const uploads = () =>
  server.requests.filter((r) => r.method === "PUT" && r.url.pathname === "/api/v1/ingest/icons");
const iconReads = () => server.requests.filter(isIconRead);

beforeEach(async () => {
  installChrome({ runtime: { getURL: (path: string) => `${EXTENSION}${path}` } });
  await updateSettings({ serverUrl: "https://hb.example", apiKey: "hb_k" });
  cache = {};
  missingPages = {};
  server = fakeServer(respond);
});
afterEach(() => server.restore());

describe("icon backfill", () => {
  test("uploads the browser's cached icons for every page of missing hosts", async () => {
    cache = {
      "https://github.com/oven-sh/bun": GITHUB,
      "https://heavy.example/": HEAVY,
    };
    missingPages = {
      "": {
        items: [
          { host: "github.com", url: "https://github.com/oven-sh/bun" },
          { host: "no-icon.example", url: "https://no-icon.example/" },
        ],
        next: "no-icon.example",
      },
      "no-icon.example": {
        items: [{ host: "heavy.example", url: "https://heavy.example/" }],
        next: null,
      },
    };
    await backfillIcons(sanitize);
    expect(uploads().map((r) => r.body)).toEqual([
      { icons: [{ host: "github.com", favIconUrl: dataUrl(GITHUB[32]) }] },
      { icons: [{ host: "heavy.example", favIconUrl: dataUrl(HEAVY[16]) }] },
    ]);
    expect(uploads()[0]?.headers.get("authorization")).toBe("Bearer hb_k");
  });

  test("hosts the browser has no icon for, or only an oversized or non-PNG one, get none", async () => {
    cache = {
      "https://huge.example/": { 32: png(3, 4000), 16: png(3, 2000) },
      "https://odd.example/": { 32: new Uint8Array(300).fill(4), 16: new Uint8Array(100) },
    };
    missingPages = {
      "": {
        items: [
          { host: "no-icon.example", url: "https://no-icon.example/" },
          { host: "huge.example", url: "https://huge.example/" },
          { host: "odd.example", url: "https://odd.example/" },
        ],
        next: null,
      },
    };
    await backfillIcons(sanitize);
    expect(uploads()).toEqual([]);
  });

  test("excluded hosts' icons are never read", async () => {
    cache = { "https://bank.example/": GITHUB, "https://github.com/": GITHUB };
    missingPages = {
      "": {
        items: [
          { host: "bank.example", url: "https://bank.example/" },
          { host: "github.com", url: "https://github.com/" },
        ],
        next: null,
      },
    };
    await backfillIcons(sanitize);
    expect(iconReads().map((r) => r.url.searchParams.get("pageUrl"))).toEqual([
      "https://github.com/",
      "https://icon-probe.invalid/",
    ]);
    expect(uploads().map((r) => r.body)).toEqual([
      { icons: [{ host: "github.com", favIconUrl: dataUrl(GITHUB[32]) }] },
    ]);
  });

  test("does nothing before the extension is connected", async () => {
    await updateSettings({ apiKey: null });
    await backfillIcons(sanitize);
    expect(server.requests).toEqual([]);
  });

  test("a failing server request fails the run", async () => {
    await expect(backfillIcons(sanitize)).rejects.toThrow("HTTP 404");
  });
});
