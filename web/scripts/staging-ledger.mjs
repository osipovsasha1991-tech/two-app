import { classifyStagingDatabaseState, compareMigrationLedger } from "./staging-preflight-core.mjs";

export const STAGING_BASELINE_SHA256 = "7b9dc1ff4248c093ee8b02c9ab8434ed286fec92686466b66770c5002c12f486";

// information_schema omits relations without grants. OID checks also work without schema USAGE.
const catalogSql = `
  SELECT
    EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
            WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','S','f','c'))
    OR EXISTS (SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public')
    OR EXISTS (SELECT 1 FROM pg_catalog.pg_type t JOIN pg_catalog.pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname='public')
      AS has_public_objects,
    EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname IN ('two_staging_meta','messaging')) AS has_aux_schema,
    (SELECT pg_catalog.jsonb_object_agg(n.nspname, pg_catalog.jsonb_build_object(
      'kind', c.relkind, 'owned', pg_catalog.pg_get_userbyid(c.relowner)=$1,
      'readable', pg_catalog.has_schema_privilege(n.oid,'USAGE') AND pg_catalog.has_table_privilege(c.oid,'SELECT'),
      'filtered', c.relrowsecurity OR c.relforcerowsecurity))
     FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
     WHERE (n.nspname,c.relname) IN (('public','schema_migrations'),('two_staging_meta','baseline_install'))) AS objects`;

// The caller holds a repeatable-read, read-only snapshot. Never change roles to get a better answer.
export async function inspectStagingLedger(client, target, role, versions, migrator) {
  const identity = await client.query(`SELECT current_database() AS database, current_user AS role,
      session_user AS login, current_setting('transaction_read_only') AS read_only, 1 AS one`);
  const row = identity.rows[0];
  if (!role || !migrator || !target.database || row?.database !== target.database || row.role !== role ||
      row.login !== role || row.one !== 1 || row.read_only !== "on") {
    throw Object.assign(new Error("Staging read-only identity check failed."), { safeDiagnosticCategory: "IDENTITY" });
  }
  const state = {
    database: target.database, connected: true, runtimeRoleVerified: role !== migrator,
    publicSchemaHasObjects: null, baselineMarkerExists: null, migrationJournalExists: null,
    schemaState: "indeterminate", canInitialize: false, migrationLedgerReadable: null,
    versionsKnown: false, baselineVerified: false,
  };
  const stop = migrationLedgerStatus => ({ ...state, migrationLedgerStatus });
  try {
    const { rows } = await client.query(catalogSql, [migrator]);
    const catalog = rows[0];
    if (rows.length !== 1 || typeof catalog?.has_public_objects !== "boolean" ||
        typeof catalog.has_aux_schema !== "boolean" || catalog.objects === undefined) return stop("catalog-incomplete");
    const journal = catalog.objects?.public;
    const marker = catalog.objects?.two_staging_meta;
    const isTable = item => ["r", "p"].includes(item?.kind);
    state.publicSchemaHasObjects = catalog.has_public_objects;
    state.migrationJournalExists = isTable(journal);
    state.baselineMarkerExists = isTable(marker);
    if ((journal && !isTable(journal)) || (marker && !isTable(marker))) return stop("wrong-object-type");
    if ([journal, marker].some(item => item && item.owned !== true)) return stop("owner-mismatch");
    const classification = classifyStagingDatabaseState({
      hasPublicObjects: state.publicSchemaHasObjects, hasJournal: !!journal, hasBaselineMarker: !!marker,
    });
    if (classification.kind === "empty" && catalog.has_aux_schema) return stop("unexpected-schema");
    state.schemaState = classification.kind;
    if (classification.canInitialize) return { ...stop("empty"), canInitialize: true };
    if (!journal) return stop("journal-missing");
    state.migrationLedgerReadable = journal.readable;
    if (!marker || classification.kind !== "initialized") return stop("inconsistent");
    if (journal.filtered !== false || marker.filtered !== false) return stop("possibly-filtered");
    if (journal.readable !== true) return stop("access-denied");
    if (marker.readable !== true) return stop("marker-unreadable");
    const baseline = await client.query("SELECT id, schema_sha256 FROM two_staging_meta.baseline_install LIMIT 2");
    if (baseline.rowCount !== 1 || baseline.rows[0]?.id !== 1 || baseline.rows[0].schema_sha256 !== STAGING_BASELINE_SHA256) {
      return stop("invalid-marker");
    }
    state.baselineVerified = true;
    const result = await client.query('SELECT version, count(*) OVER ()::int AS total FROM public.schema_migrations ORDER BY version COLLATE "C" LIMIT 501');
    if (!result.rowCount || result.rowCount > 500 || result.rows.length !== result.rowCount ||
        result.rows.some(item => item.total !== result.rowCount)) return stop("incomplete");
    const ledger = compareMigrationLedger(versions, result.rows.map(item => item.version));
    return {
      ...stop(ledger.consistent ? "current" : ledger.prefix ? "pending" : "divergent"),
      versionsKnown: true, migrationLedgerConsistent: ledger.consistent,
      registeredMigrationVersions: ledger.registered, unknownMigrationVersions: ledger.unknown,
      ...(ledger.prefix ? { pendingMigrationVersions: ledger.pending } : {}),
    };
  } catch {
    return stop("inspection-error");
  }
}
