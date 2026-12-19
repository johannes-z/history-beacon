# Development

## Local setup

```sh
bun install
bun run dev
```

`bun run dev` creates `apps/server/.env.local` on first run (a random secret and a local sign-in
without an identity provider) and starts the web app and the server on one port.

- Open <http://localhost:8787>; you are signed in as user `dev`.
- Saved component changes appear in the open page right away and keep its state (React Fast
  Refresh); other web changes do so where they can and otherwise reload the page.
- Server and `packages/shared` changes restart the server.

To see the web app with data before installing the extension, fill the local database with a
generated history while `bun run dev` is running:

```sh
bun run --filter @hb/tools generate -- --days 45
```

## Extension

Build it, then load `apps/extension/dist` as an unpacked extension (see the README) with the server
address `http://localhost:8787`:

```sh
bun run build:extension
```

After changing extension code, build again and press the reload button on the extension's card.

## Releasing the extension

Pushing a `v*` tag runs [the release workflow](../.github/workflows/release-extension.yml): it
runs `bun run check`, builds the extension and attaches `history-beacon-extension-<tag>.zip` to a
GitHub release. The tag must match `version` in `apps/extension/manifest.json`, so bump that first:

```bash
VERSION="0.2.0"

(
set -euo pipefail
bun -e "const f='apps/extension/manifest.json'; await Bun.write(f, (await Bun.file(f).text()).replace(/\"version\": \"[^\"]*\"/, '\"version\": \"$VERSION\"'))"
git commit --message "chore(extension): release v$VERSION" apps/extension/manifest.json
git tag "v$VERSION"
git push origin HEAD "v$VERSION"
)
```

## Commands

| Command                   | What it does                                                     |
| ------------------------- | ---------------------------------------------------------------- |
| `bun run dev`             | Local server and web app on one port, with hot reload            |
| `bun run build`           | Builds the web app to `dist/web` and the server to `dist/server` |
| `bun run build:extension` | Builds the extension to `apps/extension/dist`                    |
| `bun test`                | Unit and API tests                                               |
| `bun run test:e2e`        | Browser tests (Playwright, Chromium)                             |
| `bun run typecheck`       | Type checking                                                    |
| `bun lint`                | Linting                                                          |
| `bun fmt`                 | Formatting                                                       |
| `bun run check`           | Formatting check, linting, type checking and tests               |

The browser tests check that the extension delivers visits to a test server and shows the browser
history, and that every web app page renders without errors in light, dark and phone layouts
(screenshots in `dist/e2e-screenshots`). They need Playwright's Chromium once:

```sh
bunx playwright install chromium
```

## Server maintenance (development database)

```sh
bun run --filter @hb/server cli -- migrate
bun run --filter @hb/server cli -- backup ../../data/dev-backup.db
bun run --filter @hb/server cli -- retention
bun run --filter @hb/server cli -- recalculate
bun run --filter @hb/server cli -- create-key test-user
```

- `migrate`: applies pending migrations.
- `backup`: writes a consistent online backup.
- `retention`: applies retention periods now.
- `recalculate`: rebuilds foreground and active time from the recorded intervals.
- `create-key`: creates a user with a device and prints an ingest key, for testing.
