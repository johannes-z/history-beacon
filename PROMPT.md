# Self-hosted Browser Activity and History Analytics

## Objective

Design and implement a self-hosted browser activity tracking and analytics platform that replaces the limited functionality of Chrome's native history interface.

The application should collect browser navigation and activity metadata, persist it centrally, and provide powerful search, filtering, analytics, and historical insights across multiple devices and browser profiles.

The application is intended for personal, self-hosted use. Prioritize privacy, reliability, performance, maintainability, and low resource consumption.

## 1. Technology stack

Use the following technologies:

- **Runtime and package manager:** Bun
- **Backend:** ElysiaJS
- **Database:** SQLite using `bun:sqlite`
- **Frontend:** React 19
- **UI component library:** Fluent UI v9
- **Routing:** TanStack Router
- **Data fetching and caching:** TanStack Query
- **Tables:** TanStack Table
- **Virtualization:** TanStack Virtual, where necessary
- **Browser extension:** Chrome Manifest V3, TypeScript
- **Authentication:** OpenID Connect (OIDC), compatible with Authelia
- **Language:** TypeScript with strict type checking

Prefer native Bun and browser capabilities over additional dependencies.

Verify current framework capabilities, API compatibility, and dependency versions before implementation.

## 2. Architecture

Organize the project as a Bun workspace monorepo with three logical components:

- `apps/extension`: Chrome extension
- `apps/server`: ElysiaJS backend
- `apps/web`: React frontend
- `packages/shared`: Shared schemas, types, and validation where genuinely useful

The backend and frontend should form a single deployable full-stack application:

- Serve the compiled frontend through ElysiaJS.
- Expose the backend API under `/api`.
- Use the same origin and port for the frontend and backend.
- Support frontend route fallback without interfering with API routes.
- Avoid requiring a separate frontend production server.
- Do not require Redis, PostgreSQL, message brokers, or other infrastructure.

The Chrome extension is built and distributed independently.

## 3. Chrome extension

### 3.1 Activity collection

Implement event-driven browser activity collection using appropriate Chrome extension APIs, including:

- `chrome.history`
- `chrome.tabs`
- `chrome.webNavigation`
- `chrome.windows`
- `chrome.idle`
- `chrome.storage`
- `chrome.alarms`
- `chrome.runtime`

Collect the following information where available:

- Visited URL
- Page title
- Hostname and domain
- Navigation timestamp
- Navigation transition type
- Previous navigation or originating page, when reliably available
- Tab and window identifiers
- Browser session identifier
- Device and browser profile identifiers
- Tab activation and deactivation
- Window focus and loss of focus
- Tab creation and closure
- Page title changes
- Browser idle, active, and locked states
- Same-document and SPA navigation
- Navigation through browser back and forward actions

Track top-level page navigation only. Do not collect iframe navigation or individual network requests.

Avoid duplicate visits resulting from overlapping Chrome API events. Establish clear event ownership and deduplication semantics.

### 3.2 Time tracking

Distinguish between:

- **Visit duration:** Time between a page being opened and the corresponding visit ending.
- **Foreground duration:** Time during which the page is displayed in the active tab of a focused browser window.
- **Active browsing duration:** Foreground duration excluding periods during which the browser reports the user as idle or locked.
- **Background duration:** Time during which the page remains open without being in the foreground.

Correctly handle:

- Switching between tabs and windows
- Browser minimization
- Switching to other applications
- System idle and lock states
- System sleep and resume
- Browser shutdown and restart
- Extension service worker suspension and restart
- Multiple simultaneously open tabs
- Unexpected browser termination

Never count simultaneous background tabs as simultaneous active browsing time.

Do not claim exact user attention tracking. Active browsing duration is an estimate based on observable browser and system states.

Persist necessary tracking state so that Manifest V3 service worker termination does not cause silent data loss or indefinitely open activity intervals.

### 3.3 Telemetry delivery

Implement reliable asynchronous delivery to the configured server.

Requirements:

- Persist pending events locally before transmission.
- Use durable storage such as IndexedDB for the event queue.
- Send events in configurable batches.
- Use unique event identifiers and idempotent server-side ingestion.
- Retry transient failures using exponential backoff and jitter.
- Support extended offline operation.
- Flush pending data when connectivity is restored.
- Handle partial batch acceptance without duplicating accepted events.
- Distinguish permanent validation errors from temporary delivery failures.
- Bound queue size and retention using configurable limits.
- Expose queue usage, failed events, and last successful synchronization.
- Never block browser navigation because the telemetry server is unavailable.
- Never silently discard queued events.

Do not rely on continuously running background workers, permanent connections, or in-memory timers for correctness.

### 3.4 Configuration

Provide an extension options page with:

- Server base URL
- API key
- Device name
- Browser profile name
- Tracking enabled or disabled
- Idle detection threshold
- Synchronization interval
- Domain and URL exclusion rules
- URL sanitization settings
- History override preference, within Chrome's supported capabilities
- Connection test
- Manual synchronization
- Optional historical data import

Generate a persistent installation identifier for each extension installation.

Use optional host permissions restricted to the configured server origin wherever possible. Do not request unrestricted website access unless a documented requirement makes it unavoidable.

Store credentials locally, not in Chrome Sync storage. Restrict credential access to trusted extension contexts and never include API keys in URLs, logs, content scripts, or frontend redirects.

### 3.5 Extension popup

Provide a compact popup accessible through the extension toolbar.

Display:

- Tracking status
- Server connectivity
- Last successful synchronization
- Pending event count
- Today's visit count
- Today's active browsing duration

Provide actions to:

- Open the history dashboard
- Open extension settings
- Pause or resume tracking
- Trigger synchronization
- Exclude the current website

Make paused tracking clearly visible.

### 3.6 Chrome history replacement

Use Chrome's supported `chrome_url_overrides.history` mechanism to replace the native history page.

The expected behavior is:

1. The user presses Ctrl+H or opens Chrome's history page.
2. Chrome loads the extension-provided history page.
3. The extension resolves the configured server URL.
4. The user is redirected to the server's history frontend.
5. The frontend authenticates the user through the normal OIDC session if necessary.

If the extension is not configured or the server is unavailable, provide a useful local fallback page containing:

- Configuration access
- Retry action
- Connection status
- A basic local history view using the Chrome History API

Do not implement keyboard interception through injected scripts.

Investigate the limitations of dynamically disabling a manifest-based history override. If Chrome does not support runtime toggling, document this limitation instead of simulating unsupported behavior.

### 3.7 Existing history import

Allow the user to optionally import existing Chrome browsing history.

Requirements:

- Configurable import date range
- Progress reporting
- Resumable imports
- Batch ingestion
- Deduplication against previously imported and live-tracked visits
- Explicit user confirmation before importing

Import actual individual visits where available, not only aggregated URL history entries.

Historical records must be distinguishable from live-tracked records. Do not fabricate activity duration or other metadata that Chrome's historical data does not contain.

## 4. Backend

Implement the backend using ElysiaJS and Bun.

### 4.1 API

Provide a versioned REST API supporting:

- Telemetry ingestion
- Batch ingestion
- Extension connection testing
- History queries
- Full-text search
- Activity metrics
- Session queries
- Domain statistics
- Device management
- API key management
- User preferences
- Data retention
- Data export and deletion

Use shared, strongly typed request and response schemas.

Validate every incoming payload and enforce appropriate request size limits, batch size limits, and rate limits.

Use Elysia's native type-safe capabilities and generate OpenAPI documentation where appropriate.

Use server-side filtering, sorting, aggregation, and pagination. Never require the frontend to load the entire history database to calculate metrics or perform searches.

### 4.2 Database

Use SQLite through `bun:sqlite`.

Design an efficient relational schema covering:

- Users
- Devices and browser profiles
- API keys
- Browsing visits
- URLs
- Domains
- Activity intervals
- Browser sessions
- Page title snapshots
- User preferences
- Exclusion rules
- Categories and domain mappings
- Database migrations

Avoid unnecessary duplication of URL and domain strings while preserving historically accurate visit metadata.

Use:

- WAL mode
- Foreign key enforcement
- Prepared statements
- Transactions for batch ingestion
- Appropriate indexes
- SQLite FTS5 for title, URL, and domain search
- Versioned database migrations
- Integer or otherwise consistently represented UTC timestamps

Verify FTS5 availability in the chosen Bun runtime.

Keep the data model extensible without designing unnecessary abstraction layers.

Raw activity events, normalized visits, and derived activity intervals must have clearly defined responsibilities. Avoid storing redundant representations indefinitely unless required for recovery, auditing, or recalculation.

Optimize for millions of browsing visits and years of historical data.

Use query plans and representative benchmarks to verify database performance rather than prematurely introducing caching or precomputed aggregates.

### 4.3 Data consistency

The server must:

- Handle duplicate event deliveries idempotently.
- Handle out-of-order events.
- Preserve client event timestamps and server receipt timestamps.
- Associate every event with its authenticated user and device.
- Correctly handle device clock differences.
- Prevent indefinitely open activity intervals.
- Distinguish missing data from measured zero values.
- Support safe schema migrations and database upgrades.

Do not blindly trust client-provided user or device ownership identifiers.

## 5. Authentication and security

Use separate authentication mechanisms for machine-to-machine telemetry ingestion and interactive frontend access.

### 5.1 Extension authentication

The Chrome extension authenticates using an API key:

`Authorization: Bearer <API_KEY>`

Requirements:

- Generate cryptographically secure, high-entropy API keys.
- Associate each key with a user and registered device.
- Support multiple independently revocable keys.
- Store only secure hashes or digests of API keys on the server.
- Display the full key only when initially created.
- Support key rotation, revocation, naming, expiration, and last-used timestamps.
- Provide narrowly scoped ingestion permissions.
- Enforce rate limits per key.

An ingestion API key must not grant access to browsing history, analytics, administrative endpoints, user sessions, or other devices' data.

Revoked keys must stop working immediately.

### 5.2 Frontend authentication

Implement OIDC using the Authorization Code Flow with PKCE.

Authelia must be a supported identity provider, but avoid hardcoding Authelia-specific behavior.

Support configurable:

- OIDC issuer URL
- Client ID
- Client secret, when required
- Redirect URI
- Scopes
- Allowed users or groups
- Administrative groups

Use secure, server-managed sessions and HTTP-only cookies.

Implement:

- Secure and appropriate SameSite cookie settings
- Session expiration
- CSRF protection
- OIDC state and nonce validation
- Issuer and audience validation
- Session rotation after login
- Logout
- Authorization checks on every protected endpoint

Do not store OIDC tokens in browser local storage.

Identify users by the combination of OIDC issuer and subject rather than relying on mutable email addresses.

Support multiple users with isolated data, while keeping single-user deployments simple.

### 5.3 Security requirements

Treat browsing history as highly sensitive personal information.

- Require HTTPS outside explicitly configured local development environments.
- Never expose telemetry ingestion or history queries anonymously.
- Restrict cross-origin requests to necessary origins.
- Do not rely on CORS as an authentication mechanism.
- Prevent SQL injection, XSS, CSRF, open redirects, and unauthorized data access.
- Treat URLs, titles, and all telemetry payloads as untrusted input.
- Never fetch arbitrary visited URLs from the backend to obtain metadata.
- Never log API keys, OIDC tokens, or complete telemetry payloads by default.
- Implement secure secret management through environment variables or supported secret files.
- Document the risks of storing browser activity and how to secure the deployment.

Support deployment behind a reverse proxy such as Caddy.

If reverse-proxy authentication is supported as an alternative to native OIDC, explicitly define trusted proxy boundaries and prevent spoofed authentication headers. Native OIDC should remain the default.

## 6. Privacy and data collection boundaries

Collect navigation and activity metadata only.

Explicitly do not collect:

- Passwords or credentials
- Cookies
- Authorization headers
- Form input
- Keystrokes
- Clipboard contents
- Page contents
- Screenshots
- Request or response bodies
- Browser fingerprinting data
- Incognito browsing activity

Disable incognito operation through the extension manifest.

Provide configurable filtering for:

- Exact hostnames
- Domain suffixes
- URL patterns
- Local network addresses
- Localhost
- Specific query parameters
- The application's own frontend

Sanitize sensitive URL components before placing events into the local queue.

Provide safe defaults:

- Remove URL user information.
- Remove URL fragments unless explicitly enabled.
- Exclude query parameters by default, with configurable allowlists.
- Exclude common authentication callback URLs and sensitive routes.
- Ignore non-HTTP(S) URLs.
- Make the collected fields transparent to the user.

Domain exclusions must apply before local persistence and transmission.

Provide configurable retention periods, permanent deletion, data export, and the ability to pause tracking immediately.

The extension must be explicitly installed and configured by the person whose browsing activity is collected. Do not implement covert installation, hidden tracking, or bypasses of browser permissions.

## 7. Frontend

Create a responsive, desktop-first application using React, Fluent UI v9, and TanStack.

Use a consistent application shell with navigation, global search, date range selection, and user settings.

Support light and dark themes, including system theme detection.

### 7.1 History page

The primary history page should be a more powerful replacement for Chrome's native history interface.

Display:

- Visit timestamp
- Page title
- URL
- Domain
- Visit duration
- Active browsing duration
- Device
- Browser profile
- Session
- Navigation type

Features:

- Full-text search
- Date and time range filtering
- URL substring filtering
- Page title filtering
- Exact hostname and domain filtering
- Device and browser profile filtering
- Duration filtering
- Navigation type filtering
- Category filtering
- Combined filters
- Sorting
- Configurable columns
- Grouping by date, domain, device, or session
- Bulk selection
- Individual and bulk deletion
- CSV and JSON export
- Open URL in a new tab
- Copy URL

Use URL search parameters for filters, sorting, and other relevant view state so that filtered views are bookmarkable.

Provide server-side pagination or cursor-based loading and virtualization where appropriate.

### 7.2 Analytics dashboard

Provide meaningful browsing statistics, including:

- Total visits
- Unique URLs
- Unique domains
- Active browsing duration
- Average and median visit duration
- Average daily browsing duration
- Number of browsing sessions
- Visits per day, week, month, and year
- Active browsing time per day, week, month, and year
- Most visited domains
- Most visited pages
- Domains ranked by active browsing time
- Browsing activity by hour of day
- Browsing activity by day of week
- Device and browser profile comparisons
- Category-based browsing statistics
- New versus previously visited websites
- Revisitation frequency
- Period-over-period comparisons

Clearly distinguish visit counts, open-tab duration, foreground duration, and estimated active browsing duration.

Allow switching between aggregated views and individual underlying records.

Charts should support relevant filtering, tooltips, and drill-down interactions.

### 7.3 Activity timeline

Provide a chronological timeline of browsing activity.

Visualize:

- Page visits
- Active tab intervals
- Idle periods
- Browser sessions
- Device changes
- Gaps in recorded activity

Allow zooming between hourly, daily, weekly, and monthly views.

Clearly distinguish confirmed inactivity from missing or incomplete telemetry.

### 7.4 Domain insights

Provide a dedicated domain details page containing:

- First and last visit
- Total visits
- Total active browsing duration
- Unique pages visited
- Activity trends
- Most visited URLs
- Recently visited URLs
- Average visit duration
- Associated categories
- Device breakdown

Support user-defined domain categories and automatic categorization through configurable local rules.

Do not require external categorization services.

### 7.5 Search

Implement powerful search using SQLite FTS5 and structured filters.

Support queries such as:

- `github.com`
- `react documentation`
- `domain:github.com`
- `title:typescript`
- `url:/pull/`
- `after:2026-01-01`
- `before:2026-02-01`
- `device:desktop`
- `duration:>300s`

Support quoted phrases, exclusions, combined search terms, and explicit filters.

Define a small, documented search grammar rather than implementing a general-purpose query language.

Translate search expressions into validated, parameterized database queries.

### 7.6 Settings

Provide settings pages for:

- User profile
- Registered devices and browser profiles
- API key creation, rotation, and revocation
- Data retention
- Domain exclusions
- URL sanitization
- Category management
- Display preferences
- Time zone
- Data export
- Data deletion
- Synchronization and ingestion diagnostics

Device-specific and global exclusion settings should have explicitly documented precedence and synchronization behavior.

## 8. Deployment

The application must support:

1. Bare-metal Linux installations, including Debian LXC containers.
2. Docker deployment through Docker Compose.

Provide:

- Production build scripts
- A minimal production Dockerfile
- Docker Compose configuration
- Example environment configuration
- Persistent SQLite storage
- Non-root container execution
- Health and readiness endpoints
- Graceful shutdown
- Database backup and restore instructions
- Reverse proxy configuration examples
- Authelia OIDC configuration example
- Optional systemd service for native Linux deployments

The entire server-side application should run as a single process on a single configurable port.

Ensure deployments and upgrades preserve existing data.

Use SQLite-compatible backup mechanisms. Do not assume copying the main database file while WAL mode is active produces a consistent backup.

## 9. Performance and reliability

The extension must have negligible impact on normal browsing.

- Prefer event-driven collection over polling.
- Avoid injecting content scripts into every website.
- Batch disk writes and network requests where appropriate.
- Bound memory usage and local queue growth.
- Avoid unnecessary React re-renders.
- Use server-side aggregation.
- Avoid unbounded database queries and N+1 queries.
- Support efficient pagination over millions of records.
- Introduce caching or materialized aggregates only when measurements justify them.
- Use structured logging with configurable verbosity.
- Ensure telemetry ingestion remains reliable during server maintenance and temporary outages.

Do not sacrifice correctness for premature optimization.

## 10. Testing

Implement automated tests for:

- Telemetry validation
- Event deduplication
- Out-of-order event processing
- Navigation tracking
- SPA navigation
- Tab and window focus transitions
- Idle detection
- Activity duration calculation
- Service worker restart recovery
- Browser restart recovery
- Offline queue persistence
- Synchronization retries
- History imports
- URL sanitization and exclusion rules
- API key authentication and authorization
- OIDC authentication
- User and device isolation
- Search parsing
- Database migrations
- Retention and deletion
- Frontend filtering

Include realistic browser activity fixtures and a synthetic dataset generator for performance testing.

Test against datasets containing at least one million visits.

Verify that multiple open tabs, sleep periods, duplicated events, and missing events do not produce inflated active browsing metrics.

## 11. Engineering principles

- Keep the implementation simple, maintainable, and explicit.
- Prefer composition over inheritance.
- Avoid god classes, unnecessary abstractions, speculative extensibility, and excessive indirection.
- Prefer native platform capabilities.
- Do not duplicate validation schemas or domain logic unnecessarily.
- Avoid hardcoded configuration values.
- Maintain clear boundaries between collection, ingestion, persistence, authentication, and presentation.
- Preserve strict TypeScript type safety.
- Document non-obvious architectural decisions and known platform limitations.
- Keep the README user-facing, focusing on installation, configuration, usage, and deployment.
- Follow existing repository and global agent instructions.
- Do not perform Git operations that modify history or interact with remote repositories unless explicitly authorized.

## 12. Implementation process

Before implementing:

1. Inspect the repository and existing project instructions.
2. Verify the proposed technology stack and Chrome Manifest V3 capabilities.
3. Identify technical restrictions, especially concerning history overrides, service worker lifetimes, idle detection, session recovery, dynamic host permissions, and OIDC.
4. Define the telemetry event model and activity tracking state machine.
5. Design the database schema and indexing strategy.
6. Establish authentication boundaries and the security model.
7. Define API contracts.
8. Propose the frontend information architecture.
9. Produce an incremental implementation plan with acceptance criteria.
10. Present unresolved architectural decisions for review before beginning implementation.

Prioritize implementation in this order:

**Phase 1: Foundation**

- Monorepo setup
- SQLite persistence and migrations
- OIDC authentication
- API key management
- Telemetry ingestion

**Phase 2: Browser extension**

- Navigation tracking
- Activity tracking
- Durable event queue
- Server synchronization
- Extension configuration
- Chrome history replacement

**Phase 3: History interface**

- History browsing
- Full-text search
- Filtering
- Pagination
- Device management
- History import

**Phase 4: Analytics**

- Dashboard
- Activity timeline
- Domain insights
- Session analysis
- Categories
- Advanced metrics

**Phase 5: Production readiness**

- Security review
- Performance benchmarks
- Automated testing
- Deployment
- Backup and restore
- Documentation

The result must be a functional, production-ready, self-hosted browser history and activity analytics platform, not a proof of concept or a collection of disconnected components.
