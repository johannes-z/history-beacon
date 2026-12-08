# Plan: Self-hosted Browser Activity & History Analytics

## Context

The repository is empty except `PROMPT.md` (no commits, no repo instructions; global `~/.claude/CLAUDE.md` applies). `PROMPT.md` specifies a Bun/Elysia/SQLite/React 19/Fluent v9/TanStack platform plus an MV3 Chrome extension that replaces Chrome's history page. The user added two emphases:

1. **Main technical risks** are accurate activity-duration tracking under MV3 and recovery from unexpected browser termination → these get a dedicated **validation gate before any analytics work**.
2. **Privacy boundary**: metadata only — no page contents, network traffic or user input. Query parameters and fragments are **excluded by default but configurable**.

User decisions: queue-full → **pause collection** (never drop); **native OIDC only** (no forward-auth); **Playwright** e2e harness; **`bun fmt` + `bun lint`** (built into Bun ≥1.4.5, configured in `bunfig.toml`, no Biome/ESLint).

UI review decisions (drafts: https://claude.ai/artifact/4tzz9KABchXBFxSVYVbk8q): **detected device names with override**; **device filter and `device:`/`site:` search** in History; **open tabs of every device** on the History page; **QR code** to open the server on a phone; **Fluent v9 components as shipped** (no look-alikes); **light/dark/system** with `webLightTheme`/`webDarkTheme`; **English and German**; **one account-wide date/time format setting**; **one extension build for Chrome, Microsoft Edge and Brave** (desktop Chromium browsers).

Mobile decision: phones can't run the extension, so a connected desktop browser **reports the browser account's other synced devices**: their history visits (`isLocal === false`, no durations) and their open tabs (`sessions.getDevices()`). The setting is opt-in per installation.

Joining decision (Brave Sync model): an OIDC login starts the user's device network; the server issues a **long-lived sync code** that works like a password: extensions use it to get their own ingest key, and phones and other browsers use it to get a web session without an OIDC login. This deviates from PROMPT §5.2 by the user's explicit decision. See [Sync code](#sync-code-joining-devices).

## Verified facts and platform restrictions

| Item | Finding (verified 2026-12-07) |
|---|---|
| Bun | 1.4.5 installed. `bun:sqlite` = SQLite 3.54.1 with `ENABLE_FTS5`, trigram tokenizer, `ENABLE_PERCENTILE` (`median()`, `percentile()` work), `VACUUM INTO` works. **Verify the same compile options in the Linux `oven/bun` image in Phase 1.** |
| Versions | elysia 1.4.32 (peer `@sinclair/typebox` 0.34), @elysiajs/openapi 1.4.17, @elysiajs/eden 1.4.9, react 19.3.1, @fluentui/react-components 9.75.3, @fluentui/react-charts 9.3.30, @tanstack/react-router 1.171, react-query 5.108, **react-table 9.3 (new major — verify API)**, react-virtual 3.14, openid-client 6.9.1, tldts 7.6.6, playwright 1.65, fake-indexeddb 6.2.9, typescript 7.0.2 |
| History override | One override per extension; manifest-only. **No runtime toggle exists** → the "history override preference" switches the override page between *redirect to server* and *local view*; restoring native `chrome://history` requires disabling the extension. Documented, not simulated. |
| Service worker | Terminated after 30 s idle; events/API calls reset timer; 5 min per request; fetch response ≤ 30 s. All in-memory state is disposable. |
| Alarms | Min period 30 s (Chrome 120+). Missed alarms fire once on wake → usable for sleep/gap detection. Recreate on `onInstalled`/`onStartup`. |
| Idle | `active`/`idle`/`locked`; default 60 s. Call `setDetectionInterval` on every SW start (persistence undocumented). |
| webNavigation | `onCommitted` has `transitionType`, `transitionQualifiers` (`forward_back`, redirects, `from_address_bar`), `frameId`, `documentLifecycle` (106+); `onHistoryStateUpdated`, `onReferenceFragmentUpdated`, `onTabReplaced`, `onCreatedNavigationTarget(sourceTabId)` exist. |
| History API | `VisitItem` has `visitId`, `visitTime`, `referringVisitId`, `transition`, `isLocal` (115+). `search` defaults to 100 results. Chrome retains ~90 days locally → import yields at most that. |
| storage.session | Cleared on browser restart and extension reload/update; 10 MB. Not used for anything recovery-critical. |
| Host permissions | `optional_host_permissions: ["https://*/*","http://*/*"]` + `permissions.request({origins:[serverOrigin]})` from a user gesture in the options page. With the grant, SW `fetch` bypasses CORS → **server sends no CORS headers at all**. |
| Playwright | Branded Chrome 137+ removed `--load-extension`; use Playwright's Chromium. Focus events may need headed mode (xvfb on Linux). |
| Device identity | No extension API exposes the computer's hostname or the Chrome profile name. Available: `runtime.getPlatformInfo()` (`os`, `arch`) and `navigator.userAgentData` (`brands`, `getHighEntropyValues(['platformVersion'])`, **verify availability in the SW in Phase 2**) → detected names such as "Chrome on Windows 11". |
| Mobile | Chrome on Android/iOS runs no extensions → a phone is never a *tracked* device; its data arrives only through Chrome Sync (next two rows). |
| Synced history | With history sync on, `history.search()`/`getVisits()` also return visits synced from the account's other devices; `VisitItem.isLocal` (115+) is `false` for them. A `VisitItem` does **not** say which device a visit came from. **Verify in Phase 2:** sync delay for mobile visits, whether `visitTime` of a synced visit matches the originating `onCommitted` time closely enough (±2 s) to dedupe, whether `history.onVisited` fires for synced visits, and Edge/Brave behavior. |
| Synced tabs | `sessions.getDevices()` (permission `sessions`) returns the other synced devices with `deviceName` and their windows/tabs (with `lastModified`), most recent first. It has no device type (phone vs computer) and no change event for synced devices → polled. The current device is never listed. **Verify in Phase 2:** whether `sessions` can be an optional permission without an extra install warning, and whether Edge/Brave expose synced devices. |
| Edge | Microsoft documents Chrome extension APIs and manifest keys as code-compatible; its API table lists `history` with page override support. `userAgentData.brands` contains `"Microsoft Edge"` (match by name, not position); Microsoft documents mapping `platformVersion` to Windows 11. Edge Add-ons listing is a separate Partner Center submission (no `update_url`, no "Chrome" in name/description); Edge users can also install from the Chrome Web Store via "Allow extensions from other stores". Sleeping tabs pause; discarded tabs reload. |
| Brave | Installs from the Chrome Web Store. Brave recommends `navigator.brave.isBrave()` for detection and puts "Brave" in `Sec-CH-UA`. **Not found, verify by hand in Phase 2:** `chrome_url_overrides.history` support, whether `platformVersion` is reduced, and whether `navigator.brave` exists in an extension service worker. |
| Both | **Not documented, verify in Phase 2:** whether `minimum_chrome_version` is compared with the Chromium version, history retention, and `isLocal` with Edge/Brave sync. Forum reports (2023–24, not official) say tab discarding changes the tab id and fires `tabs.onReplaced` → handled explicitly. Playwright states that branded Chrome and Edge removed the side-loading flags → automated e2e uses Playwright's Chromium only; Edge and Brave get a scripted manual smoke test. |
| Fluent v9 | `@fluentui/react-components` 9.75.3 exports `NavDrawer`, `NavItem`, `Hamburger`, `TagPicker`, `InlineDrawer`, `SearchBox`, `MessageBar`, `webLightTheme`, `webDarkTheme` (checked in the installed package; NavItem styles and theme token values read from source). `@fluentui/react-icons` 2.0.347, MIT. |
| QR | `uqr` 0.1.3: MIT, no dependencies, `encode()`/`renderSVG()` (installed and run). |
| Intl | `Intl.DurationFormat` needs Chrome 129+, above `minimum_chrome_version` 120 → durations are formatted in-house from the message catalog. `Intl.DateTimeFormat`, `NumberFormat`, `PluralRules` are used directly. |

`minimum_chrome_version: "120"`, `"incognito": "not_allowed"`, `optional_permissions: ["sessions"]` (synced devices' tabs, requested when the user opts in).

## Repository layout

```
package.json (workspaces), bunfig.toml (fmt/lint/test), tsconfig.base.json (strict)
packages/shared/   TypeBox schemas (telemetry, API DTOs), search grammar parser,
                   URL sanitizer + exclusion matcher, i18n catalogs (en, de),
                   date/number/duration formatters, theme provider
apps/extension/    manifest.json, _locales/{en,de}, src/background/ (tracker reducer, chrome
                   adapters, queue, sync, import, device detection), src/pages/ (popup, options,
                   history override) — React+Fluent
apps/server/       src/{config,db (migrations/*.sql),auth,ingest,history,stats,
                   settings,web (static+fallback)}, src/cli.ts (migrate|backup|recalculate|create-key)
apps/web/          React app, feature folders (history, dashboard, timeline, domains,
                   sessions, settings, search), Eden Treaty client
tools/             synthetic dataset generator, benchmark runner
deploy/            Dockerfile, compose.yaml, .env.example, Caddyfile, authelia.yml, systemd unit
docs/              architecture.md (decisions, limitations), security.md, search.md,
                   testing.md (incl. Edge/Brave manual smoke checklist)
```

Build: Bun bundler for everything (no Vite). Web: `bun build apps/web/index.html` → `dist/web`; server serves it with SPA fallback for non-`/api` GETs. Extension: `Bun.build` with SW (ESM) + HTML entrypoints → `apps/extension/dist`. TanStack Router uses code-based routes (no generator). Fallback to Vite only if the Bun HTML bundler proves inadequate (would be raised, not silently switched).

Dependencies added beyond the mandated stack: `openid-client` (OIDC/PKCE/token validation), `tldts` (registrable domain via Public Suffix List), `@elysiajs/eden`, `@elysiajs/openapi`, `@fluentui/react-charts`, `@fluentui/react-datepicker-compat`, `@fluentui/react-icons`, `uqr` (QR code in the extension options); dev: `@types/chrome`, `playwright`, `fake-indexeddb`, `@testing-library/react` + `happy-dom`. IndexedDB used natively (no `idb`). Rate limiter, logger, migrations runner written in-house (each small).

## Privacy boundary (enforced in code, documented in `docs/security.md` and options page)

Collected: sanitized URL, title, host/domain, timestamps, transition type/qualifiers, tab/window ids (ephemeral; also group the open-tabs view), session/installation ids, focus/idle/lock states, detected browser brand and OS for the device name; **when the user opts in**, the same visit metadata for the browser account's other synced devices plus those devices' sync names and open tabs (sanitized by the same pipeline). **Never**: page contents, content scripts, `webRequest`, cookies, headers, form input, keystrokes, clipboard, screenshots, fingerprinting, incognito.

Sanitizer (`packages/shared/url`) runs **in the SW before anything is written to IndexedDB**, in this order:
1. Drop non-`http(s)` URLs.
2. Apply exclusions (exact host, domain suffix, URL glob pattern, localhost, RFC1918/link-local/`.local`, the app's own origin, built-in sensitive routes such as `/oauth*/callback`, `/login`, `/reset-password`, `?code=&state=`). Excluded → event not created; time on an excluded page is attributed to no visit.
3. Strip userinfo; strip fragment unless enabled; strip **all query parameters except an allowlist** (global or per-domain, e.g. `youtube.com: v`, `google.com: q`); a denylist (`token`, `code`, `password`, `session`, `sig`, `key`...) is always removed even when allowlisted.

The same module powers the web UI's "preview rule", the import path and the synced-devices path. Rule precedence: **exclusions are the union** of global (server), device-profile (server) and local (extension) rules; an allowlist never overrides an exclusion. The extension pulls server rules via `GET /api/v1/ingest/config` (ETag) on every sync; local rules apply even when offline. Adding an exclusion in the UI offers "delete existing matching history".

## Telemetry event model

The extension emits **self-contained facts** (not raw Chrome events), each with a UUIDv7 `eventId`, so the server never replays state:

- `session_start` / `session_end {sessionId, at, reason}`: browser-profile run, created on `onStartup`/install.
- `visit_start {visitId, sessionId, tabId, windowId, url, title?, at, transition, qualifiers[], source: navigation|observed|import|synced, openerVisitId?}` (`synced`: no session/tab/window ids, see [Other synced devices](#other-synced-devices-phones))
- `visit_title {visitId, title, at}`
- `visit_end {visitId, at, reason: navigated|tab_closed|window_closed|paused|excluded|recovered}`
- `interval {profile-level, start, end, state: active|idle|locked|unfocused, visitId?}`: **non-overlapping timeline per profile**. Foreground of a visit = `active+idle` intervals with that `visitId`; active = `active`. Background = visit duration − foreground (only when both known).
- `gap {start, end, cause: sleep|crash|sw_lost|queue_full}`: explicitly missing data.

Responsibilities: these events are stored directly as normalized rows (visits, intervals, titles, sessions); there is **no raw-event table**. Idempotency comes from unique keys on client ids, not a ledger. Imported and synced visits are `visit_start` with `source=import|synced`, no duration, no intervals (missing ≠ zero: duration columns NULL).

## Tracking state machine (core risk)

- **Pure reducer** `reduce(state, input, now) → {state, events[]}` in `background/tracker.ts`. Inputs are normalized from Chrome listeners registered synchronously at top level: `NavCommitted` (frameId 0, `documentLifecycle !== 'prerender'`), `HistoryStateUpdated`, `FragmentUpdated`, `TabActivated`, `TabRemoved`, `TabReplaced`, `CreatedNavTarget`, `TitleChanged` (`tabs.onUpdated` title only), `WindowFocusChanged` (normal/popup; `WINDOW_ID_NONE` = unfocused), `WindowRemoved`, `IdleChanged`, `Heartbeat`, `Startup`, `TrackingToggled`, `RulesChanged`.
- **Event ownership/dedup**: `webNavigation` alone owns visit creation. `tabs.onUpdated` only supplies titles. `history.onVisited` is not used for live tracking (import only). SPA/fragment updates create a visit only if the **sanitized** URL differs from the tab's current visit, so client redirects and fragment churn collapse. Back/forward comes from the `forward_back` qualifier. Opener: previous visit in the same tab for link/form transitions, `sourceTabId` for new tabs.
- **Foreground** = active tab of the focused normal window with idle state ≠ locked. `idle` splits the foreground into an `idle` interval, **backdated by the detection threshold** (clamped to the current interval start), because "idle" means no input for N seconds. `locked` ends the foreground (`locked` interval).
- **Atomic persistence**: one IndexedDB database with stores `state` and `queue`. Each reducer step writes new state and appends emitted events **in a single IDB transaction**. A per-SW promise chain serializes handlers. State is cached in memory and reloaded on cold start.
- **Heartbeat** alarm (1 min) stores `lastAliveAt`. On any input, if `now − lastAliveAt > 2.5 min`, the open interval is closed at `lastAliveAt`, a `gap(sleep)` is emitted, and state is reconciled with the real Chrome state (`windows.getLastFocused`, `tabs.query({active:true})`) before continuing. Worst-case over-count is bounded by the heartbeat period.
- **Recovery**: on `runtime.onStartup` (or `onInstalled`), any persisted open intervals/visits from the previous session are closed at `lastAliveAt` with `reason=recovered`, plus `gap(crash)` if shutdown wasn't clean. A new `session_start` is emitted, then open tabs get `observed` visits (counted for time attribution, excluded from visit counts). Same on SW cold start: reconcile only, without closing.
- **Invariant**: at most one open interval per profile, so simultaneous background tabs can never accumulate active time. The server re-checks this (below).
- **Popup "today" stats** come from local IDB counters updated by the reducer (this profile only), because the ingest key must not read history.

## Queue & delivery

- `queue` store: `{seq, eventId, type, payload, createdAt, status: pending|failed, attempts, lastError}`.
- **Sync triggers**: sync alarm (configurable, ≥30 s), queue threshold reached, manual action, connectivity regained (on the next alarm). Uses no persistent connections or in-memory timers for correctness.
- `POST /api/v1/ingest/events {installationId, sentAt, events[≤500]}`. Per-event results: `accepted | duplicate` → delete; `rejected{code}` → `failed` (kept, visible, exportable/retryable/deletable only by the user); `deferred` (e.g. interval before its visit) → retry, and becomes `failed` after a configurable age.
- **Batch-level handling**: 401/403 → "Disconnected" state, collection keeps queueing (subject to the bounds), sending stops until the user reconnects; 413 → halve the batch; 429 → `Retry-After`; network/5xx → exponential backoff with full jitter (30 s → 1 h), with `nextAttemptAt` persisted.
- **Bounds** (configurable, defaults 100k events / 90 days): at the count limit, **collection pauses automatically** (red badge, popup banner, `gap(queue_full)` on resume). Age-expired events move to `failed`, never deleted silently.
- **Diagnostics** exposed in popup/options: pending, failed, last success, last error, backoff, queue bytes estimate.

## Devices, names and open tabs

- **Device creation**: every API key belongs to a device (PROMPT: "associate each key with a user and registered device"). Keys are only issued when an extension joins with the sync code; joining attaches the new browser profile to an existing device or creates a new one with the names the extension detected (see [Sync code](#sync-code-joining-devices)).
- **Detected names**: `<browser> on <OS>`, e.g. "Chrome on Windows 11", "Edge on macOS", "Brave on Linux"; profile "Default". Browser: `navigator.brave?.isBrave()` → Brave; else a brand named "Microsoft Edge" → Edge; "Google Chrome" → Chrome; anything else → `other` with the brand name (other Chromium browsers are untested). OS from `getPlatformInfo().os`, Windows 10/11 from `platformVersion` when available, otherwise just "Windows". A duplicate name within one user gets a numeric suffix.
- **Override**: `devices.name_source auto|user`. Renaming in the extension options (sent via `PUT ingest/profile` with `nameSource: "user"`) or in web Settings › Devices sets `user`; detected names replace the name only while the source is `auto`. "Reset to detected name" sets it back to `auto`. The server is the single source of truth; the extension displays what `ingest/hello` returns.
- **Renaming at any time, applied to all history**: devices, browser profiles, the "Other synced devices" placeholder and synced devices (whose sync name can be overridden) can be renamed whenever you like: in Settings › Devices, in the extension options, or from the device menu in History and the open-tabs panel. Names are never copied into history rows. Visits, intervals and synced tabs reference profile/device ids, so the new name immediately shows everywhere: History, filters, open tabs, Dashboard, Timeline and later exports. The `device:`/`profile:` search resolves names to ids. Previous names are kept in `device_aliases` so saved links and bookmarks with `device:"Old name"` still match; the chip then shows the current name. A rename that clashes with another device's current name is rejected.
- **Browser**: each profile records its browser (`chrome|edge|brave|other`) and version, reported in `PUT ingest/profile`. It shows in History (device column, open tabs grouped by browser profile), in Settings › Devices, and as a Dashboard breakdown.
- **Merge**: every browser and every browser profile connects with its own key and no hardware id exists, so joining asks "Add to which device?" (existing device or new). "Move profile to device…" in the web UI fixes a wrong choice later.
- **Open tabs** (History page side panel, every device, independent of the search): derived from existing events, no new event type. Open tabs = visits with `ended_at IS NULL` in the profile's latest browser session that has no `ended_at`, grouped by `window_id`, ordered by `started_at`. The tab "in front" is the visit of the profile's latest `active`/`idle` interval. Requires `tab_id` and `window_id` on visits.
- **Freshness**: every sync alarm calls `GET ingest/config` even when the queue is empty, which updates `browser_profiles.last_seen_at`. A profile seen within 2× its sync interval is shown as **Live**; otherwise **Last sync <time>**, with its tabs as of then. A browser that quit without a final sync keeps showing its last tabs as stale until its next startup closes them (`reason=recovered`). Sync interval default: 1 min.
- **Add your phone** (web app, Settings › Devices › Sync code): the sync code's QR code, rendered with `uqr` as inline SVG. Scanning it signs the phone in without a password (see [Sync code](#sync-code-joining-devices)). The extension options only point there, because the extension never keeps the code. It can't run the extension (no extensions on mobile Chrome); its history and tabs arrive through [Other synced devices](#other-synced-devices-phones). The web app's layouts must therefore work at phone width (navigation collapses, toolbars wrap, tables scroll).

## Sync code (joining devices)

Modeled on Brave Sync: an OIDC login starts the user's device network, and the server issues one long-lived **sync code** that works like a password. Anyone with the code joins the network without an OIDC login: an extension gets its own ingest key, and a phone or any other browser gets a web session. **Deliberate deviation from PROMPT §5.2** (user decision, 2026-12-07): sessions from the sync code are a second login path next to OIDC, and it skips the IdP's password, MFA and group checks. OIDC remains the only way to create the network and to manage it (below).

- **Creating**: the first OIDC login creates the network and its code. The web app shows the code in Settings › Devices › **Sync code** (hidden until "Show", with the warning "Anyone with this code can see your history and add devices") as text and as a QR code of `<PUBLIC_URL>/join#<code>`.
- **Format**: 125 random bits as 25 Crockford base32 characters in five groups (`7KQ2M-9XD4H-TRB8W-NZP3F-6CJ1E`), easy to type and case-insensitive. Stored as SHA-256 for lookup and AES-256-GCM-encrypted with `APP_SECRET` so it can be shown again. Brute force is infeasible; `join` endpoints are still rate-limited per IP.
- **Joining an extension**: options page → server URL + sync code → **Join** (the same gesture requests the host permission) → `POST ingest/join/devices {syncCode}` lists the user's devices → the user picks **Add to which device?** (existing or "New device") → `POST ingest/join {syncCode, installationId, detected names, browser, browserVersion, deviceId?}` returns the browser's own ingest key, bound to its `installationId`. The extension **doesn't store the code**: it keeps only the ingest key, so the key still can't read history or create sessions (PROMPT §5.1).
- **Joining a phone or another browser**: scanning the QR opens `/join#<code>`. The code travels in the fragment, so it never reaches server logs or `Referer`. The page posts it to `POST auth/join` (Origin check), gets a normal session cookie with `auth_method = sync_code` and a label from the user agent ("Chrome on Android"), removes the fragment with `history.replaceState`, and opens History. Typing the code on `/join` works too. No password prompt.
- **What needs OIDC** (a login no older than 15 min, re-authenticated with `max_age` when older): showing the code, resetting it, removing devices or web sessions, data purge, full export, and admin. Everything else, including browsing all history, works in a sync-code session.
- **Reset**: "Reset sync code" invalidates the old code immediately. Existing keys and sessions keep working unless "Reset and sign out everything" is chosen. Devices and sessions are listed in Settings › Devices; "Remove" revokes a key or ends a session immediately.
- **Reconnecting**: on 401/403 the extension shows "Disconnected"; joining again with the code issues a new key for the same `installationId` and profile (history continues) and revokes the old one.
- **Risks** (documented in `docs/security.md`): the code is a bearer credential for the whole account, so a leaked code or a photographed QR gives read access to all history until the code is reset; removing a user from `OIDC_ALLOWED_GROUPS` doesn't stop sync-code sessions (disabling the user in admin does: it revokes code, keys and sessions).
- **Tests and scripts**: the Phase 1 CLI (`cli create-key`) remains the only other way to issue a key.

## Other synced devices (phones)

- **Opt-in**: a switch in the extension options, "Other devices from Chrome Sync", off by default. Turning it on requests the optional `sessions` permission from that user gesture. It covers both visits and open tabs. One connected browser per browser account is enough; if several report, the deduplication below makes that harmless.
- **Synced history**: a separate `synced` alarm (default 15 min) in the SW runs `history.search({text: '', startTime: now − rescanWindow, maxResults: 0})`, keeps URLs whose `lastVisitTime` falls in the window, calls `getVisits(url)` and keeps visits with `isLocal === false` and `visitTime ≥ syncedEnabledAt` (older ones come from the import). Each visit goes through the sanitizer/exclusions and is queued as `visit_start {source: synced, clientId: synced:<SHA-256(sanitized URL)>:<visitTime>}`. The id is derived from content because Chrome's `visitId` is local to each history database, so two reporting browsers produce the same key. An IDB seen-set, pruned after the window, prevents re-queueing. `rescanWindow` defaults to 48 h because synced visits arrive late; anything synced later than that is picked up only by the import.
- **Attribution**: a `VisitItem` doesn't name its device, so synced visits belong to one placeholder device per user, **"Other synced devices"** (`devices.kind = synced`, renamable), with one browser profile per browser (`Chrome Sync`, `Edge Sync`), created by the server on first use. It appears in the device filter, `device:` search and the device column like any device. It has no API key of its own: the reporting key's user owns it.
- **Deduplication against live tracking**: `isLocal === false` also covers the user's other computers, which may run the extension themselves. The server drops a synced visit if a live visit of the same user with the same sanitized URL started within ±2 s. When a live visit arrives after a matching synced one, the synced visit is deleted and tombstoned in the same transaction (live wins; a re-sent synced event can't return). What remains comes from devices without the extension: phones, tablets and computers that don't run it. The ±2 s rule shares code with the import. A synced visit is also dropped when the synced visit right before or after it in the same minute has the same URL: phones record repeats seconds apart (reloads, restored tabs) that history shows as one entry.
- **Open tabs of synced devices**: the same alarm calls `sessions.getDevices()`, sanitizes the tabs (excluded and non-`http(s)` tabs are dropped) and sends a snapshot via `PUT ingest/synced-tabs {devices: [{syncName, lastModified, windows: [{tabs: [{url, title}]}]}]}`, skipped when its hash is unchanged. These are **snapshots, not queued events**: an outdated snapshot is worthless, so a failed send is simply repeated on the next alarm. The server keeps the latest snapshot per `(user, syncName)` and replaces it only with a newer `lastModified`, so several reporters converge.
- **Linking**: `getDevices()` also lists the user's computers, by their sync name (often the hostname). Settings › Devices lists every synced device, and each one can be **linked to a tracked device** (its synced tabs are then hidden, because the tracked device reports them live with focus and duration) or **hidden**. The server suggests a link when ≥ 80 % of a synced device's tab URLs are open on one tracked profile. Linking offers to use the sync name as the tracked device's name. A synced device whose name (its override, else the sync name) equals a tracked device's name, or begins it followed by a space ("PC (Brave)" for "PC"), ignoring case, is treated as that device and hidden from open tabs without a link; renaming either sets them apart. Tab overlap alone never hides one, because a phone often has a few tabs that are also open on a computer.
- **Display**: the open-tabs panel shows synced devices that are neither linked nor hidden, labeled "via Chrome Sync", with freshness from `lastModified` (never **Live**). Synced visits show "—" for durations, count as visits but never in time metrics, appear as points rather than bars on the timeline, and can be filtered with `source:synced`.
- **Import**: the import dialog gets "Include visits from other synced devices" (same `clientId` scheme and deduplication) to backfill the ~90 days Chrome keeps locally.

## Database schema (SQLite, integer ms UTC, WAL, `foreign_keys=ON`, prepared statements)

`schema_migrations` · `users(issuer, subject UNIQUE, email, name, is_admin, disabled_at)` · `sessions(id_hash, user_id, auth_method oidc|sync_code, oidc_auth_time NULL, label, csrf_token, expires_at, last_seen_at)` · `sync_codes(user_id UNIQUE, code_hash UNIQUE, code_ciphertext, created_at, reset_at)` · `devices(user_id, kind tracked|synced, name, name_source auto|user, detected_name, platform)` · `device_aliases(device_id, name, replaced_at)` (previous names for search) · `browser_profiles(device_id, user_id, name, name_source, browser chrome|edge|brave|other, browser_version, installation_id, last_seen_at)` · `api_keys(user_id, profile_id, installation_id, prefix, key_hash SHA-256, scope='ingest', expires_at, last_used_at, revoked_at)` · `domains(name UNIQUE)` · `hosts(hostname UNIQUE, domain_id)` · `urls(url UNIQUE, host_id)` · `titles(text UNIQUE)` · `pages(url_id, title_id UNIQUE pair)`, the FTS unit · `pages_fts` (FTS5 external content, trigram, over title/url/host, kept in sync by triggers) · `browser_sessions(client_id, profile_id, started_at, ended_at, end_reason)` · `visits(profile_id, user_id, client_id UNIQUE(profile_id,client_id), page_id, host_id, session_id NULL, tab_id NULL, window_id NULL (NULL for import/synced), started_at, ended_at NULL, end_reason, transition, qualifiers, source, opener_visit_id, foreground_ms NULL, active_ms NULL, clock_offset_ms, received_at)` · `title_snapshots(visit_id, title_id, observed_at, client_id)` · `activity_intervals(profile_id, user_id, client_id, visit_id NULL, started_at, ended_at, state)` · `gaps(...)` · `synced_devices(user_id, sync_name UNIQUE per user, display_name NULL (user override), browser, last_modified, reported_by_profile_id, reported_at, linked_device_id NULL, hidden)` · `synced_tabs(synced_device_id, window_index, position, page_id)` (replaced per snapshot) · `tombstones(profile_id, client_id | range, deleted_at)` (stops re-delivered queued events from resurrecting deleted data; pruned after max queue retention + margin) · `preferences(user_id, json)` (validated by shared schema: theme, language, region_format, date_style, hour_cycle, week_start, timezone, columns, retention_days, session_gap_min) · `exclusion_rules(user_id, profile_id NULL=global, kind, value)` · `query_param_rules` · `categories`, `category_rules(kind host|suffix|url_pattern, priority)`, `domain_categories(domain_id, category_id, source manual|rule)` · `ingest_batches` (diagnostics, pruned after 30 d).

- `visits.foreground_ms/active_ms` are the sum of the visit's intervals, maintained inside the ingest transaction so history can sort and filter by duration. They can be rebuilt with `cli recalculate`. This is the only denormalization, and it's justified by benchmark.
- **Indexes**, confirmed with `EXPLAIN QUERY PLAN` tests: `visits(user_id, started_at DESC, id)`, `visits(user_id, host_id, started_at)`, `visits(page_id, started_at)`, `visits(profile_id, started_at)`, `activity_intervals(user_id, started_at)`, `activity_intervals(visit_id)`, partial `visits(profile_id, session_id) WHERE ended_at IS NULL` (open tabs), `pages(url_id)` (synced/import deduplication by URL via `visits(page_id, started_at)`).
- **Time-zone bucketing**: JS computes bucket boundaries and DST offset segments for the user's IANA zone (weeks start on the preferred `week_start`) and passes them via `json_each`. SQLite never uses `localtime`.

## Ingestion semantics

- Key → profile → device → user is resolved server-side; client ids are never trusted for ownership. The key is bound at issuance to the `installationId` that joined; a different one gets 409.
- **One transaction per batch**, applied in dependency order (sessions → visits → titles → intervals → ends → gaps): `INSERT … ON CONFLICT DO NOTHING`, with tombstone checks.
- **Clock skew** `offset = receivedAt − sentAt`. If |offset| > tolerance (default 2 min), timestamps are shifted and marked. Durations are same-clock differences and stay unaffected. Future/ancient timestamps are rejected.
- **Defense in depth**: an interval overlapping an existing one for the same profile is trimmed; intervals longer than a configured maximum are rejected. Duplicates, overlaps and missing events therefore cannot inflate metrics.
- **Synced visits** go to the user's "Other synced devices" placeholder profile, never to the reporting profile, and are deduplicated against live visits in both directions (see [Other synced devices](#other-synced-devices-phones)).
- **Open visits**: no server-side interval is ever open, by construction. A visit without an end whose profile later started a new session is shown as "end unknown" (duration NULL), never as an estimate.

## API (`/api/v1`, TypeBox schemas from `packages/shared`, OpenAPI at `/api/docs` behind session)

- **Join** (sync code in the body, per-IP rate limits): `POST ingest/join/devices` · `POST ingest/join` (returns an ingest key) · `POST auth/join` (returns a web session).
- **Ingest** (Bearer key, scope `ingest`, per-key token bucket, 1 MB body, ≤500 events): `GET ingest/hello` (connection test: device/profile names, server time, limits) · `PUT ingest/profile` (detected labels, or a user override with `nameSource: "user"`) · `GET ingest/config` (rules + display preferences: theme, language, formatting; updates `last_seen_at`) · `POST ingest/events` · `PUT ingest/synced-tabs` (snapshot of the other synced devices' tabs).
- **Auth**: `GET auth/login?returnTo=` (relative paths only) · `GET auth/callback` · `POST auth/logout` · `GET auth/me` (returns CSRF token).
- **Session + CSRF**:
  - `visits` (filters, `q`, sort, cursor, group) · `GET visits/:id` · `DELETE visits` (ids | filter) · `GET visits/export?format=csv|json` (streamed).
  - `stats/summary|series|top-domains|top-pages|heatmap|devices (by device, browser or profile)|categories|new-vs-returning|revisits|compare`.
  - `timeline` · `sessions[/:id]` (activity sessions = interval clusters split by a gap threshold, via window functions; browser sessions exposed separately) · `domains[/:domain]`.
  - `devices` (rename, reset to detected name), `profiles` (rename, move to device), `api-keys` (list, revoke = remove the browser, expiry) · `sync-code` (GET show, POST reset with optional "sign out everything"; fresh OIDC login required) · `web-sessions` (list with auth method and label, sign out; fresh OIDC login required to sign out others) · `synced-devices` (rename, link to a tracked device, unlink, hide, show; link suggestions) · `GET tabs/open` (per device and window, with freshness; includes synced devices that are neither linked nor hidden).
  - `preferences`, `exclusions`, `query-params`, `categories`, `category-rules`.
  - `data/export` (NDJSON stream) · `data/purge` (range/domain/all) · `diagnostics/ingest` · `admin/users` (admin group: list/disable/delete user, with **no access to other users' history**).
- **Probes**: `/api/health` (liveness) · `/api/ready` (DB open + migrations current).
- Every query is scoped by `user_id` from the session in one data-access layer per feature. Cursor pagination uses `(started_at, id)`. All aggregation happens server-side.

## Authentication & security

- **OIDC** via `openid-client`: discovery, Authorization Code + PKCE (S256), state + nonce in a short-lived encrypted transaction cookie (`SameSite=Lax`, since the callback is a cross-site GET), issuer/audience/signature validation, user = `(iss, sub)`.
  - Groups come from a configurable claim (`OIDC_GROUPS_CLAIM`, default `groups`) for `OIDC_ALLOWED_GROUPS`/`OIDC_ALLOWED_USERS`/`OIDC_ADMIN_GROUPS`.
  - `OIDC_CLIENT_SECRET` is optional (public or confidential client). Tokens are not kept after login.
  - No Authelia-specific code; Authelia is only the documented example.
- **Sessions**: random 256-bit id, stored hashed, `__Host-` cookie (`HttpOnly; Secure; SameSite=Lax; Path=/`). The session is rotated on login (OIDC or sync code); idle and absolute expiry are configurable (sync-code sessions use the same limits; scanning the code again renews); OIDC-only actions check `oidc_auth_time`; logout deletes it server-side (plus RP-initiated logout if the issuer advertises it).
- **CSRF**: `Origin` must equal `PUBLIC_URL` on unsafe methods, plus an `X-CSRF-Token` header matched to the session.
- **Transport and proxy**: `PUBLIC_URL` is authoritative for redirects, cookies and origin checks (no Host/X-Forwarded trust). HTTPS is required unless `ALLOW_INSECURE_LOCALHOST=true` with a loopback bind. `TRUSTED_PROXIES` CIDRs are used only to read the client IP for rate limits.
- **API keys**: `hb_<prefix>_<32 random bytes base64url>`, SHA-256 stored (high entropy, so no slow KDF is needed), constant-time compare. Issued only when an extension joins with the sync code (or by the test CLI). Revocation is checked on every request (no cache), so it takes effect immediately.
- **Sync code**: see [Sync code](#sync-code-joining-devices). `APP_SECRET` (also `APP_SECRET_FILE`) encrypts it at rest; config validation requires ≥ 32 bytes.
- **Hardening**:
  - Headers: CSP (`script-src 'self'`; style nonce for Griffel, verify `createDOMRenderer` nonce support), `Referrer-Policy: no-referrer`, `X-Content-Type-Options`, `frame-ancestors 'none'`.
  - Links render only `http(s)` URLs, with `rel="noopener noreferrer"`. The server never fetches visited URLs.
  - The structured JSON logger never logs keys, tokens, URLs or payloads.
  - Secrets come from env or `*_FILE` variants.
- **Dev login**: `DEV_AUTH_USER` works only when `NODE_ENV=development` and the bind address is loopback; otherwise the server refuses to start.
- **History override page**: if configured and the preference is `redirect`, it probes `<server>/api/health` with a 2 s timeout, then `location.replace(<origin>/history)`. The path is fixed, so there's no open redirect and no key in the URL. Otherwise it shows the local fallback: connection status, retry, settings link, and a `chrome.history.search` list with search and date filter.

## History import (extension options page)

- Explicit confirmation dialog stating the range and that Chrome keeps about 90 days of history.
- The import runs in the options page, not the SW. It walks day windows: `history.search` → `getVisits(url)` → keep visits in the window with `isLocal === true` → sanitize/exclude → `POST ingest/events` with `source=import`, `clientId=import:<chromeVisitId>`.
- Optional "Include visits from other synced devices": also keeps `isLocal === false` visits and sends them as `source=synced` (see [Other synced devices](#other-synced-devices-phones)).
- A cursor persisted after each acknowledged batch makes it resumable. The end of the range is clamped to this installation's `trackingStartedAt`. The server also skips an imported visit if a live visit with the same page exists within ±2 s.

## Frontend information architecture

- **Components**: Fluent v9 components as shipped, no restyled look-alikes: `NavDrawer`/`NavItem`/`Hamburger`, `SearchBox`, `TagPicker`, `TabList` (incl. vertical for settings sections), `Toolbar`, `Table`, `Card`, `MessageBar`, `Badge`, `Switch`, `Dropdown`, `InlineDrawer`, `Avatar`. Icons from `@fluentui/react-icons` (regular; filled for the selected nav item, as NavItem does).
- **Theme**: `FluentProvider` with `webLightTheme`/`webDarkTheme`. Preference `light|dark|system` (default `system`); `system` follows `matchMedia('(prefers-color-scheme: dark)')` through `useSyncExternalStore`. The extension pages use the same provider and the account's preference from `ingest/config` (system theme until connected). Chart colors are per-theme values validated for contrast and color-vision deficiency.
- **Shell**: `NavDrawer` (History, Dashboard, Timeline, Domains, Sessions, Settings; collapses to an overlay drawer at narrow widths), a top bar with global search (parses the grammar into filter chips), a date-range picker, and a user menu (theme quick switch, logout).
- **State**: global `from`/`to` live in router search params; each route validates its search params with shared TypeBox schemas (`validateSearch` with `Value.Parse`). Server state lives in TanStack Query with an Eden Treaty client that injects the CSRF header.
- **History**: TanStack Table (headless) + Fluent Table primitives + TanStack Virtual, with `useInfiniteQuery` over cursors.
  - Device and browser filters (`TagPicker`, multi-select) that edit the `device:`/`browser:` terms of the query; the query string is the single source of truth for all filters.
  - Open tabs side panel (`InlineDrawer`), see [Devices, names and open tabs](#devices-names-and-open-tabs); synced devices (phones) are listed after tracked devices with a "via Chrome Sync" badge.
  - Synced visits show the device "Other synced devices" and "—" for durations; the footnote explains why.
  - Configurable columns are stored in preferences.
  - Grouping (date/domain/device/session) uses a server sort key, so groups are contiguous.
  - Bulk select/delete, CSV/JSON export of the current filter, open in new tab, copy URL.
- **Dashboard**: Fluent charts. KPI tiles clearly label **Visits**, **Open-tab time**, **Foreground time** and **Est. active time**; time tiles state that synced and imported visits have no duration. Series by day/week/month/year, hour×weekday heatmap, top domains/pages, device/category comparisons, new vs returning, revisit frequency, period-over-period. Clicking a chart drills into History with the filters applied.
- **Timeline**: zoom hour/day/week/month. Lanes show visits, active and idle intervals, locked/unfocused periods (confirmed inactivity, solid), and gaps (hatched, "no data"), with session and device markers.
- **Domain page**, **Sessions page**, and **Settings** subpages (display and language: theme/language/date and time format/time zone; devices and API keys: sync code (show with QR, reset), web sessions (sign out), rename, detected name, move profile, remove a browser, synced devices (rename, link to a tracked device, hide); privacy: exclusions/query params/sanitization preview/retention; categories; data export/deletion; ingest diagnostics).

## Languages and formatting (`packages/shared/i18n`, `packages/shared/format`)

- **Languages**: English (source) and German, for the web app and the extension pages. `en.ts` is the source of truth; `de.ts` is typed from it, so a missing or extra German key fails type-checking. Named interpolation and plurals via `Intl.PluralRules`; no i18n library. The manifest name/description use `_locales/{en,de}/messages.json` with `default_locale: "en"`.
- **Language preference** `system|en|de`: `system` picks the first supported entry of `navigator.languages`, else English. The extension uses `chrome.i18n.getUILanguage()` until connected, then the account preference.
- The server returns error codes, never user-facing text. Search keywords (`device:`, `site:`…) and ISO dates in search stay the same in both languages. Fluent components with their own strings (DatePicker compat, Calendar) receive translated strings.
- **Formatting preferences** (account-wide, also sent to extensions via `ingest/config`): `regionFormat` (BCP 47, default derived from the language), `dateStyle region|iso`, `hourCycle region|h23|h12`, `weekStart region|mon|sun`, `timeZone` (IANA). One formatter module builds `Intl.DateTimeFormat`/`NumberFormat` from them; ISO dates are composed from `formatToParts`. Durations ("1h 12m" / "1 Std. 12 Min.") use catalog units. The region's default week start comes from `Intl.Locale` week info: **verify browser support in Phase 3**; where it's missing, the setting requires an explicit value instead of a guessed default.
- Exports (CSV/JSON/NDJSON) always use ISO 8601 UTC, independent of preferences.

## Search grammar (`packages/shared/search`, documented in `docs/search.md`)

- **Term types**: bare terms (AND, FTS) · `"phrase"` · `-term` / `-key:value` exclusion · `domain:` and its alias `site:` (registrable domain incl. subdomains) · `host:` (exact) · `title:` · `url:` (substring) · `after:`/`before:` (ISO date/datetime, user tz) · `device:` / `profile:` (case-insensitive name prefix; quote names with spaces: `device:"Work laptop"`) · `browser:chrome|edge|brave` · `duration:>300s|<5m|>=1h` (active duration) · `type:link|typed|reload|back_forward|…` · `category:` · `source:live|import|synced`.
- **Combining**: terms are ANDed; an optional `and` keyword (any case) may separate them, so `device:xyz and site:github.com` works (a literal word "and" must be quoted). Repeated terms with the same key (`device:a device:b`) are ORed, which is what the multi-select device filter produces. There is no general `or`.
- **Suggestions**: typing `device:`, `profile:` or `category:` suggests values from lists the client already has; `site:` suggests from `GET domains?prefix=`. Enter/Tab inserts and quotes when needed.
- **Parsing**: produces a typed AST with error positions. The server translates it into parameterized SQL plus an FTS5 `MATCH` built from escaped tokens (never string-concatenated). Terms under 3 characters fall back to `LIKE` on the already-filtered set.

## Deployment

- **Docker**: multi-stage Dockerfile (`oven/bun` build stage → `oven/bun:*-slim` runtime, `USER bun`, `/data` volume, `HEALTHCHECK` on `/api/health`) and `compose.yaml` with a named volume and env file.
- **Bare metal / LXC**: `bun run build` produces `dist/` (server bundle + web assets). Includes a systemd unit (`DynamicUser`, `StateDirectory`, hardening options).
- **Config and operations**:
  - `.env.example` covers every setting; config is validated at startup (fail fast).
  - Migrations run automatically at boot inside a transaction, after a pre-migration `VACUUM INTO` backup.
  - Graceful shutdown on SIGTERM/SIGINT: stop accepting, drain, checkpoint WAL, close.
- **Backup**: `cli backup <file>` uses `VACUUM INTO`. Restore = stop, replace file, remove `-wal`/`-shm`, start. Docs explain why copying the live DB file isn't safe.
- **Proxy and IdP examples**: Caddyfile and an Authelia `identity_providers.oidc.clients` example.
- **Extension packaging**: one build, zipped by `bun run build:extension`. Install unpacked (developer mode) in Chrome, Edge or Brave, or publish it to the Chrome Web Store (also serves Brave) and Edge Add-ons. Names and descriptions avoid "Chrome" so the same package is valid for Edge Add-ons; `_locales` provide them in en/de.

## Implementation phases (reordered so the risks are validated early)

**Phase 1: Foundation + ingest path**
- Monorepo, strict tsconfig, `bunfig.toml` (fmt/lint/test), shared TypeBox schemas, config loader, logger, migrations runner, schema v1, API key auth, `ingest/*` endpoints with idempotency/ordering/tombstones/skew handling, health/ready, sync code and `ingest/join*` endpoints (`auth/join` and the web pages follow in Phase 3), a CLI to create a user + key for testing, and the Docker image smoke test (FTS5/percentile present on Linux).
- Also: `source=synced` ingest with the placeholder device, synced↔live deduplication, `PUT ingest/synced-tabs`.
- *Accept*: ingestion tests cover duplicates, out-of-order (deferred), partial rejection, overlap trimming, skew, isolation (key A can't touch profile B), revoked key → 401 immediately; synced visits deduplicated against live visits in both arrival orders and across two reporting profiles; an older synced-tabs snapshot never replaces a newer one; joining with a valid sync code issues a key bound to the joining installation, a wrong or reset code is rejected, the join endpoints are rate-limited, and joining again revokes the previous key; migration up-from-empty and v1→v2 test; FTS5 verified in the container.

**Phase 2: Extension tracking + validation gate (before any analytics)**
- Reducer, chrome adapters, IDB state+queue, heartbeat/recovery, sanitizer/exclusions, sync with backoff, join with sync code (device choice, reconnect; the code is never stored), device name detection + override, options/popup, shared theme provider and en/de catalogs for the extension pages, history override + fallback, synced-devices collection (opt-in switch, `synced` alarm, history rescan, `sessions.getDevices()` snapshot), Playwright harness, and fixture recorder (debug-only flag that logs normalized inputs from real Chromium sessions into JSON fixtures).
- *Gate*: Playwright scenarios pass, each with an asserted bound on durations:
  - multi-tab/multi-window switching
  - SPA pushState and hash changes
  - back/forward and bfcache
  - prerender
  - SW forcibly stopped mid-interval (CDP) → no loss, no duplicate
  - browser process killed → on restart the interval is closed at `lastAliveAt` ±60 s and a crash gap is emitted
  - server offline for N minutes → queue persists and flushes in order
  - tab discarded and restored (Memory Saver / Edge sleeping tabs) → `onReplaced` keeps the visit, no duplicate visit, no time while discarded
- Manual smoke test in Edge and Brave (checklist in `docs/testing.md`): install, Ctrl+H override, detected name, tab switching, idle, crash recovery, import. If Brave rejects the history override, the plan falls back to the popup's "Open history" for Brave, and that is documented.
- Synced devices can't be automated (Playwright's Chromium can't sign in to Chrome Sync): unit tests feed recorded `history`/`sessions` results (rescan window, seen-set, `clientId` stability, sanitizing), and a manual smoke test with a real Android phone and an iPhone on Chrome, Edge and Brave answers the "verify in Phase 2" items in the facts table.
- Reducer unit tests cover idle/locked, simulated sleep (clock jump), and duplicated/missing inputs, asserting **Σ active ≤ wall-clock and no overlap**.
- I report the gate results to you before continuing.

**Phase 3: OIDC + history interface**
- OIDC login/sessions/CSRF (tested against an in-process test IdP built with Web Crypto: discovery, JWKS, token endpoint), web shell (theme, language, display and formatting settings), history page, search grammar incl. `site:`/`device:`/`and` and suggestions, device filter, open tabs panel (incl. synced devices), filters, pagination, export/delete, sync code card (show/QR/reset, fresh OIDC login), `/join` page and `auth/join` (phone width too), web sessions list, device and API-key management UI (rename, move profile, remove, link/hide synced devices), history import (incl. synced visits).
- *Accept*: catalog key parity is enforced by the type checker; formatter tests cover en/de, ISO date style, 12/24 h, week start and a DST change; parser tests cover `and`, repeated keys (OR) and quoted device names; renaming a device changes the name shown for its existing visits, and `device:"Old name"` still matches through the alias; open-tabs tests cover live vs stale profiles and a crashed session; auth tests cover `auth/join` (session created, fragment never logged, Origin enforced) and every OIDC-only action refusing a sync-code session without a fresh OIDC login.

**Phase 4: Analytics**
- Dashboard, timeline, domains, sessions, categories and rules, advanced metrics. Each endpoint gets an `EXPLAIN QUERY PLAN` assertion.

**Phase 5: Production readiness**
- Synthetic generator (≥1M visits, multi-year, multi-device, realistic distributions) and a benchmark runner with thresholds (first history page, search, 1-year dashboard p95 < 300 ms on reference hardware; result recorded in docs).
- Retention job, security review (`/security-review`), deployment artifacts, backup/restore drill, README (user-facing) and docs/.

Each phase ends with `bun fmt --check`, `bun lint`, `tsc --noEmit` (all workspaces), `bun test`, a build, and the `compliance` skill. No git commits without your explicit authorization.

## Verification (end to end)

1. `bun install && bun run check` (fmt, lint, typecheck, unit/integration tests).
2. `bun run test:e2e`: Playwright + Chromium with the unpacked extension against a temporary server; tracking gate scenarios.
3. `docker compose up` with the example env, plus a local Authelia (documented compose override): log in via OIDC, show the sync code, join the extension with it, browse, see visits and active time appear, press Ctrl+H → redirect; stop the server → the fallback page appears; restart → the queue flushes. The device appears with its detected name; renaming it in the extension shows in the web app. Open tabs appear in the History panel within one sync interval. Switch theme (light/dark/system) and language (en/de) and check both the web app and the extension pages. Scan the sync code's QR with a phone → History opens without a password prompt; showing or resetting the code from the phone asks for an OIDC login; resetting the code makes the old QR fail. Turn on "Other devices from Chrome Sync", browse on the phone → its tabs appear in the panel and its visits under "Other synced devices" after the sync delay plus one `synced` alarm, without duplicating visits of computers that run the extension.
4. `bun run tools/generate --visits 1000000 && bun run tools/bench`: query plans and latency thresholds.
5. `cli backup` → restore into a fresh container → data intact; upgrade from the previous image → data preserved.

## Known limitations to document

- The history override can't be toggled at runtime.
- Active time is an estimate (idle threshold, heartbeat granularity of about 1 min on crash/sleep).
- Import is limited to Chrome's local retention (~90 days) and has no durations.
- Clock skew correction is measured at send time.
- Focus events vary on Linux window managers.
- Per-profile stats in the popup only.
- Detected device names can't include the computer's hostname (no extension API for it); users rename devices themselves, or adopt the sync name when linking a synced device.
- Open tabs lag by up to one sync interval, and a browser that quit without a final sync shows stale tabs until its next start.
- Phones can't run the extension. Their history arrives only through Chrome Sync and needs history sync turned on plus at least one connected desktop browser that runs from time to time. Synced visits have no durations, aren't attributed to a specific phone (all appear under "Other synced devices"), and arrive with the sync delay plus up to one `synced` alarm; visits synced more than 48 h late come only through the import. Synced open tabs are as fresh as the phone's last sync.
- Search keywords are English in both languages.
- Supported browsers: desktop Chrome, Edge and Brave. Other Chromium browsers (Opera, Vivaldi, Arc) are untested and show up as `other`.
- A computer with several browsers or profiles shows up as one device only if the user picks that device when joining (or moves the profile later); nothing detects it automatically.
- The sync code is a password for the whole account: anyone who has it can read all history and add devices until it is reset. Sync-code sessions bypass the IdP's password, MFA and group checks (deviation from PROMPT §5.2 by decision).
- Edge and Brave aren't covered by automated e2e tests (branded browsers block side-loading); they rely on the manual smoke test.
