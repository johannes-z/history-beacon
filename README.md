# History Beacon

> [!NOTE]
> This project was developed with AI coding assistants under human direction. Every change was
> reviewed and tested by the maintainer before release. It still comes without warranty.

Self-hosted browser history and activity analytics. A Chromium extension records which pages you
visit and how long they are really in front of you; a small server keeps everything in one SQLite
file and serves a web app to search, browse and analyse it across all your browsers and devices.

![History](docs/screenshots/history.png)

| Dashboard (dark)                                  | Domain detail                          | Phone                                        |
| ------------------------------------------------- | -------------------------------------- | -------------------------------------------- |
| ![Dashboard](docs/screenshots/dashboard-dark.png) | ![Domain](docs/screenshots/domain.png) | ![Phone](docs/screenshots/history-phone.png) |

## Features

- **Extension for Chrome, Brave and Edge** (Manifest V3): records visits, titles and foreground,
  active and idle time; sends each event right away over a live WebSocket connection, and works
  offline with a local queue that is sent in batches once the server is reachable again. In the web
  app, the history list, visit details and open tabs update in place as new activity arrives, and
  charts and totals refresh when shown, at most once a minute; a banner shows while live updates
  are suspended (a reverse proxy must pass WebSocket upgrades). Replaces the browser's history page (Ctrl+H, `brave://history`) with a searchable,
  day-by-day view of this browser's own history, consecutive pages of one site grouped as in the
  web app, with one-click filters for a time range and the most visited sites, plus the tabs from other devices synced to the browser account; it links to the web app.
- **Privacy first**: incognito is never recorded; tracking parameters, tokens and login, password
  and payment pages are stripped or dropped in the browser before anything is sent; exclusion rules
  can be set per browser and on the server. Admins choose how long the server keeps history
  (forever by default, down to 30 days); each user can choose a shorter period for their own.
  Admins also see the database size and the rows of every table in Settings → System.
- **History**: full-text search with a filter syntax (`site:github.com`, `-host:docs.github.com`,
  `duration:>5m`, `device:laptop`, `after:2026-01-01`, `weekday:mon hour:14` …), grouping, column
  choice, bulk delete and CSV/JSON export.
- **Dashboard, timeline, domains and sessions**: time per day, top sites and pages, a weekday × hour
  heatmap whose cells open the matching history, device and category breakdowns, a per-day timeline
  of activity, and browsing sessions.
- **Open tabs**: the tabs open on every device, phones included via Chrome Sync, on their own page
  or beside the history list. A computer that runs the extension isn't listed a second time through
  Chrome Sync when it's named like its sync name (e.g. "LAPTOP" or "LAPTOP (Brave)" for "laptop").
- **Several browsers and devices**: join each browser with a sync code; browsers on one computer
  are grouped as one device. Phones and other devices synced to the browser account are reported
  too (stored once, however many browsers report them), and their open tabs are shown.
- **Import** of the browser's existing history (about 90 days).
- **English and German**, light/dark/system theme, regional date and number formats.
- **Sign-in** through any OpenID Connect provider; other browsers or a phone can join with the
  sync code (QR code in Settings → Devices).

## Requirements

- [Bun](https://bun.com) 1.4 or newer
- A Chromium-based browser (Chrome, Brave, Edge) 120 or newer

## Quick start (local)

```sh
bun install
bun run dev
```

`bun run dev` creates `apps/server/.env.local` on first run (a random secret and a local
development sign-in without an identity provider) and starts the web app and the server on one
port. Saved component changes appear in the open page right away and keep its state (React Fast
Refresh); other web changes do so where they can and otherwise reload the page. Server and `packages/shared` changes restart the
server. Open <http://localhost:8787> — you are signed in as user `dev`.

To see the web app with data before installing the extension, fill the local database with a
generated history while `bun run dev` is running:

```sh
bun run --filter @hb/tools generate -- --days 45
```

## Install the extension (developer mode)

1. Build it:

   ```sh
   bun run build:extension
   ```

2. Open `brave://extensions` (or `chrome://extensions`, `edge://extensions`), turn on
   **Developer mode** and choose **Load unpacked**. Select the folder
   `apps/extension/dist`.
3. The options page opens. Enter the server address (`http://localhost:8787` for the local
   setup) and the sync code from the web app's **Settings → Devices → Show sync code**, then
   **Connect** and allow access to the server address when the browser asks.
4. Browse. The toolbar popup shows today's visits and active time, pauses tracking, excludes the
   current site and sends queued events immediately.

After changing extension code, run `bun run build:extension` again and press the reload button on
the extension's card.

## Configuration

The server reads environment variables (in development from `apps/server/.env.local`).

| Variable                                                         | Default                                 | Purpose                                                                         |
| ---------------------------------------------------------------- | --------------------------------------- | ------------------------------------------------------------------------------- |
| `PUBLIC_URL`                                                     | — (required)                            | Address the app is reached at; must be `https://`                               |
| `APP_SECRET` / `APP_SECRET_FILE`                                 | — (required)                            | At least 32 bytes; encrypts sync codes and sign-in state                        |
| `HOST`, `PORT`                                                   | `127.0.0.1`, `8787`                     | Listen address                                                                  |
| `DATABASE_PATH`                                                  | `./data/history.db`                     | SQLite database file                                                            |
| `WEB_DIST`                                                       | `./dist/web`                            | Built web app                                                                   |
| `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` / `_FILE`  | —                                       | OpenID Connect provider (required unless `DEV_AUTH_USER`)                       |
| `OIDC_REDIRECT_URI`                                              | `PUBLIC_URL` + `/api/v1/auth/callback`  | Redirect URI registered at the provider                                         |
| `OIDC_SCOPES`, `OIDC_GROUPS_CLAIM`                               | `openid profile email groups`, `groups` | Claims requested and the claim holding groups                                   |
| `OIDC_ALLOWED_USERS`, `OIDC_ALLOWED_GROUPS`, `OIDC_ADMIN_GROUPS` | empty                                   | Comma-separated access lists; empty allows every user of the provider           |
| `TRUSTED_PROXIES`                                                | empty                                   | Proxy addresses or CIDRs whose `X-Forwarded-For` is trusted                     |
| `SESSION_IDLE_HOURS`, `SESSION_ABSOLUTE_DAYS`                    | `336`, `90`                             | Web session lifetime                                                            |
| `INGEST_RATE_PER_MINUTE`, `JOIN_RATE_PER_MINUTE`                 | `120`, `10`                             | Rate limits per browser key and per address                                     |
| `LOG_LEVEL`                                                      | `info`                                  | `debug`, `info`, `warn` or `error`                                              |
| `NODE_ENV`, `DEV_AUTH_USER`, `ALLOW_INSECURE_LOCALHOST`          | —                                       | Local development only: sign-in without a provider and plain `http://localhost` |

## Commands

| Command                                                                                  | What it does                                                                                                                                                                                                                           |
| ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bun run dev`                                                                            | Local server and web app on one port, with hot reload                                                                                                                                                                                  |
| `bun run build`                                                                          | Builds the web app to `dist/web` and the server to `dist/server`                                                                                                                                                                       |
| `bun run build:extension`                                                                | Builds the extension to `apps/extension/dist`                                                                                                                                                                                          |
| `bun test`                                                                               | Unit and API tests                                                                                                                                                                                                                     |
| `bun run test:e2e`                                                                       | Browser tests (Playwright, Chromium): the extension delivers visits to a test server and shows the browser history; every web app page renders without errors in light, dark and phone layouts (screenshots in `dist/e2e-screenshots`) |
| `bun run typecheck`, `bun lint`, `bun fmt`                                               | Type checking, linting and formatting                                                                                                                                                                                                  |
| `bun run --filter @hb/server cli -- migrate\|backup\|retention\|recalculate\|create-key` | Server maintenance                                                                                                                                                                                                                     |

The browser tests need Playwright's Chromium once: `bunx playwright install chromium`.

## Known limitations

- Chromium does not tell an extension whether the browser was closed or crashed, so the end of the
  last activity before a restart is only known to within about a minute.
- Visits imported from the browser's history and visits from other synced devices have no time on
  page.
- Mobile browsers can't run the extension; phones appear only through the browser account's sync.
