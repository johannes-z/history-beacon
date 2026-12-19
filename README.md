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
  active and idle time. Events go to the server right away; offline, they wait in a local queue.
- **Browser history page**: replaces Ctrl+H (`chrome://history`, `brave://history`) with a
  searchable, day-by-day view of this browser's history, one-click filters for time ranges and top
  sites, and the tabs of your other synced devices.
- **Live web app**: the history list, visit details and open tabs update as new activity arrives.
- **History search**: filter syntax (`site:github.com`, `-host:docs.github.com`, `duration:>5m`,
  `device:laptop`, `after:2026-01-01`, `weekday:mon hour:14` …), grouping, column choice, bulk
  delete and CSV/JSON export.
- **Dashboard, timeline, domains and sessions**: time per day, top sites and pages, a weekday × hour
  heatmap, device and category breakdowns, a per-day timeline and browsing sessions.
- **All your devices**: join each browser with a sync code (QR code in Settings → Devices).
  Browsers on one computer count as one device; phones appear through the browser account's sync,
  open tabs included.
- **Privacy first**: incognito is never recorded; tracking parameters, tokens and login, password
  and payment pages are stripped or dropped in the browser; exclusion rules per browser and on the
  server; configurable retention (forever by default, down to 30 days, shorter per user).
- **Import** of the browser's existing history (about 90 days).
- **Sign-in** through any OpenID Connect provider.
- **English and German**, light/dark/system theme, regional date and number formats.

## Requirements

- [Bun](https://bun.com) 1.4 or newer and Git
- A Chromium-based browser (Chrome, Brave, Edge) 120 or newer
- An OpenID Connect provider and a reverse proxy that serves the app over HTTPS and passes
  WebSocket upgrades

## Install

1. Set the variables at the top and run the script on the server. It clones the repository, builds
   the server, web app and extension, and writes the configuration to `.env`:

   ```bash
   INSTALL_DIR="$HOME/history-beacon"
   PUBLIC_URL="https://history.example.com"
   OIDC_ISSUER="https://auth.example.com/application/o/history-beacon/"
   OIDC_CLIENT_ID="history-beacon"
   OIDC_CLIENT_SECRET="client-secret-from-your-provider"

   # A subshell, so a failed step stops the script without closing your terminal.
   (
   set -euo pipefail
   git clone https://github.com/johannes-z/history-beacon.git "$INSTALL_DIR"
   cd "$INSTALL_DIR"
   bun install --frozen-lockfile
   bun run build
   bun run build:extension
   APP_SECRET="$(bun -e 'console.log(require("node:crypto").randomBytes(32).toString("base64url"))')"
   umask 077
   cat > .env <<EOF
   PUBLIC_URL=$PUBLIC_URL
   APP_SECRET=$APP_SECRET
   OIDC_ISSUER=$OIDC_ISSUER
   OIDC_CLIENT_ID=$OIDC_CLIENT_ID
   OIDC_CLIENT_SECRET=$OIDC_CLIENT_SECRET
   EOF
   )
   ```

2. Register `PUBLIC_URL` + `/api/v1/auth/callback` as the redirect URI at your provider.
3. Start the server from the install directory. It listens on `127.0.0.1:8787` and applies database
   migrations on start; point the reverse proxy there and keep it running with your process
   manager:

   ```bash
   INSTALL_DIR="$HOME/history-beacon"

   cd "$INSTALL_DIR"
   bun --env-file=.env dist/server/index.js
   ```

4. Install the extension in each browser:
   1. Copy `apps/extension/dist` from the install directory to the computer running the browser.
   2. Open `chrome://extensions` (or `brave://extensions`, `edge://extensions`), turn on
      **Developer mode**, choose **Load unpacked** and select that folder.
   3. On the options page that opens, enter `PUBLIC_URL` and the sync code from the web app's
      **Settings → Devices → Show sync code**, choose **Connect** and allow access to the server
      address when the browser asks.

## Upgrade

Stop the server, then run this script; it backs up the database first. Start the server again as in
step 3 of the install; it applies new migrations on start. Reload each browser's extension from the
new `apps/extension/dist`.

```bash
INSTALL_DIR="$HOME/history-beacon"

(
set -euo pipefail
cd "$INSTALL_DIR"
bun --env-file=.env dist/server/cli.js backup "data/backup-$(date +%Y%m%d-%H%M%S).db"
git pull --ff-only
bun install --frozen-lockfile
bun run build
bun run build:extension
)
```

## Uninstall

Remove the extension from each browser on its extensions page. Stop the server, then delete the
install directory, which also deletes the database in `data/`:

```bash
INSTALL_DIR="$HOME/history-beacon"

rm -rf "$INSTALL_DIR"
```

## Configuration

The server reads environment variables; the install writes them to `.env`. Relative paths are
resolved against the directory the server is started from.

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

## Known limitations

- Chromium does not tell an extension whether the browser was closed or crashed, so the end of the
  last activity before a restart is only known to within about a minute.
- Visits imported from the browser's history and visits from other synced devices have no time on
  page.
- Mobile browsers can't run the extension; phones appear only through the browser account's sync.

## Development

See [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) for the local setup, tests and commands.
