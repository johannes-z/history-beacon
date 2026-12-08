import { Elysia } from "elysia";
import { existsSync, statSync } from "node:fs";
import { resolve, sep } from "node:path";
import type { AppContext } from "../context.ts";
import { randomToken } from "../crypto.ts";

export function htmlCsp(nonce: string) {
  return [
    "default-src 'self'",
    "script-src 'self'",
    `style-src 'self' 'nonce-${nonce}'`,
    // Site favicons are loaded from the sites themselves (validated as http(s) or data:image at ingest).
    "img-src 'self' data: https: http:",
    "connect-src 'self'",
    "font-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/** Serves the built web app; unknown non-API paths fall back to index.html for client-side routing. */
export function webRoutes(ctx: AppContext) {
  const root = resolve(ctx.config.webDist);
  const indexPath = resolve(root, "index.html");

  return new Elysia().get("/*", async ({ request, status }) => {
    const path = decodeURIComponent(new URL(request.url).pathname);
    if (path === "/api" || path.startsWith("/api/")) return status(404, { code: "not_found" });
    const file = resolve(root, `.${path}`);
    if (
      file.startsWith(root + sep) &&
      file !== indexPath &&
      existsSync(file) &&
      statSync(file).isFile()
    ) {
      return new Response(Bun.file(file), {
        headers: {
          "cache-control": /-[a-z0-9]{8,}\./i.test(file)
            ? "public, max-age=31536000, immutable"
            : "no-cache",
        },
      });
    }
    if (!existsSync(indexPath)) return status(503, { code: "web_not_built" });
    // Griffel (Fluent UI) inserts <style> elements at runtime: they carry this per-response nonce.
    const nonce = randomToken(16);
    const html = (await Bun.file(indexPath).text()).replaceAll("__CSP_NONCE__", nonce);
    return new Response(html, {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "content-security-policy": htmlCsp(nonce),
      },
    });
  });
}
