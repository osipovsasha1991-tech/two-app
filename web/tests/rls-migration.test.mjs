import assert from "node:assert/strict";
import { albumOverviewSQL } from "../src/lib/photo-overview.mjs";
import { readFile } from "node:fs/promises";
import test from "node:test";

const migration = await readFile(new URL("../database/migrations/2026120804_couple_rls.sql", import.meta.url), "utf8");
const profileCalendarMigration = await readFile(new URL("../database/migrations/2026120901_profile_calendar_wishlist.sql", import.meta.url), "utf8");
const calendarOccurrenceMigration = await readFile(new URL("../database/migrations/2026120902_calendar_event_occurrences.sql", import.meta.url), "utf8");
const albumMigration = await readFile(new URL("../database/migrations/2026120904_couple_albums.sql", import.meta.url), "utf8");
const wishlistImageMigration = await readFile(new URL("../database/migrations/2026120905_wishlist_images.sql", import.meta.url), "utf8");
const calendarTimeZoneMigration = await readFile(new URL("../database/migrations/2026120908_calendar_time_zones.sql", import.meta.url), "utf8");
const collectionDetailsMigration = await readFile(new URL("../database/migrations/2026120909_collection_details.sql", import.meta.url), "utf8");
const tripAlbumMigration = await readFile(new URL("../database/migrations/2026120910_trip_album_links.sql", import.meta.url), "utf8");
const calendarOverrideMigration = await readFile(new URL("../database/migrations/2026120912_calendar_occurrence_overrides.sql", import.meta.url), "utf8");
const coupleCoverMigration = await readFile(new URL("../database/migrations/2026120913_couple_cover_photo.sql", import.meta.url), "utf8");
const photoAlbumCompatMigration = await readFile(new URL("../database/migrations/2026120919_photo_album_legacy_write_compat.sql", import.meta.url), "utf8");
const capacityMigration = await readFile(new URL("../database/migrations/2026120701_invites_rate_limits.sql", import.meta.url), "utf8");
const schema = await readFile(new URL("../database/schema.sql", import.meta.url), "utf8");
const dbSource = await readFile(new URL("../src/lib/db.ts", import.meta.url), "utf8");
const schemaChecker = await readFile(new URL("../scripts/check-schema.mjs", import.meta.url), "utf8");
const albumApi = await readFile(new URL("../src/app/api/couples/albums/route.ts", import.meta.url), "utf8");
const photoApi = await readFile(new URL("../src/app/api/couples/photos/route.ts", import.meta.url), "utf8");
const photoUi = await readFile(new URL("../src/app/space/couple-photos.tsx", import.meta.url), "utf8");
const wishlistImageApi = await readFile(new URL("../src/app/api/profile/wishlist/image/route.ts", import.meta.url), "utf8");
const wishlistApi = await readFile(new URL("../src/app/api/profile/wishlist/route.ts", import.meta.url), "utf8");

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
  for (const table of ["profiles", "couples", "couple_members", "couple_invites", "couple_entries", "couple_photos", "object_storage_deletions"]) {
    assert.match(schema, new RegExp(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`, "u"));
    assert.match(migration, new RegExp(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`, "u"));
  }
  for (const policy of ["two_preferences_select", "two_preferences_owner_write", "two_wishlist_select", "two_wishlist_owner_write", "two_wishlist_surprises_planner", "two_relationship_dates_isolation", "two_children_isolation", "two_calendar_events_isolation"]) {
    assert.match(schema, new RegExp(`CREATE POLICY ${policy}`, "u"));
    assert.match(profileCalendarMigration, new RegExp(`CREATE POLICY ${policy}`, "u"));
  }
  for (const policy of ["two_calendar_events_partner_select", "two_calendar_event_exceptions_access"]) {
    assert.match(schema, new RegExp(`CREATE POLICY ${policy}`, "u"));
    assert.match(calendarOccurrenceMigration, new RegExp(`CREATE POLICY ${policy}`, "u"));
  }
});

test("profile and calendar migration keeps sensitive surprise rows separate and forces RLS", () => {
  for (const table of ["user_preferences", "wishlist_items", "wishlist_surprises", "relationship_dates", "couple_children", "calendar_events"]) {
    assert.match(profileCalendarMigration, new RegExp(`CREATE TABLE IF NOT EXISTS ${table}`, "u"));
    assert.match(profileCalendarMigration, new RegExp(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`, "u"));
    assert.match(profileCalendarMigration, new RegExp(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`, "u"));
  }
  assert.match(profileCalendarMigration, /Kept separate so a wishlist owner cannot learn/u);
  assert.match(profileCalendarMigration, /CREATE TABLE IF NOT EXISTS wishlist_surprises[\s\S]*planner_user_id/u);
  assert.match(profileCalendarMigration, /relationship_dates_unique_standard_kind_idx[\s\S]*WHERE kind <> 'custom'/u);
  assert.doesNotMatch(profileCalendarMigration, /\b(DROP TABLE|TRUNCATE|DELETE FROM)\b/iu);
});

test("calendar occurrence migration is additive and protects shared events with RLS", () => {
  assert.match(calendarOccurrenceMigration, /CREATE TABLE IF NOT EXISTS calendar_event_exceptions/u);
  assert.match(calendarOccurrenceMigration, /PRIMARY KEY \(event_id, occurrence_start\)/u);
  assert.match(calendarOccurrenceMigration, /ALTER TABLE calendar_event_exceptions ENABLE ROW LEVEL SECURITY/u);
  assert.match(calendarOccurrenceMigration, /ALTER TABLE calendar_event_exceptions FORCE ROW LEVEL SECURITY/u);
  assert.match(calendarOccurrenceMigration, /owner_user_id::text <> NULLIF\(current_setting\('app.user_id'/u);
  assert.doesNotMatch(calendarOccurrenceMigration, /\b(DROP TABLE|TRUNCATE|DELETE FROM)\b/iu);
});

test("single recurrence overrides extend the existing RLS-protected exception rows additively", () => {
  assert.match(calendarOverrideMigration, /ADD COLUMN IF NOT EXISTS override JSONB/u);
  assert.match(calendarOverrideMigration, /calendar_event_exceptions_override_object/u);
  assert.match(calendarOverrideMigration, /override IS NULL OR jsonb_typeof\(override\) = 'object'/u);
  assert.match(schema, /override JSONB CONSTRAINT calendar_event_exceptions_override_object CHECK/u);
  assert.match(schemaChecker, /calendar exception override object check/u);
  assert.match(schema, /two_calendar_event_exceptions_access/u);
  assert.doesNotMatch(calendarOverrideMigration, /\b(DROP TABLE|DROP COLUMN|TRUNCATE|DELETE FROM)\b/iu);
});

test("couple cover photo references only an existing photo from the same couple", () => {
  assert.match(coupleCoverMigration, /ADD COLUMN IF NOT EXISTS cover_photo_id UUID/u);
  assert.match(coupleCoverMigration, /FOREIGN KEY \(id, cover_photo_id\)\s+REFERENCES couple_photos\(couple_id, id\)/u);
  assert.match(coupleCoverMigration, /ON DELETE SET NULL \(cover_photo_id\)/u);
  assert.match(schema, /cover_photo_id UUID/u);
  assert.match(schema, /ALTER TABLE couples ADD COLUMN IF NOT EXISTS cover_photo_id UUID/u);
  assert.match(schema, /couples_cover_photo_scope_fk/u);
  assert.match(schemaChecker, /couple cover photo is pair-scoped/u);
  assert.doesNotMatch(coupleCoverMigration, /\b(DROP TABLE|DROP COLUMN|TRUNCATE|DELETE FROM)\b/iu);
});

test("0919 keeps legacy photo album writes synchronized without deleting photo records", () => {
  assert.match(photoAlbumCompatMigration, /CREATE OR REPLACE FUNCTION two_sync_photo_album_from_legacy/u);
  assert.match(photoAlbumCompatMigration, /IF pg_trigger_depth\(\) > 1 THEN RETURN NEW; END IF/u);
  assert.match(photoAlbumCompatMigration, /DELETE FROM couple_album_photos[\s\S]*OLD\.couple_id[\s\S]*OLD\.album_id[\s\S]*OLD\.id/u);
  assert.match(photoAlbumCompatMigration, /INSERT INTO couple_album_photos[\s\S]*ON CONFLICT \(couple_id, album_id, photo_id\)/u);
  assert.match(photoAlbumCompatMigration, /AFTER INSERT OR UPDATE OF couple_id, album_id, sort_order ON couple_photos/u);
  assert.doesNotMatch(photoAlbumCompatMigration, /\b(DROP TABLE|DROP COLUMN|TRUNCATE|DELETE FROM couple_photos)\b/iu);
  assert.match(schema, /two_sync_photo_album_from_legacy/u);
  const marker = "-- 2026120919_photo_album_legacy_write_compat.sql — cumulative schema reference.";
  const schemaSectionStart = schema.lastIndexOf(marker);
  assert.notEqual(schemaSectionStart, -1);
  const nextBlock = schema.indexOf("-- 2026121201_trip_booking_attachments.sql — cumulative schema reference.", schemaSectionStart + marker.length);
  assert.notEqual(nextBlock, -1);
  assert.equal(schema.slice(schemaSectionStart + marker.length, nextBlock).replace(/\r\n/gu, "\n").trim(), photoAlbumCompatMigration.replace(/\r\n/gu, "\n").trim());
  assert.match(schemaChecker, /couple_photos:two_sync_photo_album_from_legacy:two_sync_photo_album_from_legacy/u);
});

test("calendar timezone migration is additive, idempotent, and reflected in schema checks", () => {
  assert.match(calendarTimeZoneMigration, /ADD COLUMN IF NOT EXISTS time_zone TEXT NOT NULL DEFAULT 'UTC'/u);
  assert.match(calendarTimeZoneMigration, /calendar_events_time_zone_format/u);
  assert.match(schema, /time_zone TEXT NOT NULL DEFAULT 'UTC'/u);
  assert.match(schemaChecker, /calendar event time-zone format check/u);
  assert.doesNotMatch(calendarTimeZoneMigration, /\b(DROP TABLE|DROP COLUMN|TRUNCATE|DELETE FROM)\b/iu);
});

test("collection JSONB details and trip album links preserve existing records and couple scope", () => {
  assert.match(collectionDetailsMigration, /ADD COLUMN IF NOT EXISTS details JSONB NOT NULL DEFAULT '\{\}'::jsonb/u);
  assert.match(collectionDetailsMigration, /pg_column_size\(details\) <= 12288/u);
  assert.match(tripAlbumMigration, /ON DELETE SET NULL \(calendar_event_id\)/u);
  assert.doesNotMatch(collectionDetailsMigration + tripAlbumMigration, /\b(DROP TABLE|DROP COLUMN|TRUNCATE|DELETE FROM)\b/iu);
  assert.match(schema, /couple_entries_details_object/u);
  assert.match(schema, /couple_albums_event_unique_idx/u);
});

test("album migration preserves memories and photo objects, scopes links, and forces RLS", () => {
  assert.match(albumMigration, /CREATE TABLE IF NOT EXISTS couple_albums/u);
  assert.match(albumMigration, /ALTER TABLE couple_photos ADD COLUMN IF NOT EXISTS album_id/u);
  assert.match(albumMigration, /ON DELETE SET NULL \(album_id\)/u);
  assert.match(albumMigration, /INSERT INTO couple_albums[\s\S]*FROM couple_entries[\s\S]*WHERE kind = 'memory'[\s\S]*ON CONFLICT \(id\) DO NOTHING/u);
  assert.match(albumMigration, /UPDATE couple_photos p[\s\S]*SET album_id = p\.entry_id[\s\S]*AND a\.couple_id = p\.couple_id/u);
  assert.match(albumMigration, /ALTER TABLE couple_albums ENABLE ROW LEVEL SECURITY/u);
  assert.match(albumMigration, /ALTER TABLE couple_albums FORCE ROW LEVEL SECURITY/u);
  assert.match(albumMigration, /two_couple_albums_access/u);
  assert.match(albumMigration, /LOCK TABLE couple_entries, couple_photos IN ACCESS EXCLUSIVE MODE/u);
  assert.ok(albumMigration.indexOf("ALTER TABLE couple_entries DISABLE ROW LEVEL SECURITY") < albumMigration.indexOf("INSERT INTO couple_albums"));
  assert.ok(albumMigration.indexOf("ALTER TABLE couple_entries ENABLE ROW LEVEL SECURITY") > albumMigration.indexOf("UPDATE couple_albums a"));
  assert.match(albumMigration, /ALTER TABLE couple_entries FORCE ROW LEVEL SECURITY[\s\S]*ALTER TABLE couple_photos ENABLE ROW LEVEL SECURITY[\s\S]*ALTER TABLE couple_photos FORCE ROW LEVEL SECURITY/u);
  assert.doesNotMatch(albumMigration, /\b(DROP TABLE|TRUNCATE|DELETE FROM)\b/iu);
  assert.match(schema, /CREATE TABLE IF NOT EXISTS couple_albums/u);
  assert.match(schema, /two_couple_albums_access/u);
  assert.match(schemaChecker, /couple photos pair-scoped unique key/u);
});

test("album and photo APIs enforce same-couple scope and the UI uses explicit albums", () => {
  assert.match(albumApi, /if \(!isSameOriginRequest\(request\)\)/u);
  assert.match(albumApi, /db\.query\(albumOverviewSQL, \[context\.coupleId, context\.user\.id\]/u);
  assert.match(albumOverviewSQL, /WHERE a\.couple_id=\$1/u);
  assert.match(albumApi, /WHERE id=\$1 AND couple_id=\$2/u);
  assert.match(albumApi, /coverPhotoId.*context\.coupleId.*input\.id/u);
  assert.match(photoApi, /FROM couple_albums WHERE id=\$1 AND couple_id=\$2/u);
  assert.match(photoApi, /UPDATE couple_photos SET \$\{assignments\.join\(", "\)\} WHERE id=\$1 AND couple_id=\$2/u);
  assert.match(photoApi, /PHOTO_PAGE_SIZE = 48/u);
  assert.match(photoApi, /COALESCE\(p\.taken_at,p\.created_at\),p\.id/u);
  assert.match(photoApi, /selected_link\.sort_order/u);
  assert.match(photoApi, /LIMIT \$10::integer/u);
  assert.match(photoApi, /SELECT id FROM couples WHERE id=\$1 FOR UPDATE/u);
  assert.match(photoApi, /FROM unnest\(\$3::uuid\[\]\) WITH ORDINALITY/u);
  assert.match(photoApi, /if \(!isSameOriginRequest\(request\)\)/u);
  assert.match(photoUi, /fetch\("\/api\/couples\/albums"/u);
  assert.match(photoUi, /Новый альбом/u);
  assert.match(photoUi, /setAlbumCover/u);
  assert.match(photoUi, /Показать ещё воспоминания/u);
  assert.match(photoUi, /multiple/u);
  assert.match(photoUi, /onTouchStart/u);
  assert.match(photoUi, /scale-150/u);
  assert.match(photoUi, /HEIC или HEIF/u);
  assert.match(photoUi, /image\/heic,image\/heif/u);
  assert.match(photoUi, /Личное · только для меня/u);
  assert.match(photoUi, /Выше/u);
  assert.doesNotMatch(photoUi, /couples\/entries\?kind=memory/u);
});

test("wishlist image migration and API keep private images user-scoped and deletion retryable", () => {
  assert.match(wishlistImageMigration, /wishlists\/%/u);
  assert.match(wishlistImageMigration, /two_storage_deletions_insert[\s\S]*wishlists\/' \|\| NULLIF\(current_setting\('app\.user_id'/u);
  assert.doesNotMatch(wishlistImageMigration, /\b(TRUNCATE|DELETE FROM)\b/iu);
  assert.match(wishlistImageApi, /wishlists\/\$\{user\.id\}/u);
  assert.match(wishlistImageApi, /WHERE id=\$1 AND owner_user_id=\$2/u);
  assert.match(wishlistImageApi, /validateAndPromoteImage/u);
  assert.match(wishlistImageApi, /enqueueObjectDeletions/u);
  assert.match(wishlistImageApi, /createPrivateImageUrl/u);
  assert.match(wishlistImageApi, /if \(!isSameOriginRequest\(request\)\)/u);
  assert.match(wishlistApi, /imageUrl:/u);
  assert.doesNotMatch(wishlistApi, /return \{[\s\S]{0,800}image_key:/u);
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
