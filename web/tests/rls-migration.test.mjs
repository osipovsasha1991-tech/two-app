import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const migration = await readFile(new URL("../database/migrations/2026120804_couple_rls.sql", import.meta.url), "utf8");
const capacityMigration = await readFile(new URL("../database/migrations/2026120701_invites_rate_limits.sql", import.meta.url), "utf8");
const schema = await readFile(new URL("../database/schema.sql", import.meta.url), "utf8");
const dbSource = await readFile(new URL("../src/lib/db.ts", import.meta.url), "utf8");
const schemaChecker = await readFile(new URL("../scripts/check-schema.mjs", import.meta.url), "utf8");

test("RLS migration forces row policies on every pair and storage-outbox table", () => {
  for (const table of ["profiles", "couples", "couple_members", "couple_invites", "couple_entries", "couple_photos", "object_storage_deletions"]) {
    assert.match(migration, new RegExp(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`, "u"));
    assert.match(migration, new RegExp(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`, "u"));
  }
  assert.match(migration, /rolsuper OR r\.rolbypassrls/u);
  assert.match(migration, /two_prevent_member_identity_change/u);
  assert.match(capacityMigration, /BEFORE INSERT OR UPDATE OF couple_id ON couple_members/u);
  assert.match(capacityMigration, /ORDER BY id FOR UPDATE/u);
});

test("schema baseline and migration share the same RLS policy definitions", () => {
  const marker = "-- Row-level security for application-facing pair and profile data.";
  assert.ok(schema.includes(marker));
  assert.equal(schema.slice(schema.indexOf(marker) + marker.length).trim(), migration.trim());
});

test("application database pool wraps every checked-out client in a context transaction", () => {
  assert.match(dbSource, /wrapTransactionClient\(client, \(\) => setTransactionContext\(client\)\)/u);
  assert.match(dbSource, /target\.connect\(\)/u);
  assert.match(dbSource, /initializeDatabaseContext\(client, tokenHash\)/u);
});

test("schema checker verifies forced RLS, complete policies, and non-bypass runtime role", () => {
  assert.match(schemaChecker, /relrowsecurity AS enabled, c\.relforcerowsecurity AS forced/u);
  assert.match(schemaChecker, /FROM pg_policies/u);
  assert.match(schemaChecker, /two_storage_deletions_delete/u);
  assert.match(schemaChecker, /two_owner_role_update_context/u);
  assert.match(schemaChecker, /r\.rolsuper OR r\.rolbypassrls/u);
});
