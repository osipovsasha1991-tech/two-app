import assert from "node:assert/strict";
import { albumOverviewSQL } from "../src/lib/photo-overview.mjs";
import { readFile } from "node:fs/promises";
import test from "node:test";
import exifr from "exifr";
import sharp from "sharp";
import { MAX_IMAGE_BYTES, normalizeImageBuffer } from "../src/lib/image-validation.mjs";

const fixtures = new URL("./fixtures/heic/", import.meta.url);
const photoUi = await readFile(new URL("../src/app/space/couple-photos.tsx", import.meta.url), "utf8");
const photoApi = await readFile(new URL("../src/app/api/couples/photos/route.ts", import.meta.url), "utf8");
const photoView = await readFile(new URL("../src/app/api/couples/photos/[id]/route.ts", import.meta.url), "utf8");
const albumsApi = await readFile(new URL("../src/app/api/couples/albums/route.ts", import.meta.url), "utf8");
const calendarApi = await readFile(new URL("../src/app/api/calendar/events/route.ts", import.meta.url), "utf8");
const storage = await readFile(new URL("../src/lib/object-storage.ts", import.meta.url), "utf8");
const avatarApi = await readFile(new URL("../src/app/api/profile/avatar/route.ts", import.meta.url), "utf8");
const wishlistImageApi = await readFile(new URL("../src/app/api/profile/wishlist/image/route.ts", import.meta.url), "utf8");
const profileUi = await readFile(new URL("../src/app/space/page.tsx", import.meta.url), "utf8");
const profilePanelsUi = await readFile(new URL("../src/app/space/profile-panels.tsx", import.meta.url), "utf8");
const migration = await readFile(new URL("../database/migrations/2026120917_memories_privacy_media.sql", import.meta.url), "utf8");
const outboxMigration = await readFile(new URL("../database/migrations/2026121202_outbox_conflict_visibility.sql", import.meta.url), "utf8");
const schema = await readFile(new URL("../database/schema.sql", import.meta.url), "utf8");
const schemaChecker = await readFile(new URL("../scripts/check-schema.mjs", import.meta.url), "utf8");
const stagingChecker = await readFile(new URL("../scripts/staging-db-core.mjs", import.meta.url), "utf8");
const postgresIntegration = await readFile(new URL("./integration/postgres.test.mjs", import.meta.url), "utf8");
const nextConfig = await readFile(new URL("../next.config.ts", import.meta.url), "utf8");

function normalizeSqlForComparison(sql) {
  return sql.replace(/\r\n/gu, "\n").replace(/\n{2,}/gu, "\n").trim();
}

async function decodeFixture(file, mime) {
  return normalizeImageBuffer(await readFile(new URL(file, fixtures)), mime);
}

test("HEIC, HEIF and EXIF orientation are decoded into browser-compatible images", async () => {
  const basic = await decodeFixture("basic-8bit-srgb.heic", "image/heic");
  const generic = await decodeFixture("generic-mif1-brand.heif", "image/heif");
  const oriented = await decodeFixture("orientation-6.heic", "image/heic");
  assert.ok(basic && generic && oriented);
  assert.equal(basic.contentType, "image/jpeg");
  assert.equal(generic.contentType, "image/jpeg");
  const orientedMetadata = await sharp(oriented.body).metadata();
  const basicMetadata = await sharp(basic.body).metadata();
  assert.deepEqual([orientedMetadata.width, orientedMetadata.height], [1200, 800]);
  assert.deepEqual([basicMetadata.width, basicMetadata.height], [1600, 1200]);
});

test("48 MP HEIC is decoded within the explicit pixel ceiling", async () => {
  const result = await decodeFixture("large-48mp-grid.heic", "image/heic");
  assert.ok(result);
  const metadata = await sharp(result.body).metadata();
  assert.deepEqual([metadata.width, metadata.height], [8064, 6048]);
});

test("capture date is retained while GPS and other EXIF metadata are removed", async () => {
  const result = await decodeFixture("exif-gps-date.heic", "image/heic");
  assert.ok(result);
  assert.equal(result.takenAt, "2026-01-01T12:00:00.000Z");
  const metadata = await sharp(result.body).metadata();
  assert.equal(metadata.exif, undefined);
  const tags = await exifr.parse(result.body);
  assert.ok(!tags || !Object.keys(tags).some((key) => key.toLowerCase().startsWith("gps")));
});

test("corrupt, mismatched and oversized image input is rejected", async () => {
  const corrupt = await decodeFixture("broken-truncated.heic", "image/heic");
  assert.equal(corrupt, null);
  const heic = await readFile(new URL("basic-8bit-srgb.heic", fixtures));
  assert.equal(await normalizeImageBuffer(heic, "image/jpeg"), null);
  assert.equal(await normalizeImageBuffer(Buffer.alloc(MAX_IMAGE_BYTES + 1), "image/jpeg"), null);
});

test("HEIF decoder failures do not print parser messages or image internals to the console", async () => {
  const originalLog = console.log;
  const observed = [];
  console.log = (...args) => observed.push(args);
  try { await decodeFixture("broken-truncated.heic", "image/heic"); }
  finally { console.log = originalLog; }
  assert.deepEqual(observed, []);
});

test("JPEG, JPG, PNG and WebP content is decoded and re-encoded as the declared raster format", async () => {
  const source = sharp({ create: { width: 96, height: 64, channels: 3, background: { r: 74, g: 116, b: 88 } } });
  const fixtures = [
    ["image/jpeg", await source.clone().jpeg().toBuffer(), "jpeg"],
    ["image/png", await source.clone().png().toBuffer(), "png"],
    ["image/webp", await source.clone().webp().toBuffer(), "webp"],
  ];
  for (const [mime, bytes, format] of fixtures) {
    const result = await normalizeImageBuffer(bytes, mime);
    assert.ok(result, `${mime} should normalize`);
    assert.equal(result.contentType, mime);
    assert.equal((await sharp(result.body).metadata()).format, format);
  }
  assert.equal(await normalizeImageBuffer(fixtures[0][1], "image/png"), null, "declared MIME cannot override actual JPEG content");
});

test("HEIF decoder is externalized for native Node loading in Next server bundles", () => {
  assert.match(nextConfig, /serverExternalPackages:\s*\[\s*["']libheif-js["']\s*,\s*["']exifr["']\s*\]/u);
});

test("profile and wishlist uploads share the verified HEIC-aware pipeline and report safe request diagnostics", () => {
  assert.match(profileUi, /imageContentType, uploadPresignedImage/u);
  assert.match(profileUi, /image\/heic,image\/heif,[.]heic,[.]heif/u);
  assert.match(profilePanelsUi, /imageContentType, uploadPresignedImage/u);
  assert.match(profilePanelsUi, /image\/heic,image\/heif,[.]heic,[.]heif/u);
  assert.match(avatarApi, /validateAndPromoteImage\(pendingKey, objectKey, MAX_IMAGE_BYTES\)/u);
  assert.match(wishlistImageApi, /validateAndPromoteImage\(pendingKey, objectKey, MAX_IMAGE_BYTES\)/u);
  for (const route of [photoApi, avatarApi, wishlistImageApi]) {
    assert.match(route, /diagnoseImageFailure\(error, failureStage, requestId(?:, rlsContextStatus \?\? undefined)?\)/u);
    assert.doesNotMatch(route, /console\.error\([^\n]*error\b/u);
  }
});

test("memory migration is additive, repeatable and synchronized with schema.sql", () => {
  const marker = "-- Private memories, multi-album links, recurrence-aware event links and bounded thumbnails.";
  const migrationStart = schema.lastIndexOf(marker);
  const nextMigrationStart = schema.indexOf("-- 2026120918_notification_web_push.sql — cumulative schema reference.", migrationStart);
  assert.notEqual(migrationStart, -1);
  assert.notEqual(nextMigrationStart, -1);
  assert.equal(normalizeSqlForComparison(schema.slice(migrationStart, nextMigrationStart)), normalizeSqlForComparison(migration));
  assert.match(migration, /ADD COLUMN IF NOT EXISTS visibility/u);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS couple_album_photos/u);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS couple_photo_calendar_links/u);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS couple_photo_uploads/u);
  assert.match(migration, /couple_photos ENABLE ROW LEVEL SECURITY[\s\S]*couple_photos FORCE ROW LEVEL SECURITY/u);
  assert.match(migration, /visibility='shared' OR owner_user_id::text=NULLIF\(current_setting\('app\.user_id'/u);
  assert.match(migration, /two_photo_calendar_links_access/u);
  assert.match(migration, /couple_photo_calendar_occurrence_unique/u);
  assert.doesNotMatch(migration, /DROP\s+TABLE|TRUNCATE|DELETE\s+FROM\s+couple_photos/iu);
  assert.match(schemaChecker, /couple_album_photos/u);
  assert.match(schemaChecker, /couple_photo_uploads/u);
  assert.match(schemaChecker, /two_validate_photo_visibility/u);
  assert.match(stagingChecker, /requiredMemoriesConstraints/u);
  assert.match(stagingChecker, /requiredMemoriesTriggers/u);
  assert.match(stagingChecker, /two_enqueue_expired_photo_uploads/u);
  assert.match(postgresIntegration, /the other partner cannot read a private photo by ID/u);
  assert.match(postgresIntegration, /a different couple cannot read another user's private photo/u);
});

test("outbox migration preserves hidden-row isolation without targeted conflict lookup", () => {
  const marker = "-- 2026121202_outbox_conflict_visibility.sql — cumulative schema reference.";
  const start = schema.lastIndexOf(marker);
  assert.notEqual(start, -1);
  assert.equal(normalizeSqlForComparison(schema.slice(start + marker.length)), normalizeSqlForComparison(outboxMigration));
  assert.equal((outboxMigration.match(/ON CONFLICT DO NOTHING/gu) ?? []).length, 2);
  assert.doesNotMatch(outboxMigration, /ON CONFLICT\s*\(\s*object_key\s*\)/iu);
});

test("photo and album APIs preserve privacy, association, ordering and outbox contracts", () => {
  assert.match(photoApi, /tripOnly/);
  assert.match(photoApi, /COALESCE\(p\.taken_at,p\.created_at\)/u);
  assert.match(photoApi, /selected_link\.sort_order/u);
  assert.match(photoApi, /validateOccurrence/u);
  assert.match(photoApi, /calendar_event_exceptions/u);
  assert.match(photoApi, /INSERT INTO couple_photo_calendar_links/u);
  assert.match(photoApi, /INSERT INTO couple_album_photos/u);
  assert.match(photoApi, /enqueueObjectDeletions\(client, \[photo\.rows\[0\]\.object_key,\s*photo\.rows\[0\]\.thumbnail_key\]/u);
  assert.match(photoView, /variant === "thumbnail"/u);
  assert.match(photoView, /cm\.user_id = \$2/u);
  assert.match(storage, /thumbnailKey = destinationMatch/u);
  assert.match(storage, /width: 640, height: 640/u);
  assert.match(storage, /verifiedThumbnail/u);
  assert.match(albumsApi, /db\.query\(albumOverviewSQL/u);
  assert.match(albumOverviewSQL, /count\(p\.id\)::int AS "photoCount"/u);
  assert.match(albumOverviewSQL, /LEFT JOIN couple_album_photos/u);
  assert.match(albumOverviewSQL, /p\.visibility=a\.visibility/u);
  assert.doesNotMatch(albumsApi, /deleteStoredImage|enqueueObjectDeletions/u);
  assert.match(calendarApi, /couple_photo_calendar_links/u);
});

test("memories UI exposes separate tabs, privacy controls, upload states and a viewer", () => {
  for (const phrase of ["Все фотографии", "Общие альбомы", "Личные альбомы", "Путешествия", "Поделиться с партнёром", "Сделать личной", "Отменить текущую загрузку", "Скачать", "Поделиться", "seriesOccurrenceStart", "Показать ещё воспоминания"]) {
    assert.ok(photoUi.includes(phrase), `Missing memories UI feature: ${phrase}`);
  }
  assert.match(photoUi, /thumbnailUrl/u);
  assert.match(photoUi, /aria-label="Общий прогресс загрузки"/u);
  assert.match(photoUi, /Повторить загрузку оставшихся/u);
  assert.match(photoUi, /Обрабатывается/u);
  assert.match(photoUi, /Свайпните для переключения/u);
  assert.match(photoUi, /Доступ партнёру можно дать отдельно/u);
  assert.doesNotMatch(photoUi, /10 МБ каждый/u);
});
