# TWO

TWO is a private shared space for two people. The application uses Next.js App Router, React, TypeScript, PostgreSQL, bcrypt password hashes, and SMTP email delivery.

## Requirements

- Node.js 20.9 or newer
- PostgreSQL with `pgcrypto` available
- SMTP credentials for the existing Timeweb mail account
- PostgreSQL CA certificate at `certs/root.crt`

## Local setup

1. Install dependencies with `npm ci`.
2. Copy `.env.example` to `.env.local` and set local PostgreSQL and SMTP values. Never commit `.env.local`.
3. Set `APP_URL` to the public origin for the current environment. The same value is used for CSRF Origin checks and for verification, reset, and invite URLs. Production and test deployments must each use their own HTTPS origin.
4. For a new, empty development database only, configure it in `NONPRODUCTION_DB_ALLOWLIST`, verify it is absent from `PRODUCTION_DB_TARGETS`, then set `ALLOW_NONPRODUCTION_DB_SCHEMA=1` and run `node scripts/apply-schema.mjs`. The script also requires a localhost database host and an empty public schema.
5. For an existing **non-production** database, configure exact `PRODUCTION_DB_TARGETS` and `NONPRODUCTION_DB_ALLOWLIST` JSON arrays of `{ "host", "port", "database" }` objects, then run `ALLOW_NONPRODUCTION_DB_MIGRATIONS=1 npm run db:migrate` (PowerShell: `$env:ALLOW_NONPRODUCTION_DB_MIGRATIONS='1'; npm run db:migrate`). The runner checks actual `DB_HOST`/`DB_PORT`/`DB_NAME`, denies configured production targets, and requires an exact allowlist match plus the explicit flag. Missing or ambiguous target configuration blocks execution.
6. Run `npm run dev` and open <http://localhost:3000>.

## Environment variables

| Variable | Purpose |
| --- | --- |
| `APP_URL` | Public origin for the current environment; used for CSRF checks and generated links |
| `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` | PostgreSQL connection |
| `PRODUCTION_DB_TARGETS` | Required JSON list of known production `{ "host", "port", "database" }` targets, kept in deployment configuration |
| `NONPRODUCTION_DB_ALLOWLIST` | Exact JSON list of database targets permitted for manual migration/schema checks |
| `TRUST_PROXY_IP_HEADER` | Optional. Only `x-real-ip` is recognized, and only after confirming the trusted proxy overwrites it |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD` | SMTP mail delivery |

Values belong in `.env.local` or the deployment environment. The example file contains placeholders only.

## Database changes

SQL migrations live in `database/migrations/`, ordered by filename and recorded in `schema_migrations`. They are manual and are not run when the app starts. Review each migration and verify the database target before running a manual command. `npm run db:migrate` and `npm run db:check` are non-production-only; `db:check` also requires `ALLOW_NONPRODUCTION_DB_CHECK=1`. Use only the separately guarded production queue documented below for an approved production migration.

The single-migration command `npm run db:migrate:production-once` remains restricted to `2026120701_invites_rate_limits.sql`. It requires `ALLOW_PRODUCTION_MIGRATION_ONCE=1` from the invoking process and an exact `DB_HOST`/`DB_PORT`/`DB_NAME` match with `ONE_TIME_PRODUCTION_DB_HOST`/`ONE_TIME_PRODUCTION_DB_PORT`/`ONE_TIME_PRODUCTION_DB_NAME` and an entry in `PRODUCTION_DB_TARGETS`; it rejects targets in `NONPRODUCTION_DB_ALLOWLIST`.

For a manually approved full production migration queue, first review every file in `database/migrations/` and confirm the exact host, port, and database name. Then set `PRODUCTION_MIGRATIONS_DB_HOST`, `PRODUCTION_MIGRATIONS_DB_PORT`, `PRODUCTION_MIGRATIONS_DB_NAME` to that approved target and invoke `ALLOW_PRODUCTION_MIGRATIONS=1 npm run db:migrate:production` (PowerShell: `$env:ALLOW_PRODUCTION_MIGRATIONS='1'; npm run db:migrate:production`). The runner also requires an exact match with `DB_HOST`/`DB_PORT`/`DB_NAME` and `PRODUCTION_DB_TARGETS`, and refuses any target present in `NONPRODUCTION_DB_ALLOWLIST`. It prints the ordered migration filenames before connecting; recorded versions are skipped. Each new version runs in its own transaction under the shared advisory lock, with the SQL and journal insert committed atomically. On failure it rolls back that version and stops the queue. The production flag is accepted only from the invoking process; never put it in `.env.local` or persistent Timeweb settings.

Current migration order (apply by filename order after testing the complete queue on an isolated database):

| Version | Change |
| --- | --- |
| `2026120701_invites_rate_limits.sql` | Adds the hashed invite-link token field and rate-limit table, preserves an existing compatible unique invite index, and enforces the two-member limit on insert and couple changes. |
| `2026120801_couple_entries.sql` | Adds couple-scoped shared plans, memories, notes, collection items, goals, and habits. |
| `2026120802_couple_photos.sql` | Adds private photo metadata and avatar object-key support with type/size constraints. |
| `2026120803_storage_deletion_outbox.sql` | Adds retryable transactional S3 object-deletion jobs. |
| `2026120804_couple_rls.sql` | Enables and forces row-level security for core couple/profile/photo/outbox tables and their policies. |
| `2026120901_profile_calendar_wishlist.sql` | Adds profile preferences, wishlist/surprise data, relationship dates, children, and calendar events with RLS. |
| `2026120902_calendar_event_occurrences.sql` | Adds pair-scoped recurrence exceptions for individual calendar occurrences. |
| `2026120903_photo_calendar_links.sql` | Adds event links and favorite metadata for existing photo objects. |
| `2026120904_couple_albums.sql` | Adds couple-scoped albums and links existing memory photos without duplicating objects. |
| `2026120905_wishlist_images.sql` | Adds private wishlist-image object keys and transactional deletion handling. |
| `2026120906_collection_workflows.sql` | Adds typed collection categories, stable ordering, and same-couple calendar-event links. |
| `2026120907_birthday_visibility.sql` | Adds explicit partner visibility for birthday dates. |
| `2026120908_calendar_time_zones.sql` | Adds validated IANA timezone storage for calendar events and recurrence. |
| `2026120909_collection_details.sql` | Adds bounded JSONB details for specialized recipes, trips, shopping, media, goals, and tasks; expands collection categories while preserving old rows. |
| `2026120910_trip_album_links.sql` | Links at most one memories album to a calendar event within the same couple. |
| `2026120911_notifications.sql` | Adds per-user in-app reminder settings and an idempotent, RLS-protected notification inbox. It does not configure background delivery or Web Push. |
| `2026120918_notification_web_push.sql` | Adds quiet-hours/time-zone preferences, encrypted user-owned push subscriptions, and forced-RLS retryable user/delivery queues. |
| `2026120919_photo_album_legacy_write_compat.sql` | Keeps legacy 3.0 `couple_photos.album_id` writes synchronized with the 3.1 album join table during rollback compatibility. |

The queue contains additive schema work and the album migration backfills existing memory records transactionally; it does not remove existing application rows or objects. Read each SQL file and the schema checks before any production run. None of these migrations runs automatically during build, start, or deployment.

Both production commands are manual-only. They are not invoked by build, start, or deployment scripts. The full queue command discovers SQL files itself; command-line arguments cannot select a migration or provide SQL.

Browser POST requests are checked against the configured `APP_URL` origin. In production, the only additional accepted origin is the explicitly owned apex/www sibling of `only-two.ru`; test environments accept only their own `APP_URL`. The application does not use `Host`, `Forwarded`, or `X-Forwarded-*` headers to decide whether a browser request is same-origin. Use `APP_URL=https://only-two.ru` as the canonical public URL so generated email and invite links stay on the apex domain. IP-based rate-limit buckets are optional: they are applied only when `TRUST_PROXY_IP_HEADER=x-real-ip` and the request contains one valid IP address. If that setting is absent or the header is invalid, both the IP bucket and per-IP identity bucket are skipped; shared per-route limits remain active. Identity limits stay scoped to IP when one is available, so the app does not let requests containing only a known email lock that account out. No alternate header or synthetic IP is used. Configure `TRUST_PROXY_IP_HEADER` only after confirming the Timeweb edge overwrites client-supplied `X-Real-IP`.

The private space supports shared plans, dated text memories, a link collection, notes, goals, habits, photo captions/dates/events, profile names and avatars, pair invite replacement/revocation, and safe departure. If the owner leaves a two-member space, ownership transfers to the remaining member and shared data stays in place. A solo space can be deleted only after an explicit confirmation. Password changes are available in the “Мы” section and invalidate other sessions. The day counter measures the age of the TWO space, not a user-provided relationship date.

Photo upload uses the AWS S3 SDK against a private S3-compatible bucket. The server issues a five-minute signed POST with a 10 MiB cap and exact content type. Completion reads a bounded, ETag-pinned snapshot, fully decodes it, checks the actual image format, dimensions and pixel count, rejects animation, strips metadata by re-encoding, and stores the normalized bytes at a server-generated private key. Reads are authorized against current pair membership and return short-lived signed URLs; no private image is stored in PostgreSQL. Production config uses `S3_ENDPOINT=https://s3.twcstorage.ru`, `S3_REGION=ru-1`, `S3_BUCKET=two-photos`, and production credentials. Staging uses only `STAGING_S3_*`, fixed to the private `two-test-integration` bucket. Timeweb's primary S3 user has access to every bucket; use a dedicated additional S3 user with Read/Write only on the test bucket and No access to `two-photos` and all other buckets. Code pins staging requests to the test bucket but cannot prove provider-side IAM isolation; the owner must verify bucket rights in Timeweb. Configure exact-origin bucket CORS and lifecycle expiration for abandoned `pending/` objects. Without storage values, upload APIs return a service-unavailable response rather than using mock storage.

Object deletion uses the `object_storage_deletions` transactional outbox introduced by `2026120803_storage_deletion_outbox.sql`. A metadata change and its cleanup task commit together; the request attempts a small cleanup batch immediately, while failed tasks remain queued with bounded exponential retry delays. Schedule an authenticated empty `POST /api/internal/storage-cleanup` periodically using a trusted scheduler. Set `STORAGE_CLEANUP_SECRET` to a random secret of at least 32 bytes and pass it only as a Bearer token from that scheduler; never expose it to browser code. The worker locks a bounded batch with `SKIP LOCKED`, deletes objects idempotently, and removes queue rows only after S3 confirms deletion. Keep a separate bucket lifecycle rule for expired `pending/` uploads; the outbox does not infer that staging objects are unused.

The service worker caches immutable Next assets, public icons and manifest, `offline.html` and the public `/offline-shopping` shell. API responses, private pages and photos stay out of Cache Storage. After a successful online visit to the space, the web app stores the shopping lists, calendar windows, finance views, collections, trips and pending edits in IndexedDB using AES-GCM and a non-exportable browser key. The key stays in the same browser profile. Anyone with access to the unlocked app can see these saved records. The offline selector expires seven days after the last successful online refresh. Reopen the same account and space online to resume pending work. Clearing site data removes unsent edits.

The web client opts in to shopping snapshots and conditional writes with `X-Two-Shopping` on `/api/couples/shopping-lists`. Each write checks the current authenticated user and couple under the existing membership lock. Stable UUIDs connect new lists and products across retries. The queue runs while the app is open and resumes at launch. Separate edits merge automatically. Conflicts on the same field require a choice in the shopping screen. Existing clients can keep using the original API without this header. See [device checks](docs/operations.md) and `tests/e2e/shopping-offline.spec.ts`.

Calendar, finance, collections, travel and the photo gallery use the opt-in `/api/offline` endpoint. The web client warms the current calendar window, the main collection categories, task lists, trips and financial summaries. Additional date ranges and filters are saved on access. Only the data returned by the existing APIs is available offline. Ingredient transfers appear in the shopping list after sync. Storage is bound to the current browser profile and account. A change to the couple membership stops delivery to the new membership.

Photos and booking attachments use the same receipt migration and account-scoped offline queue. Opening a gallery or booking saves the displayed previews and documents. Open a photo in the viewer to save the full size. The browser keeps up to 128 MiB of confirmed media per space, evicting older copies first. Unsent files are stored separately and stay queued subject to browser storage availability. Each file and its descriptor are saved together in one IndexedDB transaction. File bytes are encrypted with AES-GCM. The client obtains fresh signed upload fields on demand and never persists them. Returning online rechecks access, sends pending files and retries temporary failures. Reopen TWO if the OS closed or suspended it. Changing visibility or deleting a file on another device cannot revoke an already downloaded copy while the device remains disconnected.

### Offline chat

When messaging and offline snapshots are enabled, opening Chats online saves the active conversation on the device. The encrypted snapshot holds a recent window of up to 120 messages, attachment names and card references. Archives, full received attachments, live card details, search, edits and reactions require a connection. Sending a message saves its text, reply target, any previously selected card and outgoing attachment bytes in a single IndexedDB transaction. Drafts that have not been submitted stay in memory.

TWO retries pending messages in order while the app is running and on the next launch. Delivery is bound to the original account, membership and conversation. Tabs share a Web Lock and reuse the same client message ID across retries. A failed operation can be retried or discarded in the conversation. Signing out clears local chat history and pending messages after the existing warning. Previously saved messages can be read on an unlocked device until the next successful refresh or session expiry. Clearing site data removes unsent messages.

The server needs `database/migrations/2026122901_offline_receipts.sql`. Without it these sections continue to use their existing online APIs. The optional protocol records a request hash and the resulting record ID and version in the same transaction as the change. It preserves the original domain handlers and validations, including for direct native requests. A changed record requires an explicit choice. Pending operations replay in order when TWO is open, including after reopening the app. See `tests/offline-view.test.mjs` and `tests/e2e/space-offline.spec.ts`.

The public landing page uses Russian metadata, Open Graph/Twitter cards, a canonical URL, and the PWA manifest. The `/auth`, `/setup`, `/space`, and invite routes are marked `noindex`. Production responses add nosniff, clickjacking/referrer/permissions protections, HSTS, and a same-origin Content Security Policy. The CSP keeps inline scripts/styles enabled for the current Next.js output; review it again if rendering or external assets change.

## Staging deployment engine

The staging app is separate at `https://stage.only-two.ru`, fixed to PostgreSQL `two_stage` and the private S3 bucket `two-test-integration`. The disposable integration database remains `default_db`; do not run integration fixtures against staging. Manual `db:staging:*` commands require `TWO_DEPLOYMENT_ENV=staging`, exact target lists, `STAGING_DATABASE_CONFIRM=I_UNDERSTAND_THIS_IS_STAGING_ONLY`, `ALLOW_STAGING_DATABASE_OPERATION=1`, and a CA file with `STAGING_DB_SSL=verify-full`. They never load `.env.local` and accept no target names or SQL through CLI arguments.

Before `db:staging:init`, the owner provisions separate non-bypass admin, migration, and runtime roles. Staging uses the frozen `database/baselines/20261208_staging_initial.sql` bootstrap (SHA-256 `7b9dc1ff…2c12f486`, matching commit `d21d734`), then applies the fixed migration queue in order under the shared advisory lock. The current cumulative `database/schema.sql` is not used as a historical baseline. `db:staging:init` accepts either an empty public schema or a baseline-only database whose marker matches the frozen bootstrap; in the latter case it skips the bootstrap and continues the queue, creating `schema_migrations` transactionally. For an initialized database with both marker and migration journal, use `db:staging:migrate`: it applies only the fixed queue and skips recorded versions. Unknown or mismatched marker hashes still stop initialization; the runner never replaces them or marks migrations as applied without executing them. Both commands refresh runtime DML/sequence grants while preserving no ownership, no schema CREATE, and no migration-journal access; runtime must not have `SUPERUSER`, `BYPASSRLS`, `CREATEDB`, or membership in migration roles. The read-only `db:staging:*` diagnostic and verification commands remain separately guarded. No remote database operation was run in this work.

At runtime staging requires exact `APP_URL`, staging-only PostgreSQL/S3/SMTP variable namespaces, `STAGING_SMTP_SANDBOX=1`, a JSON recipient allowlist, and a Basic Auth gate. Registration is limited to allowed test mailboxes; the mailer refuses other recipients before transport. To accept any valid email for testing, set `STAGING_SMTP_ALLOWED_RECIPIENTS=["*"]`; this wildcard is accepted only when `STAGING_SMTP_HOST=sandbox.smtp.mailtrap.io` and sandbox mode remains enabled. Staging responses carry noindex headers and `/robots.txt` disallows crawling. Run `scripts/check-staging-s3.ps1` for the operator preflight: it performs only `HeadBucket` against `two-photos` to require HTTP 403, never requests production objects, and pins every write to `two-test-integration` after separate panel-rights and write confirmations. A visible `ListBuckets` name is a documented WARN for closed staging, not proof of isolation; the operator must confirm in Timeweb that the staging user has no read/write access to other buckets. Provider-side permissions and the SMTP sandbox still require owner verification in their consoles.

Run `npm.cmd run staging:preflight` for one redacted PASS/FAIL/BLOCKED report. It performs local checks only by default; `TWO_STAGING_PREFLIGHT_DB_READONLY=1` opts into SELECT-only staging PostgreSQL checks for that process. The command never applies migrations, writes to PostgreSQL, or contacts S3/SMTP. Any BLOCKED result requires owner/provider verification before staging deployment.

`database/schema.sql` is the current cumulative schema reference used by development/bootstrap tooling; it is not the staging baseline identity and is not a production migration mechanism. The staging bootstrap file is immutable once published; all later schema changes must be delivered through ordered migration files.

## PostgreSQL integration tests

`npm test` runs unit tests and a real SMTP-protocol test against an in-process loopback sink. PostgreSQL, Timeweb S3, and API-smoke tests are opt-in and are visibly marked skipped unless their exact flags and target guards are configured. The PostgreSQL suite uses only explicitly supplied `TWO_TEST_DB_*` variables; it never falls back to app `DB_*`. It requires an exact `TWO_TEST_DB_ALLOWLIST`, a non-empty `PRODUCTION_DB_TARGETS`, a disposable-database confirmation, a migration login, and a distinct runtime login. On an empty disposable database it applies migrations through the previous release, upgrades only the newer versions, repeats the full queue to verify idempotent skipping, and runs RLS/photo metadata checks as the limited runtime role. The runtime role is checked for no SUPERUSER, BYPASSRLS, table ownership, schema CREATE, migrator membership, or migration-journal SELECT. Use `npm run test:integration:postgres` only against an isolated disposable non-production database.

The S3 suite requires a separate private `two-test-*` bucket, exact `TWO_TEST_S3_ALLOWLIST`, and `TWO_TEST_S3_*` credentials. It writes one generated image under a random key and checks read, replacement, anonymous denial, deletion, and cleanup. It does not read user objects. Run `npm run test:integration:s3` only after confirming the isolated bucket and credentials; the test was not run in this work.

For API smoke checks, start a local app against a disposable test environment, set `TWO_TEST_APP_URL=http://127.0.0.1:<port>` and `TWO_ENABLE_API_SMOKE_TESTS=1`. The checks send unauthenticated requests and verify CSRF/session boundaries without creating accounts. The Playwright suite is `npm run test:e2e`; it builds no services and starts a local Next server with inert loopback DB/SMTP/S3 settings. `TWO_E2E_APP_URL` is restricted to `http://127.0.0.1[:port]`; remote hostnames are rejected. The current E2E suite checks the public/Auth shell, health liveness, horizontal overflow, and browser-context cookie separation on desktop plus Chromium/WebKit mobile emulation. It does not yet execute the full two-user account/product flow.

`npm run test:integration:smtp` exercises Nodemailer over a real local TCP SMTP session and verifies the Russian message body, staging recipient rejection, and transport outage. It does not drive registration/reset routes or Mailpit inbox APIs. No real mail is sent.

`npm run release:gate` runs the full local gate only after explicit disposable PostgreSQL, isolated S3, local API-smoke, and Playwright targets are configured. If anything is missing or ambiguous it exits before starting commands. It never reads `.env.local` itself and never falls back to application DB/S3 values. The checks include tests, E2E, TypeScript, lint, production build, and `git diff --check`.

## Checks

- `npm run build` — Next.js production build
- `npx tsc --noEmit` — TypeScript check
- `npm run lint` — ESLint
- `npm run test:unit` — unit and security tests
- `npm test` — all default tests including loopback SMTP; external-service tests remain explicit opt-in
- `npm run test:e2e:install` — install Playwright Chromium and WebKit binaries
- `npm run test:e2e` — local-only browser smoke on desktop and mobile emulation
- `npm run release:gate` — full gate; blocked unless isolated services and local app are explicitly configured

The default test suite does not connect to PostgreSQL/S3 or deliver email outside its in-process loopback sink. Full end-to-end account/product flows still require a dedicated disposable database, an isolated S3 test bucket, local app/API configuration, and Mailpit-backed registration/verification/reset coverage.

See [docs/staging-timeweb.md](docs/staging-timeweb.md) for the staging deployment sequence, owner actions, and rollback plan. See [docs/operations.md](docs/operations.md) for Timeweb environment setup, private S3 and CORS guidance, health and diagnostics, scheduled workers, deployment checks, and recovery steps. See [docs/notifications.md](docs/notifications.md) for in-app reminders, optional Web Push configuration, worker scheduling, and device opt-in. See [docs/testing.md](docs/testing.md) for disposable integration tests, local E2E and the release gate.
