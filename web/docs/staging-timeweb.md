# TWO staging on Timeweb App Platform

This runbook configures a separate test application at `https://stage.only-two.ru`. It must not reuse the production PostgreSQL cluster, S3 bucket, SMTP credentials, or cleanup secret.

## Isolation requirements

| Resource | Staging | Production |
| --- | --- | --- |
| Origin | `https://stage.only-two.ru` | `https://only-two.ru` |
| PostgreSQL | Cluster `two-test`, database `two_stage` | Wise Dunnock; never select it here |
| S3 | Private bucket `two-test-integration` | `two-photos`; never select it here |
| SMTP | Dedicated test sender and credentials | Existing production sender and credentials |
| Cleanup bearer | A new staging-only random secret | Existing production secret |

Use **local variables attached only to the staging application**. Do not select production global variables or upload `.env.local`. Timeweb documents that local variables belong to one application, while global variables can be shared by multiple applications: [App Platform variables](https://timeweb.cloud/docs/apps/variables).

The current working tree contains uncommitted changes. Timeweb deploys a repository revision, not this local working tree. Before deployment, the owner must review and publish an approved revision through the normal release process. Do not enable auto-deploy until that revision has been selected and reviewed.

## App Platform configuration

The Git repository root is `C:\Two`; the Next.js project is in its `web` subdirectory. In App Platform, set the project directory/path to `web`.

Create a **new** application. Select Next.js and enable SSR during creation: the app has server-rendered pages, API routes, PostgreSQL, SMTP, and S3. Timeweb's Next.js guide says SSR switches the app into backend mode and cannot be disabled after creation; if the selection is wrong, a new app is required. Choose Node.js 22 (the installed Next.js requires Node `>=20.9.0`).

Set these commands:

```text
Build: npm run build
Start: npm run start
```

No Dockerfile, Docker Compose file, or Procfile exists in the project. Build and start do not run migrations. `next start` listens on port 3000 by default and honors `PORT` if the platform supplies it; use the application port expected by the panel and do not expose a database or S3 port. Timeweb's Next.js and backend deployment instructions describe SSR mode, startup settings, and the platform proxy: [Next.js deployment](https://timeweb.cloud/docs/apps/deploying-frontend-apps/nextjs), [backend apps](https://timeweb.cloud/docs/apps/deploying-backend-applications).

Set the App Platform health-check path to `/api/health`. It returns only an empty `204`, is `no-store`/`noindex`, and exposes no environment, database, or user information. This exact GET/HEAD path is the only public exception to staging Basic Auth; App Platform requires a 2xx response: [health-check path](https://timeweb.cloud/docs/apps/healthcheck-path).

## Staging environment variables

Add only these runtime variables as local settings on the staging app. Enter secret values directly in Timeweb's protected variable editor; do not add them to source code or this document.

| Variable | Staging setting |
| --- | --- |
| `TWO_DEPLOYMENT_ENV` | `staging` |
| `APP_URL` | `https://stage.only-two.ru` |
| `DB_HOST` | Host provided for the `two-test` cluster |
| `DB_PORT` | `5432` |
| `DB_NAME` | `two_stage` |
| `DB_USER` | Exact staging runtime role; no `SUPERUSER`, `BYPASSRLS`, `CREATEDB`, table ownership, or membership in the migration role |
| `DB_PASSWORD` | Password for that staging role |
| `STAGING_DB_HOST`, `STAGING_DB_PORT`, `STAGING_DB_NAME` | Repeat exact staging DB target; name must be `two_stage` |
| `STAGING_DB_TARGETS` | One JSON `{host,port,database}` entry matching the staging target |
| `PRODUCTION_DB_TARGETS` | Known production targets for fail-closed collision checks |
| `STAGING_DB_SSL` | `verify-full` |
| `STAGING_DB_CA_FILE` | `certs/timeweb-staging-root.crt`; verify the certificate from the staging cluster |
| `STAGING_DB_RUNTIME_ROLE` | Same role name as `DB_USER` |
| `STAGING_DB_MIGRATOR_ROLE` | Separate migration-only role |
| `STAGING_S3_ENDPOINT` | `https://s3.twcstorage.ru` |
| `STAGING_S3_REGION` | `ru-1` |
| `STAGING_S3_BUCKET` | `two-test-integration` (fixed by code) |
| `STAGING_S3_ACCESS_KEY_ID` | Additional S3 user's test-only key |
| `STAGING_S3_SECRET_ACCESS_KEY` | Test-only S3 secret |
| `STAGING_SMTP_HOST`, `STAGING_SMTP_PORT`, `STAGING_SMTP_USER`, `STAGING_SMTP_PASSWORD` | Dedicated SMTP sandbox credentials only |
| `STAGING_SMTP_SANDBOX` | `1`, only after provider sandbox is verified |
| `STAGING_SMTP_ALLOWED_RECIPIENTS` | JSON list of normalized test addresses, or `[*]` only with the Mailtrap Sandbox host below |
| `STAGING_ACCESS_USER`, `STAGING_ACCESS_PASSWORD` | Required Basic Auth gate; password minimum 24 UTF-8 bytes |
| `STORAGE_CLEANUP_SECRET` | New random staging-only value of at least 32 bytes; required by app startup |
| `PORT` | Leave to the platform if it supplies one; otherwise use the port configured for the app (Next.js default: `3000`) |

Copyable value template (replace every `<...>` placeholder from the appropriate Timeweb panel or protected secret store; do not enter these example strings literally):

```dotenv
TWO_DEPLOYMENT_ENV=staging
APP_URL=https://stage.only-two.ru
DB_HOST=<two-test DNS hostname from Timeweb>
DB_PORT=5432
DB_NAME=two_stage
DB_USER=two_stage_runtime
DB_PASSWORD=<two_stage_runtime password>
STAGING_DB_HOST=<same two-test DNS hostname>
STAGING_DB_PORT=5432
STAGING_DB_NAME=two_stage
STAGING_DB_TARGETS=[{"host":"<same two-test DNS hostname>","port":5432,"database":"two_stage"}]
PRODUCTION_DB_TARGETS=[{"host":"<production DB hostname from its panel>","port":5432,"database":"default_db"}]
STAGING_DB_SSL=verify-full
STAGING_DB_CA_FILE=certs/timeweb-staging-root.crt
STAGING_DB_RUNTIME_ROLE=two_stage_runtime
STAGING_DB_MIGRATOR_ROLE=two_stage_migrator
STAGING_S3_ENDPOINT=https://s3.twcstorage.ru
STAGING_S3_REGION=ru-1
STAGING_S3_BUCKET=two-test-integration
STAGING_S3_ACCESS_KEY_ID=<two-stage-storage access key>
STAGING_S3_SECRET_ACCESS_KEY=<two-stage-storage secret key>
STAGING_SMTP_HOST=sandbox.smtp.mailtrap.io
STAGING_SMTP_PORT=465
STAGING_SMTP_USER=<staging sandbox username>
STAGING_SMTP_PASSWORD=<staging sandbox password>
STAGING_SMTP_SANDBOX=1
STAGING_SMTP_ALLOWED_RECIPIENTS=["*"]
STAGING_ACCESS_USER=<staging gate username>
STAGING_ACCESS_PASSWORD=<random value at least 24 UTF-8 bytes>
STORAGE_CLEANUP_SECRET=<independent random value at least 32 bytes>
```

Keep `STAGING_DB_ADMIN_*`, `STAGING_DB_MIGRATOR_PASSWORD`, `STAGING_DB_RUNTIME_PASSWORD`, and one-time operation flags out of App Platform variables. They are entered only in the staging container console for a reviewed operator command. Do not select global variables inherited from the production app.

Do not set generic `SMTP_*` or `S3_*` variables in staging; they are rejected. Do not set `STAGING_DB_ADMIN_PASSWORD`, `STAGING_DB_MIGRATOR_PASSWORD`, `STAGING_DB_RUNTIME_PASSWORD`, `ALLOW_STAGING_DATABASE_OPERATION`, `STAGING_DATABASE_CONFIRM`, S3 preflight confirmations, or integration-test flags in persistent app variables. Admin and migration credentials belong only in the operator's short-lived protected process environment.

`src/lib/db.ts` uses `STAGING_DB_CA_FILE` and certificate validation for staging; `STAGING_DB_SSL=verify-full` is required. The file must be inside tracked `certs/`. Do not disable TLS verification or set `NODE_TLS_REJECT_UNAUTHORIZED=0`.

Do not set a `DATABASE_URL` for staging. The app reads the explicit `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, and `DB_PASSWORD` settings. Keep `NODE_ENV` under the Next.js/Timeweb production runtime; do not set it to `development` to work around origin checks.

Do **not** put any of the following in the staging app's persistent runtime variables:

- `ALLOW_PRODUCTION_MIGRATION_ONCE` or `ALLOW_PRODUCTION_MIGRATIONS`;
- `ONE_TIME_PRODUCTION_DB_*` or `PRODUCTION_MIGRATIONS_DB_*`;
- `TWO_ENABLE_PG_INTEGRATION_TESTS`, `TWO_TEST_DB_*`, `TWO_ENABLE_S3_INTEGRATION_TESTS`, or `TWO_TEST_S3_*`;
- production DB, SMTP, S3, or cleanup credentials.

Leave `TRUST_PROXY_IP_HEADER` unset until the Timeweb edge's handling of `X-Real-IP` has been independently confirmed. IP-specific throttling is optional; the shared and identity protections remain enabled.

### S3 credential boundary and bucket CORS

Never use the primary S3 user/key for staging: Timeweb documents that it has full access to every bucket and shares a key across buckets. Create a dedicated **additional S3 user** in the Timeweb S3 panel with `two-test-integration` = **Read/Write**, `two-photos` = **No access**, and every other bucket = **No access**. Do not grant **Manage**: the app needs object operations, not bucket administration. Timeweb documents that Read/Write includes object read, list, upload, update, and deletion, while No access denies the bucket: [additional S3 users and permission levels](https://timeweb.cloud/docs/s3-storage/manage-storage/additional-users). The owner must verify the saved per-bucket permissions and that staging uses this additional user's credentials. The operator preflight sends only a non-modifying `HeadBucket` request to `two-photos`; it never requests, lists, uploads, downloads, or deletes production objects.

If the staging `HeadBucket` fails, the preflight prints only the HTTP status (or `unavailable`), an allowlisted normalized S3/transport code, and one category (`dns`, `tcp`, `tls`, `timeout`, `authentication`, `authorization`, `signature`, `region`, `endpoint`, or `unknown`). It never prints SDK messages, nested causes, request/response data, signed URLs, or headers. `HeadBucket` is supported by Timeweb and is a no-body request, so the AWS SDK upload checksum middleware does not explain a failure at this stage. The SDK client is pinned to `https://s3.twcstorage.ru`, region/signing region `ru-1`, path-style addressing, and SigV4. AWS SDK for JavaScript v3.729+ adds CRC32 to supported uploads by default; Timeweb's feature list does not specify flexible checksum behavior, so the preflight retains SDK defaults and independently checks the synthetic object's exact bytes and SHA-256 after upload. A 404 or transport failure against `two-photos` is never treated as proof of isolation; only HTTP 403 passes that check.

`ListBuckets` can expose bucket names even when the staging key has no object permissions on those buckets. The operator script therefore requires a separate exact confirmation that the Timeweb panel shows no read/write access for this user on all other buckets. When that confirmation is present, visible names produce `WARN` and do not block closed-staging checks. The warning is not evidence of full object isolation; HTTP 403 from `HeadBucket` on `two-photos` is only a required denial probe, not proof that no objects are accessible. Any synthetic write remains limited to `two-test-integration` and requires its own separate confirmation.

If the account does not expose per-bucket controls for the additional user, or the owner cannot verify the `two-photos` deny rule, stop: use a separate S3 account/project with only the test bucket or another independently permissioned S3 account. Merely setting `S3_BUCKET=two-test-integration` is not isolation.

Keep `two-test-integration` private. Configure bucket CORS with only this origin and upload method:

```text
Allowed origin: https://stage.only-two.ru
Allowed method: POST
Allowed header: Content-Type
```

Do not enable public ACL or public website hosting. Add lifecycle expiry only for the `pending/` prefix (the existing operations guide recommends an initial seven-day window); do not expire `avatars/` or `couples/` objects. The app's CSP already permits the Timeweb S3 endpoint, while browser CORS must be configured on the bucket itself.

## Domain and TLS

1. Create and start the separate staging application first using its temporary technical domain.
2. In that app's **Settings → Domains**, add `stage.only-two.ru`. Do not edit domains attached to the production app. Timeweb documents that attaching a custom domain starts a new deploy.
3. If DNS is managed in Timeweb, use its domain panel to attach the subdomain. For an external DNS provider, add the **A record target shown for this staging app by the Timeweb panel**; do not copy an IP from production or guess one. Remove only conflicting records for the `stage` label, leaving apex and `www` records untouched. Timeweb's domain guide says the panel provides the A-record target for an external domain: [custom domains](https://timeweb.cloud/docs/apps/domain).
4. Wait for DNS to resolve to the staging app. Timeweb says it issues and renews a Let's Encrypt certificate automatically after domain binding. Confirm the certificate is active and both HTTP-to-HTTPS behavior and `https://stage.only-two.ru` work before inviting testers.

Do not add `https://only-two.ru` or `https://www.only-two.ru` as staging origins, SMTP links, CORS origins, or redirect targets. With `NODE_ENV=production`, `getTrustedOrigins()` accepts only `APP_URL`, except the fixed apex/www pair when the configured origin is one of those production domains. The staging origin therefore trusts only itself. Session cookies are `HttpOnly`, `SameSite=Lax`, `Secure` in production, and have no cross-subdomain `Domain` attribute. Every staging request, including APIs and static resources, is also behind the staging Basic Auth gate; all responses are no-store and noindex. This gate does not replace account sessions, CSRF, or RLS.

## PostgreSQL: three separate purposes

Use three databases/resources with separate credentials and allowlists. A database name alone is not an isolation boundary if it is in the production cluster.

| Purpose | Target | Data policy | Runner |
| --- | --- | --- | --- |
| Disposable integration tests | Existing `two-test/default_db` | Test fixtures only; the integration test bootstraps an empty DB, applies the migration queue, writes test users/pairs/outbox rows and cleans up. Never point it at staging or production. | `npm run test:integration:postgres` only with the explicit disposable confirmation and exact allowlist. |
| Staging app | New `two-test/two_stage` | Persistent staging-only accounts and photos; never run destructive integration tests against it. | App runtime uses its restricted runtime role. Apply reviewed schema/migrations as a separate operator action. |
| Production app | Wise Dunnock / production DB | Real user data. No staging or integration command may target it. | Production release process only; no staging credentials or flags. |

The successful test run and its `schema_migrations` history in `default_db` are useful evidence and must be retained. Do not rename, empty, recreate, or repurpose that database to make staging. Provision `two_stage` as a new database in the existing `two-test` cluster only after the owner confirms the cluster supports another database and has quota/capacity in the Timeweb panel. PostgreSQL supports multiple databases in a cluster, but this audit did not inspect the Timeweb account or cluster limits, so availability is unconfirmed.

Creating a PostgreSQL database requires a superuser or the special `CREATEDB` privilege; creating it for another owner requires appropriate role authority. Use the Timeweb database panel or a tightly controlled administrator for provisioning, not the application role. See [PostgreSQL CREATE DATABASE requirements](https://www.postgresql.org/docs/current/sql-createdatabase.html).

Use separate staging roles:

- **Provisioning administrator:** used only by the owner/provider to create `two_stage`, enable required extensions if needed, and create/grant roles. Never put its credentials in the app.
- **Migration role:** used only for the explicit, reviewed staging bootstrap and migrations. It needs the schema/table/function privileges required by those scripts. Never grant it `SUPERUSER` or `BYPASSRLS`; migration `2026120804_couple_rls.sql` deliberately rejects roles with either property. Keep its credentials out of the running app.
- **Runtime role:** only `CONNECT`/schema usage and the table/sequence/function privileges needed by the app. It must not own app tables or policies, must not have `CREATEDB`, `CREATEROLE`, `SUPERUSER`, or `BYPASSRLS`, and must not be able to `SET ROLE` to the migration/admin role. Superuser and `BYPASSRLS` can bypass row policies; an owner can alter policies even with `FORCE ROW LEVEL SECURITY`, so app runtime must not own tables.

The app pool uses the restricted runtime role. `db:staging:init` connects to the explicitly configured staging database with separate administrator and migration-role credentials, uses the frozen `database/baselines/20261208_staging_initial.sql` baseline, stores its normalized digest marker, runs migrations sequentially, and grants the runtime role required DML/sequence privileges without ownership or schema CREATE. On an empty schema it applies the frozen bootstrap; on a baseline-only schema it verifies the marker and skips bootstrap SQL. Every migration is transactional and journaled; retries resume from unrecorded versions. The runner shares the standard advisory lock and fails closed on identity/permission errors. The test bootstrap and disposable integration runner are never used for staging.

### Guarded staging database commands

Operator processes must set the staging target, exact `STAGING_DB_TARGETS`, known `PRODUCTION_DB_TARGETS`, `STAGING_DB_SSL=verify-full`, and CA path. Every command requires ephemeral `ALLOW_STAGING_DATABASE_OPERATION=1` plus `STAGING_DATABASE_CONFIRM=I_UNDERSTAND_THIS_IS_STAGING_ONLY`. These flags and admin/migration credentials do not belong in `.env.local` or Timeweb runtime variables. Scripts do not load dotenv files, accept no database name or SQL through CLI arguments, and suppress database/connection details from output.

Only after verifying the exact `two-test/two_stage` target and production denylist in the panel, run the read-only checks:

```powershell
npm.cmd run db:staging:connection
npm.cmd run db:staging:diagnose
npm.cmd run db:staging:permissions
npm.cmd run db:staging:state
```

Run one migration command only after reviewing the state: `npm.cmd run db:staging:init` for either a verified-empty database or a verified baseline-only database with the frozen marker but no journal; use `npm.cmd run db:staging:migrate` only when both the marker and migration journal already exist. Never run both consecutively as a routine release step.

`connection` verifies identity and `SELECT 1`. `diagnose` reports PASS/FAIL/SKIPPED for configuration/guard, DNS, TCP, PostgreSQL SSLRequest response, TLS CA and hostname verification, PostgreSQL runtime authentication, and a read-only identity/`SELECT 1` transaction. It uses the same fixed staging target allowlist and production denylist. `permissions` verifies both roles are non-bypass/non-CREATEDB, runtime owns no tables and has no role memberships, and the migrator owns the public application tables; it also checks that runtime cannot create schema objects or assume the migration role. `state` classifies the public schema and, when the journal exists, returns registered, pending, and unknown migration versions using only catalog/data SELECTs; `init` uses the frozen `database/baselines/20261208_staging_initial.sql` baseline, verifies its SHA-256 marker, skips the baseline when that marker already exists, and applies the fixed queue. It supports a known baseline-only database with no journal, creating the journal as part of the first migration transaction. `migrate` applies the fixed queue only when the marker and migration journal both exist. The evolving `database/schema.sql` is not compared with or substituted for the immutable staging baseline. An unknown marker hash still stops initialization. `schema` checks required tables/columns and role safety; `rls` checks `ENABLE/FORCE ROW LEVEL SECURITY` on all protected application tables, including notification tables, expected policies, the member-limit trigger and role separation. All diagnostic/check modes use SELECT/catalog reads only and do not write. Owner must provision roles with these exact properties in Timeweb first. Never run these commands against `default_db` or production.

For the first remote checks, use the interactive `scripts/check-staging-postgres-readonly.ps1` operator script. From `C:\Two\web`, launch exactly:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\Two\web\scripts\check-staging-postgres-readonly.ps1
```

`ExecutionPolicy Bypass` applies only to that child PowerShell process. The script asks for both exact DNS hostnames from the Timeweb panels, resolves them locally, and requires the staging name to resolve only to `109.73.199.107` and the production name only to `104.171.139.181`. It never uses an IP as the PostgreSQL connection host: TLS remains `verify-full` against the staging DNS name and the specified CA. It puts the single staging DNS target in the app allowlist and both production DNS/IP targets in the denylist, then requires explicit typed confirmations for the staging target and for matching production to the live app configuration. It prompts for the `two_stage_runtime` password with `Read-Host -AsSecureString`; the secret is passed only through process environment to the child npm/node checks, is not written to a file, and the script restores any prior process values and clears its temporary password buffer in `finally`.

The operator script runs only `db:staging:diagnose`, `db:staging:permissions`, and `db:staging:state`, in that order. It stops on the first failure. These commands use a read-only transaction and issue SELECTs/catalog reads only. The diagnostic opens a staging TCP/TLS connection and a PostgreSQL runtime connection to identify the failing stage. The script does not read `.env.local`, connect to production, use `default_db`, contact S3/SMTP, or run `init`, schema changes, or migrations. DNS lookup and exact-name prompts are prechecks, not a database connection. If Timeweb shows multiple or changed addresses (including IPv6), stop and reconcile them with the cluster panel before changing any code or guard.

Staging CLI failures use fixed categories such as `CONFIGURATION`, `STAGING_GUARD`, `DNS`, `TCP_TIMEOUT`, `CONNECTION_REFUSED`, `TLS_HANDSHAKE`, `TLS_CA`, `TLS_NAME`, `AUTHENTICATION`, `DATABASE_MISSING`, and `PERMISSIONS`. Only allowlisted error codes are shown; raw exception messages, stack traces, hostnames, usernames, passwords, and connection strings are suppressed.

Run the unified local preflight with `npm.cmd run staging:preflight`. It prints only PASS/FAIL/BLOCKED and missing variable names; it does not print setting values, connect to SMTP/S3, or change data. With the optional read-only flag, it distinguishes an empty public schema, a baseline without a migration journal, an initialized database, and inconsistent state; it also checks ownership/role properties and reports migration versions. Enable this check only after the owner confirms the exact staging target and provides staging runtime credentials, using `$env:TWO_STAGING_PREFLIGHT_DB_READONLY = '1'` for that process. The connection uses TLS verification, PostgreSQL `default_transaction_read_only=on`, and a read-only transaction; it never initializes or migrates. Remove the flag after the check. S3 bucket permissions and SMTP sandbox remain BLOCKED until confirmed in their provider consoles; a local flag cannot establish provider-side isolation.

PowerShell usage (the staging variables and credentials must already be loaded into this shell from the owner's protected secret store; never load production `.env.local`):

```powershell
npm.cmd run staging:preflight

# Only after confirming this is the exact staging target; read-only queries only.
try {
  $env:TWO_STAGING_PREFLIGHT_DB_READONLY = '1'
  npm.cmd run staging:preflight
  if ($LASTEXITCODE -ne 0) { throw 'Staging preflight reported FAIL or BLOCKED.' }
}
finally {
  Remove-Item Env:TWO_STAGING_PREFLIGHT_DB_READONLY -ErrorAction SilentlyContinue
}
```

The initializer is a distinct, potentially schema-changing action. For an empty `two_stage`, it installs the frozen staging bootstrap and applies migrations. For a database that already has the marker but lacks `schema_migrations`, it verifies that the marker matches the frozen `20261208` bootstrap, leaves the existing schema/data in place, skips bootstrap SQL, and resumes the ordered migration queue. It refuses non-empty schemas without that verified marker and refuses any unknown/mismatched marker. After read-only connection/role checks and owner approval, set `ALLOW_STAGING_DATABASE_OPERATION=1` and `STAGING_DATABASE_CONFIRM=I_UNDERSTAND_THIS_IS_STAGING_ONLY` only in the current PowerShell process, run `npm.cmd run db:staging:init`, then remove both variables in a `finally` block. `database/schema.sql` can evolve independently; it is not the historical baseline digest. Do not use `db:staging:migrate` until the migration journal exists.

Exact command form after that separate owner confirmation (credentials must already be in this shell through a protected secret source; this task did not run it):

```powershell
try {
  $env:ALLOW_STAGING_DATABASE_OPERATION = '1'
  $env:STAGING_DATABASE_CONFIRM = 'I_UNDERSTAND_THIS_IS_STAGING_ONLY'
  npm.cmd run db:staging:init
  if ($LASTEXITCODE -ne 0) { throw 'Staging initialization failed.' }
}
finally {
  Remove-Item Env:ALLOW_STAGING_DATABASE_OPERATION -ErrorAction SilentlyContinue
  Remove-Item Env:STAGING_DATABASE_CONFIRM -ErrorAction SilentlyContinue
}
```

For `two_stage` with both a valid marker and an existing journal, use the queue-only command from the reviewed staging release. It requires the migration-role password in the temporary operator environment, validates the baseline marker and ledger, takes the shared advisory lock, applies each unrecorded SQL file transactionally in name order, and refreshes runtime grants. It never executes either baseline SQL file:

```sh
set +x
set -eu
read -r -s -p 'Staging migration-role password: ' STAGING_DB_MIGRATOR_PASSWORD; printf '\n'
export STAGING_DB_MIGRATOR_ROLE=two_stage_migrator
export STAGING_DB_RUNTIME_ROLE=two_stage_runtime
export ALLOW_STAGING_DATABASE_OPERATION=1
export STAGING_DATABASE_CONFIRM=I_UNDERSTAND_THIS_IS_STAGING_ONLY
trap 'unset STAGING_DB_MIGRATOR_PASSWORD ALLOW_STAGING_DATABASE_OPERATION STAGING_DATABASE_CONFIRM' EXIT
npm run db:staging:migrate
npm run db:staging:schema
npm run db:staging:rls
```

The command skips versions already recorded and stops at the first migration error. If the marker, journal, migration role, SSL target, or production separation check fails, stop and inspect the redacted diagnostic; do not switch to `db:migrate` or `db:staging:init` as a workaround.

The app's RLS context is transaction-local. Keep each request's authenticated user/couple context in its transaction and never reuse a connection with session-level authorization state. Runtime must not have RLS-bypass attributes or table ownership. Confirm these properties on the new DB with the two-user/two-couple integration suite against a separate disposable test target before relying on staging isolation.

### Read-only checks from the Timeweb staging container

Use the staging application's **Console** after deploying the reviewed `staging` branch; App Platform exposes a console for backend containers. Run commands from the directory containing this app's `package.json`. The following shell block uses the deployed runtime role/password only for the current console process, stops at the first failure, and performs read-only checks:

```sh
set +x
set -eu
export STAGING_DB_RUNTIME_ROLE="${STAGING_DB_RUNTIME_ROLE:-${DB_USER:?DB_USER is missing}}"
export STAGING_DB_RUNTIME_PASSWORD="${DB_PASSWORD:?DB_PASSWORD is missing}"
export ALLOW_STAGING_DATABASE_OPERATION=1
export STAGING_DATABASE_CONFIRM=I_UNDERSTAND_THIS_IS_STAGING_ONLY
trap 'unset STAGING_DB_RUNTIME_PASSWORD ALLOW_STAGING_DATABASE_OPERATION STAGING_DATABASE_CONFIRM' EXIT
npm run db:staging:diagnose
npm run db:staging:connection
npm run db:staging:permissions
npm run db:staging:state
```

The diagnostic should pass PostgreSQL SSLRequest, verify-full TLS, runtime authentication, and read-only identity checks from the Timeweb network. If it fails, stop and retain only the redacted stage result. Run initialization only for an empty database or a baseline-only database with the known frozen marker, after owner approval. For the latter, `init` verifies the marker hash before skipping bootstrap SQL; it refuses any unknown marker.

### One-time initialization from the Timeweb staging container

Only after the read-only checks pass and the operator confirms the exact empty `two_stage`, the following interactive block asks for the admin and migration passwords without echoing them. It applies the schema baseline and ordered migration queue. It is not part of build or start; it must be run manually once:

Before initialization, enable `pgcrypto` specifically for `two_stage` in Timeweb DBaaS → cluster `two-test` → **Configuration** → **Extensions**. The baseline uses `gen_random_uuid()` and retains `CREATE EXTENSION IF NOT EXISTS pgcrypto`; the migration role has database `CREATE`, but it is not a superuser. Timeweb manages the available extensions through that panel. The initializer does not change ownership of `public`: it grants the migrator `USAGE, CREATE`, then the migrator creates its private metadata schema itself. Runtime receives only `USAGE` on `public` and no `CREATE`.

If an older initializer reports `42501`, first run this read-only query in the Timeweb SQL console connected to **two_stage** as `gen_user`. It returns only database/role identity, booleans, schema owner name, and extension presence:

```sql
SELECT
  current_database() AS database_name,
  current_user AS executing_role,
  (SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname = current_database()) = current_user AS admin_owns_database,
  has_database_privilege(current_user, current_database(), 'CREATE') AS admin_can_create_in_database,
  has_database_privilege('two_stage_migrator', current_database(), 'CREATE') AS migrator_can_create_in_database,
  has_schema_privilege('two_stage_migrator', 'public', 'CREATE') AS migrator_can_create_in_public,
  has_schema_privilege('two_stage_runtime', 'public', 'CREATE') AS runtime_can_create_in_public,
  (SELECT pg_get_userbyid(nspowner) FROM pg_namespace WHERE nspname = 'public') AS public_schema_owner,
  EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pgcrypto') AS pgcrypto_installed;
```

The expected target is `two_stage`; `migrator_can_create_in_database` and `migrator_can_create_in_public` must be true; `runtime_can_create_in_public` must be false; `pgcrypto_installed` must be true. `admin_owns_database` helps determine whether `gen_user` can perform the setup grants. If pgcrypto is absent, enable it in the Timeweb panel, not by granting superuser privileges. If permissions need correction, use the Timeweb per-database permission UI, or—only as the database owner on `two_stage`—run these narrowly scoped grants:

```sql
GRANT CONNECT ON DATABASE two_stage TO two_stage_migrator, two_stage_runtime;
GRANT USAGE, CREATE ON SCHEMA public TO two_stage_migrator;
GRANT USAGE ON SCHEMA public TO two_stage_runtime;
REVOKE CREATE ON SCHEMA public FROM PUBLIC, two_stage_runtime;
```

Do not grant `CREATE` on `public` to the runtime role. The current CLI prints a safe operation label for 42501 failures; do not infer that the runtime role caused an error during admin initialization.

```sh
set +x
set -eu
read -r -s -p 'Staging database admin password: ' STAGING_DB_ADMIN_PASSWORD; printf '\n'
read -r -s -p 'Staging migration-role password: ' STAGING_DB_MIGRATOR_PASSWORD; printf '\n'
export STAGING_DB_ADMIN_USER=gen_user
export STAGING_DB_MIGRATOR_ROLE=two_stage_migrator
export STAGING_DB_RUNTIME_ROLE=two_stage_runtime
export STAGING_DB_RUNTIME_PASSWORD="${DB_PASSWORD:?DB_PASSWORD is missing}"
export ALLOW_STAGING_DATABASE_OPERATION=1
export STAGING_DATABASE_CONFIRM=I_UNDERSTAND_THIS_IS_STAGING_ONLY
trap 'unset STAGING_DB_ADMIN_PASSWORD STAGING_DB_MIGRATOR_PASSWORD STAGING_DB_RUNTIME_PASSWORD ALLOW_STAGING_DATABASE_OPERATION STAGING_DATABASE_CONFIRM' EXIT
npm run db:staging:init
npm run db:staging:schema
npm run db:staging:rls
```

If the read-only state is not empty, do not run this block. It refuses to overwrite a non-empty unmarked schema. The command operates only on the fixed `two_stage` target and reports a fixed diagnostic if Timeweb denies a required privilege.

Before enabling cleanup scheduling, confirm `object_storage_deletions` exists on `two_stage`, private staging S3 settings work, and the staging-only `STORAGE_CLEANUP_SECRET` is present. Schedule only `POST https://stage.only-two.ru/api/internal/storage-cleanup` with an empty body and `Authorization: Bearer <staging secret>`. The staging proxy permits this exact path/method only when the bearer matches; all other routes still require Basic Auth. Do not put the bearer in a URL, command-line argument, ordinary log, or production scheduler entry. Do not copy a production scheduler entry.

## Staging validation checklist

### Startup and isolation

- Confirm the deployment revision is the reviewed revision and the app has no production variables selected.
- Confirm `/api/health` returns an empty `204` to the platform health checker. Inspect startup logs for errors without copying secrets into tickets.
- Confirm the app's public origin, email links, invite links, and redirects use only `https://stage.only-two.ru`.
- Confirm the staging DB target is `two-test/two_stage`; confirm its migration ledger without applying migrations unless the owner separately approves a staging-only migration operation.
- Confirm the staging S3 key cannot access `two-photos` and that the bucket is private.

### User flows

- Register with a controlled test mailbox; receive and follow the verification email.
- Sign in and sign out; verify the cookie is secure and scoped to the staging host.
- Create a pair, create an invite code/link, register or sign in as the second test user, accept it, and verify a third membership is rejected.
- Add, edit, complete, and delete an entry; verify a user from another pair cannot read or modify it.
- Upload a valid image, view it as both pair members, reject invalid/oversized content, replace/delete it, and verify cleanup retries stay in the staging outbox.
- Trigger password reset only to the controlled test mailbox and verify the link remains on the staging origin.

### PWA on physical devices

- iPhone/iPad: open the HTTPS staging site in Safari, use **Share → Add to Home Screen**, launch it standalone and in Safari, and sign in with a test account.
- Android: open in Chrome, install from the browser prompt/menu, launch standalone and sign in.
- On both devices, check that Cache Storage contains only public assets, manifest/icon, `offline.html` and the public `/offline-shopping` shell, with no `/api/` responses, private pages or photos. A staging challenge may prevent anonymous preloading of the shell. Keep authentication in place and verify offline shopping on an isolated HTTPS build using the [device checklist](operations.md).
- Publish a later staging revision and verify the update prompt appears, activation happens only after tapping **Update**, then sign out and confirm no prior user's data is displayed.

## SMTP isolation

Registration, verification resend, password reset, and other mail flows can address user-supplied email. In staging, the app uses only `STAGING_SMTP_*`; generic `SMTP_*` settings cause startup refusal. Registration checks the allowlist before writing a user, and the mailer checks it again immediately before transport. A normal recipient list restricts registration and delivery to those addresses. The special value `STAGING_SMTP_ALLOWED_RECIPIENTS=["*"]` permits any syntactically valid email only when `STAGING_SMTP_HOST=sandbox.smtp.mailtrap.io` and `STAGING_SMTP_SANDBOX=1`; the wildcard is rejected with any other SMTP host and cannot be combined with individual addresses. The public route set is additionally protected by the staging Basic Auth gate.

Use a staging-only Mailtrap Sandbox account and sender identity, never production SMTP credentials. `STAGING_SMTP_SANDBOX=1` is an explicit operator attestation, not provider proof. Confirm in Mailtrap that the account is a sandbox/test sink; if not, do not enable the wildcard or open staging registration. Confirm sending limits, TLS/port requirements, verified sender/domain, and that generated links resolve to `APP_URL=https://stage.only-two.ru`.

## Git release workflow

The working tree has substantial pre-existing uncommitted changes across application code, schema, migrations, tests, scripts, assets and docs. Branch metadata is `main`; a remote named `origin` is configured. The remote URL is intentionally omitted because URLs can contain credentials. Timeweb's repository-based deployment will not include uncommitted local changes.

Before publishing:

1. Review the complete diff, including untracked files; decide which existing changes belong in this staging release. Do not discard unrelated work.
2. Ensure `.env.local`, credentials, private keys, backups and production configuration are absent from the selected release. Do not include private keys; the public CA certificate used by DB TLS is not a credential.
3. Run automated checks and, against a separate disposable database and test S3 bucket, relevant integration checks. Record the reviewed revision and migration versions.
4. Select a reviewed staging release revision through the normal approval process; do not deploy from `main` merely because it is the current local branch.
5. Push/deploy only after owner review; leave production app/resources/variables untouched. Keep auto-deploy disabled until the first staging smoke check passes.

Codex can automate repeatable local tests, static checks, documentation and narrowly scoped staging-only scripts after authorization. The owner must approve release contents and handle cloud account, role, bucket, SMTP, DNS/TLS and deployment actions in Timeweb.

## First staging deployment sequence

1. Verify `two-test` cluster capacity and provision a new empty `two_stage`; retain `default_db` and its successful test ledger unchanged.
2. In the Timeweb DB panel, create separate login roles for provisioning, migrations and runtime; set no `SUPERUSER`, `BYPASSRLS`, `CREATEDB` or `CREATEROLE` for the migration/runtime roles, and do not grant runtime membership/ownership. Obtain the provider CA file.
3. Configure the short-lived local operator environment to the exact `two-test/two_stage` target, allowlist it, set `verify-full` and its CA, then run `db:staging:diagnose` and `db:staging:permissions`. Stop if either check fails.
4. Run `db:staging:init` from the reviewed staging revision. It bootstraps an empty schema or resumes a baseline-only database only when the marker matches the frozen `20261208` baseline, applies migrations in order, and grants runtime access without table ownership. Then run `db:staging:schema` and `db:staging:rls`.
5. Create/use the private `two-test-integration` bucket and a dedicated additional S3 user with Read/Write only on that bucket, No access to `two-photos` and all other buckets. Verify those rights in the panel; the operator script's only production-bucket request is a non-modifying `HeadBucket` denial probe.
6. Configure a staging SMTP sandbox/recipient restriction and the non-empty allowed mailbox JSON. Verify the provider cannot deliver to arbitrary external addresses. Set staging-only app variables; omit generic `SMTP_*`/`S3_*`, migration credentials, operation flags and integration flags.
7. Run `powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\Two\web\scripts\check-staging-s3.ps1`. Confirm in the Timeweb panel that `two-stage-storage` has no read/write access to every other bucket, including `two-photos`; then enter the endpoint, region and dedicated credentials. Staging `HeadBucket` must succeed and `two-photos` `HeadBucket` must return HTTP 403; network errors and 404 fail. If `ListBuckets` exposes names, it reports WARN after the panel confirmation and does not block the closed-staging synthetic roundtrip. HTTP 403 does not prove full object isolation. A separate exact confirmation is still required before upload/read/delete of one unique object in `two-test-integration`. No object operation is sent to `two-photos`; keys are not printed and process variables are restored in `finally`.
8. Publish the approved revision. Create a new Timeweb app under project path `web`, select Next.js SSR, set build/start and health-check settings, and deploy to its temporary technical domain first.
9. Confirm startup and health check, then bind `stage.only-two.ru`, configure DNS using the target shown in the panel, wait for TLS, and verify generated links/origins stay on staging.
10. Run smoke tests with owner-controlled accounts/mailboxes and staging-only photos. Verify the app runtime role has no RLS bypass, SMTP recipient restriction works, S3 staging credentials are bucket-scoped in the panel, and cleanup jobs point only at staging.
11. Perform iOS/Android PWA checklist. Keep staging limited until all isolation and user-flow checks pass.

## Rollback plan

Rollback is staging-only. If health checks or isolation tests fail, disable staging traffic/registration and pause its cleanup schedule; do not touch production. Re-deploy the last reviewed staging revision or detach the staging domain while diagnosing. Preserve `two_stage` and its migration journal for investigation; do not drop/recreate the database as an automatic rollback. If a reviewed migration needs reversal, prepare a forward corrective migration after assessing staged data and backups; never assume schema rollback is data-safe. Rotate only staging SMTP, S3, DB, and cleanup credentials if exposure is suspected, then update only the staging app. Verify production app, production DB, and `two-photos` remain unchanged.

## Deferred security tasks

- `ListBuckets` visibility of non-staging bucket names is WARN-only for closed staging after the operator verifies in Timeweb that `two-stage-storage` has no read/write permissions on any other bucket. Keep the bucket-name visibility limitation on the security backlog; do not interpret a production `HeadBucket` 403 as proof of full object isolation. Reassess before any wider access or production release.

## Owner prerequisites before staging deployment

1. Publish the reviewed working-tree changes through the normal release process; they are not available to a repository-based Timeweb deploy yet.
2. Confirm cluster capacity and create a separate `two_stage`, without altering tested `default_db`.
3. Provision separate database roles through the Timeweb panel and confirm required attributes; run the new staging connection/permission checks before initialization.
4. Run `db:staging:init`, then `db:staging:schema` and `db:staging:rls` against `two_stage` only; keep admin/migration credentials outside the app.
5. Create the S3 additional user and verify bucket rights: `two-test-integration` Read/Write, `two-photos` No access, all other buckets No access. Configure CORS/lifecycle as above.
6. Confirm staging SMTP sandbox or recipient allowlist prevents mail to arbitrary real users.
7. Confirm migration state and test bucket CORS/lifecycle settings; run S3 preflight only against the test bucket.
8. Approve and publish the reviewed Git revision, configure only the new staging app, add staging domain/DNS/TLS, and complete the web and physical-device checklist.

No production resource, Timeweb setting, database, or bucket was changed while preparing this runbook. This document does not establish that the account has `two_stage` capacity, per-bucket S3 controls are enabled for this account, or SMTP recipient confinement is configured.
