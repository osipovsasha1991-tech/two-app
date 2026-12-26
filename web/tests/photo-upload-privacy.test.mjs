import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { deleteOrEnqueuePhotoObjects, resolveUploadVisibility } from "../src/lib/photo-cleanup-core.mjs";

const route = await readFile(new URL("../src/app/api/couples/photos/route.ts", import.meta.url), "utf8");
const ui = await readFile(new URL("../src/app/space/couple-photos.tsx", import.meta.url), "utf8");

test("gallery uploads reserve separate completion and cancellation capacity and allow safe replay",()=>{
  const post=route.slice(route.indexOf("export async function POST"),route.indexOf("export async function PATCH"));
  assert.doesNotMatch(post,/couple-photos:write:/u);
  assert.match(post,/input.action === "complete" \|\| input.action === "cancel"/u);
  assert.ok(post.includes("couple-photos:${phase}:user:${user.id}"));
  assert.equal(post.match(/FROM couple_photos WHERE id=\$1 AND couple_id=\$2 AND created_by=\$3/gu)?.length,2);
});

test("new uploads default to shared access but still require explicit partner confirmation", () => {
  assert.deepEqual(resolveUploadVisibility({ confirmShare: false }), { visibility: null, error: "confirmation_required" });
  assert.deepEqual(resolveUploadVisibility({ confirmShare: true }), { visibility: "shared", error: null });
  assert.match(route, /requestedVisibility = input\.visibility === undefined \? undefined/u);
  assert.match(route, /resolveUploadVisibility\(\{ requestedVisibility, albumVisibility, albumOwnerId, userId: user\.id, confirmShare: input\.confirmShare === true \}\)/u);
  assert.match(ui, /useState<"private" \| "shared">\("shared"\)/u);
  assert.match(ui, /setVisibility\(initialAlbum\?\.visibility \?\? "shared"\)/u);
  assert.match(ui, /confirmShare: photoVisibility === "shared"/u);
});

test("new couple albums default to shared on every opening and respect explicit access", async () => {
  const albums = await readFile(new URL("../src/app/api/couples/albums/route.ts", import.meta.url), "utf8");
  assert.match(ui, /setAlbumVisibility\(album\?\.visibility \?\? "shared"\)/u);
  assert.match(ui, /!editingAlbum && albumVisibility === "shared" && !await ask\(/u);
  assert.match(ui, /!editingAlbum \? \{ visibility: albumVisibility \} : \{\}/u);
  assert.match(albums, /input\.visibility === undefined \? "shared" : input\.visibility/u);
});

test("a private album keeps an upload private and enforces album ownership", () => {
  assert.deepEqual(resolveUploadVisibility({ albumVisibility: "private", albumOwnerId: "user-a", userId: "user-a" }), { visibility: "private", error: null });
  assert.deepEqual(resolveUploadVisibility({ albumVisibility: "private", albumOwnerId: "user-a", userId: "user-b" }), { visibility: null, error: "album_owner" });
  assert.deepEqual(resolveUploadVisibility({ requestedVisibility: "shared", albumVisibility: "private", albumOwnerId: "user-a", userId: "user-a", confirmShare: true }), { visibility: null, error: "album_mismatch" });
  assert.match(route, /SELECT visibility,owner_user_id FROM couple_albums WHERE id=\$1 AND couple_id=\$2 FOR KEY SHARE/u);
  assert.match(ui, /const photoVisibility = targetAlbum\?\.visibility \?\? visibility/u);
});

test("changing the default does not change existing photo privacy and keeps multi-upload choice consistent", () => {
  assert.match(ui, /for \(const \[batchIndex, batch\] of batches\.entries\(\)\)/u);
  assert.match(ui, /for \(const \[fileIndex, currentFile\] of batch\.entries\(\)\)/u);
  assert.match(ui, /visibility: photoVisibility/u);
  assert.doesNotMatch(route, /UPDATE couple_photos SET visibility\s*=\s*'shared'/iu);
  assert.match(route, /if \(input\.action === "visibility"\)/u);
});

test("failed S3 deletes enqueue only failed upload object keys for retry", async () => {
  const deleted = [];
  const queued = [];
  const result = await deleteOrEnqueuePhotoObjects(["original", "thumbnail", "original"], async (key) => {
    deleted.push(key);
    if (key === "thumbnail") throw new Error("secret storage details");
  }, async (keys) => queued.push(...keys));
  assert.deepEqual(deleted, ["original", "thumbnail"]);
  assert.deepEqual(queued, ["thumbnail"]);
  assert.deepEqual(result, { deleted: 1, queued: 1 });
});

test("photo metadata failures identify the exact SQL stage and trigger queued cleanup", () => {
  assert.match(route, /failureStage = "persist_photo_row"/u);
  assert.match(route, /failureStage = "enqueue_pending_photo_cleanup"/u);
  assert.match(route, /failureStage = "persist_album_link"/u);
  assert.match(route, /failureStage = "persist_calendar_link"/u);
  assert.match(route, /failureStage = "delete_upload_row"/u);
  assert.match(route, /cleanupFailedUploadObjects\(\[objectKey, \.\.\.\(thumbnailKey/u);
  assert.match(route, /enqueueObjectDeletions\(cleanupClient, failedKeys\)/u);
  assert.match(route, /safeDatabaseDiagnostic\(error, "enqueue_failed_photo_cleanup", requestId\)/u);
});
