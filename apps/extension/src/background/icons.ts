import { Type } from "@sinclair/typebox";
import { FAVICON_MAX_LENGTH, MissingIcons, type HostIconsUpload } from "@hb/shared/telemetry";
import type { SanitizeResult } from "@hb/shared/url";
import { api } from "../api.ts";
import { getSettings, serverOrigin } from "../store/settings.ts";

// No page of this reserved host can have an icon: Chrome answers with its default icon, which means "none".
const NO_ICON_PAGE = "https://icon-probe.invalid/";
// 32 px stays sharp on high-DPI screens; 16 px when the 32 px icon exceeds the size limit.
const SIZES = [32, 16] as const;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** The browser's cached icon for a page (the "favicon" permission), as a data: URL. */
async function readIcon(pageUrl: string, size: number): Promise<string | null> {
  const url = new URL(chrome.runtime.getURL("/_favicon/"));
  url.searchParams.set("pageUrl", pageUrl);
  url.searchParams.set("size", String(size));
  const res = await fetch(url);
  if (!res.ok) return null;
  const bytes = new Uint8Array(await res.arrayBuffer());
  // Chromium serves these without a content type; its favicon cache holds PNGs.
  if (!PNG_SIGNATURE.every((b, i) => bytes[i] === b)) return null;
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `data:image/png;base64,${btoa(binary)}`;
}

async function browserIcon(pageUrl: string, defaults: Map<number, string | null>) {
  for (const size of SIZES) {
    const icon = await readIcon(pageUrl, size);
    if (icon === null) continue;
    if (!defaults.has(size)) defaults.set(size, await readIcon(NO_ICON_PAGE, size));
    if (icon === defaults.get(size)) return null;
    if (icon.length <= FAVICON_MAX_LENGTH) return icon;
  }
  return null;
}

/** Fills icons of imported and older visits from the browser's cache: no site is contacted, excluded hosts are skipped. */
export async function backfillIcons(sanitize: (url: string) => SanitizeResult) {
  const settings = await getSettings();
  if (!serverOrigin(settings) || !settings.apiKey) return;
  const defaults = new Map<number, string | null>();
  let after: string | null = null;
  do {
    const query: string = after === null ? "" : `?${new URLSearchParams({ after })}`;
    const page = await api(settings, MissingIcons, {
      method: "GET",
      path: `/ingest/icons/missing${query}`,
    });
    if (!page.body) throw new Error("missing icons: empty response");
    const icons: HostIconsUpload["icons"] = [];
    for (const { host, url } of page.body.items) {
      if (!sanitize(url).ok) continue;
      const icon = await browserIcon(url, defaults);
      if (icon !== null) icons.push({ host, favIconUrl: icon });
    }
    if (icons.length > 0)
      await api(settings, Type.Unknown(), {
        method: "PUT",
        path: "/ingest/icons",
        body: { icons },
      });
    after = page.body.next;
  } while (after !== null);
}
