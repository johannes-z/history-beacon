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

- An OpenID Connect provider for sign-in
- A reverse proxy that serves the app over HTTPS and passes WebSocket upgrades
- A Chromium-based browser (Chrome, Brave, Edge) 120 or newer for the extension
- Git, and for the server either:
  - [Docker](https://docs.docker.com/get-docker/) 23 or newer, or
  - [Bun](https://bun.com) 1.4 or newer on Linux, macOS or Windows

## Install

Pick one way to run the server, then install the extension. In every script, set the variables at
the top first. Register `PUBLIC_URL` + `/api/v1/auth/callback` as the redirect URI at your
provider, and point your reverse proxy at the address the server listens on.

### Option 1: Docker

Builds the image and the extension from source, writes the configuration to `.env` and starts the
container with its database in the volume `history-beacon-data`:

```bash
INSTALL_DIR="$HOME/history-beacon"
PUBLIC_URL="https://history.example.com"
OIDC_ISSUER="https://auth.example.com"
OIDC_CLIENT_ID="history-beacon"
OIDC_CLIENT_SECRET="client-secret-from-your-provider"
PUBLISH="127.0.0.1:8787"

# A subshell, so a failed step stops the script without closing your terminal.
(
set -euo pipefail
git clone https://github.com/johannes-z/history-beacon.git "$INSTALL_DIR"
cd "$INSTALL_DIR"
docker build --tag history-beacon .
docker build --target extension --output type=local,dest=extension .
APP_SECRET="$(docker run --rm history-beacon bun -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))")"
umask 077
cat > .env <<EOF
PUBLIC_URL=$PUBLIC_URL
APP_SECRET=$APP_SECRET
OIDC_ISSUER=$OIDC_ISSUER
OIDC_CLIENT_ID=$OIDC_CLIENT_ID
OIDC_CLIENT_SECRET=$OIDC_CLIENT_SECRET
EOF
docker run --detach --name history-beacon --restart unless-stopped --env-file .env \
  --publish "$PUBLISH:8787" --volume history-beacon-data:/data history-beacon
)
```

The extension is in `extension/` of the install directory.

### Option 2: Bun

1. Build the server, web app and extension and write the configuration to `.env`.

   Linux or macOS:

   ```bash
   INSTALL_DIR="$HOME/history-beacon"
   PUBLIC_URL="https://history.example.com"
   OIDC_ISSUER="https://auth.example.com"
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
   APP_SECRET="$(bun -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))")"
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

   Windows (PowerShell):

   ```powershell
   $InstallDir = "$HOME\history-beacon"
   $PublicUrl = "https://history.example.com"
   $OidcIssuer = "https://auth.example.com"
   $OidcClientId = "history-beacon"
   $OidcClientSecret = "client-secret-from-your-provider"

   # A script block, so a failed step stops the script without closing your terminal.
   & {
     $ErrorActionPreference = "Stop"
     function Invoke-Checked([scriptblock]$Command) {
       & $Command
       if ($LASTEXITCODE -ne 0) { throw "Failed with exit code ${LASTEXITCODE}: $Command" }
     }
     Invoke-Checked { git clone https://github.com/johannes-z/history-beacon.git $InstallDir }
     Set-Location $InstallDir
     Invoke-Checked { bun install --frozen-lockfile }
     Invoke-Checked { bun run build }
     Invoke-Checked { bun run build:extension }
     $AppSecret = Invoke-Checked { bun -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))" }
     # Without a byte order mark, which would break the first variable name.
     [IO.File]::WriteAllLines("$InstallDir\.env", [string[]]@(
       "PUBLIC_URL=$PublicUrl",
       "APP_SECRET=$AppSecret",
       "OIDC_ISSUER=$OidcIssuer",
       "OIDC_CLIENT_ID=$OidcClientId",
       "OIDC_CLIENT_SECRET=$OidcClientSecret"
     ))
   }
   ```

2. Run the server from the install directory. It listens on `127.0.0.1:8787` (set `HOST` and
   `PORT` in `.env` to change that) and applies database migrations on start. Either:
   - **As a systemd service** (Linux), started at boot and restarted on failure:

     ```bash
     INSTALL_DIR="$HOME/history-beacon"
     SERVICE_USER="$(id -un)"

     (
     set -euo pipefail
     BUN_PATH="$(command -v bun)"
     sudo tee /etc/systemd/system/history-beacon.service > /dev/null <<EOF
     [Unit]
     Description=History Beacon
     After=network-online.target
     Wants=network-online.target

     [Service]
     User=$SERVICE_USER
     WorkingDirectory=$INSTALL_DIR
     ExecStart=$BUN_PATH --env-file=.env dist/server/index.js
     Restart=on-failure

     [Install]
     WantedBy=multi-user.target
     EOF
     sudo systemctl daemon-reload
     sudo systemctl enable --now history-beacon
     )
     ```

   - **In the foreground**, or under any process manager you already use. Linux or macOS:

     ```bash
     INSTALL_DIR="$HOME/history-beacon"

     cd "$INSTALL_DIR"
     bun --env-file=.env dist/server/index.js
     ```

     Windows (PowerShell):

     ```powershell
     $InstallDir = "$HOME\history-beacon"

     Set-Location $InstallDir
     bun --env-file=.env dist/server/index.js
     ```

The extension is in `apps/extension/dist` of the install directory.

### Extension

1. On each computer with a browser, unzip `history-beacon-extension-<version>.zip` from the
   [latest release](https://github.com/johannes-z/history-beacon/releases/latest) into a folder you
   keep, or copy the extension folder built with the server there.
2. Open `chrome://extensions` (or `brave://extensions`, `edge://extensions`), turn on
   **Developer mode**, choose **Load unpacked** and select that folder.
3. On the options page that opens, enter `PUBLIC_URL` and the sync code from the web app's
   **Settings → Devices → Show sync code**, choose **Connect** and allow access to the server
   address when the browser asks.

## Upgrade

Each script backs up the database before it updates; the server applies new migrations when it
starts again. Afterwards, unzip the new release (or copy the new extension folder) over each
browser's extension folder and press the reload button on the extension's card.

**Docker:**

```bash
INSTALL_DIR="$HOME/history-beacon"
PUBLISH="127.0.0.1:8787"

(
set -euo pipefail
cd "$INSTALL_DIR"
docker exec history-beacon bun dist/server/cli.js backup "/data/backup-$(date +%Y%m%d-%H%M%S).db"
git pull --ff-only
docker build --tag history-beacon .
docker build --target extension --output type=local,dest=extension .
docker rm --force history-beacon
docker run --detach --name history-beacon --restart unless-stopped --env-file .env \
  --publish "$PUBLISH:8787" --volume history-beacon-data:/data history-beacon
)
```

**Bun**, then restart the server (`sudo systemctl restart history-beacon` for the systemd service).
Linux or macOS:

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

Windows (PowerShell):

```powershell
$InstallDir = "$HOME\history-beacon"

& {
  $ErrorActionPreference = "Stop"
  function Invoke-Checked([scriptblock]$Command) {
    & $Command
    if ($LASTEXITCODE -ne 0) { throw "Failed with exit code ${LASTEXITCODE}: $Command" }
  }
  Set-Location $InstallDir
  $Backup = "data\backup-$(Get-Date -Format yyyyMMdd-HHmmss).db"
  Invoke-Checked { bun --env-file=.env dist/server/cli.js backup $Backup }
  Invoke-Checked { git pull --ff-only }
  Invoke-Checked { bun install --frozen-lockfile }
  Invoke-Checked { bun run build }
  Invoke-Checked { bun run build:extension }
}
```

## Uninstall

Remove the extension from each browser on its extensions page. Then remove the server; each script
also deletes the database.

**Docker:**

```bash
INSTALL_DIR="$HOME/history-beacon"

docker rm --force history-beacon
docker volume rm history-beacon-data
docker image rm history-beacon
rm -rf "$INSTALL_DIR"
```

**Bun with systemd:**

```bash
INSTALL_DIR="$HOME/history-beacon"

sudo systemctl disable --now history-beacon
sudo rm /etc/systemd/system/history-beacon.service
sudo systemctl daemon-reload
rm -rf "$INSTALL_DIR"
```

**Bun in the foreground**: stop the server, then delete the install directory. Linux or macOS:

```bash
INSTALL_DIR="$HOME/history-beacon"

rm -rf "$INSTALL_DIR"
```

Windows (PowerShell):

```powershell
$InstallDir = "$HOME\history-beacon"

Remove-Item -Recurse -Force $InstallDir
```

## Configuration

The server reads environment variables; the install writes them to `.env`. Relative paths are
resolved against the directory the server is started from. The Docker image sets `HOST=0.0.0.0`,
`DATABASE_PATH=/data/history.db` and `WEB_DIST=/app/dist/web`.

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
