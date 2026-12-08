import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Development only (`bun run dev`, started by tools/dev.ts); production builds use Bun's bundler.
const api = process.env.DEV_API_ORIGIN;
if (!api) throw new Error("DEV_API_ORIGIN is not set: start the dev server with `bun run dev`");

export default defineConfig({
  plugins: [react()],
  server: {
    strictPort: true,
    // Host, Origin and cookies pass through unchanged, so the API's same-origin checks see PUBLIC_URL.
    proxy: { "^/api(/|$)": { target: api, ws: true } },
  },
});
