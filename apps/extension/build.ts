import { cpSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { icon } from "./icons.ts";

const root = import.meta.dir;
const production = !process.argv.includes("--dev");
// The e2e build pre-grants loopback access: automation can't click the host-permission prompt.
const e2e = process.argv.includes("--e2e");
const out = join(root, e2e ? "dist-e2e" : "dist");
// Pinned, so a build started from a test runner (NODE_ENV=test) doesn't bundle React's and Griffel's test paths.
const define = {
  "process.env.NODE_ENV": JSON.stringify(production ? "production" : "development"),
};

function check(result: Awaited<ReturnType<typeof Bun.build>>, what: string) {
  if (result.success) return;
  for (const log of result.logs) process.stderr.write(`${String(log)}\n`);
  throw new Error(`${what} build failed`);
}

rmSync(out, { recursive: true, force: true });

check(
  await Bun.build({
    entrypoints: [join(root, "src/background/index.ts")],
    outdir: out,
    naming: "background.js",
    target: "browser",
    format: "esm",
    define,
    minify: production,
    sourcemap: "linked",
  }),
  "service worker",
);

check(
  await Bun.build({
    entrypoints: ["popup", "options", "history"].map((page) =>
      join(root, `src/pages/${page}.html`),
    ),
    outdir: out,
    target: "browser",
    format: "esm",
    define,
    minify: production,
    sourcemap: "linked",
    naming: {
      entry: "[name].[ext]",
      chunk: "chunks/[name]-[hash].[ext]",
      asset: "assets/[name]-[hash].[ext]",
    },
  }),
  "pages",
);

const manifest: Record<string, unknown> = await Bun.file(join(root, "manifest.json")).json();
if (e2e) manifest.host_permissions = ["http://localhost/*", "http://127.0.0.1/*"];
await Bun.write(join(out, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
cpSync(join(root, "_locales"), join(out, "_locales"), { recursive: true });
mkdirSync(join(out, "icons"));
for (const size of [16, 32, 48, 128])
  await Bun.write(join(out, "icons", `${size}.png`), icon(size));

process.stdout.write(`extension built: ${out}\n`);
