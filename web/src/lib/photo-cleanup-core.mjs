/** Resolve upload visibility from explicit user choice and the selected album's enforced scope. */
export function resolveUploadVisibility({ requestedVisibility, albumVisibility, albumOwnerId, userId, confirmShare }) {
  if (requestedVisibility !== undefined && requestedVisibility !== null
      && requestedVisibility !== "shared" && requestedVisibility !== "private") {
    return { visibility: null, error: "invalid" };
  }
  if (albumVisibility !== undefined && albumVisibility !== null
      && albumVisibility !== "shared" && albumVisibility !== "private") {
    return { visibility: null, error: "invalid_album" };
  }
  const visibility = requestedVisibility ?? albumVisibility ?? "shared";
  if (albumVisibility && visibility !== albumVisibility) return { visibility: null, error: "album_mismatch" };
  if (visibility === "private" && albumVisibility === "private" && albumOwnerId !== userId) return { visibility: null, error: "album_owner" };
  if (visibility === "shared" && confirmShare !== true) return { visibility: null, error: "confirmation_required" };
  return { visibility, error: null };
}

/** Delete only the supplied upload keys; enqueue failed deletes for retry by the storage outbox. */
/** @param {string[]} keys @param {(key: string) => Promise<unknown>} deleteObject @param {(keys: string[]) => Promise<unknown>} enqueueFailed */
export async function deleteOrEnqueuePhotoObjects(keys, deleteObject, enqueueFailed) {
  const pending = [...new Set(keys.filter((key) => typeof key === "string" && key.length > 0))];
  const failed = [];
  for (const key of pending) {
    try { await deleteObject(key); }
    catch { failed.push(key); }
  }
  if (!failed.length) return { deleted: pending.length, queued: 0 };
  await enqueueFailed(failed);
  return { deleted: pending.length - failed.length, queued: failed.length };
}
