// Join only photos visible in the same album. An automatic preview never changes the saved cover.
export const albumOverviewSQL = `SELECT a.id, a.title, a.description, a.starts_on AS "startsOn", a.ends_on AS "endsOn", a.calendar_event_id AS "calendarEventId",
  a.cover_photo_id AS "coverPhotoId", a.visibility, (a.owner_user_id=$2) AS "isMine", a.trip_id AS "tripId", t.title AS "tripTitle", a.created_at AS "createdAt",
  count(p.id)::int AS "photoCount",
  '/api/couples/photos/' || COALESCE(
    max(p.id::text) FILTER (WHERE p.id=a.cover_photo_id),
    (array_agg(p.id::text ORDER BY random()) FILTER (WHERE p.id IS NOT NULL))[1]
  ) || '?variant=thumbnail' AS "coverUrl"
FROM couple_albums a
LEFT JOIN couple_trips t ON t.id=a.trip_id AND t.couple_id=a.couple_id
LEFT JOIN couple_album_photos ap ON ap.album_id=a.id AND ap.couple_id=a.couple_id
LEFT JOIN couple_photos p ON p.id=ap.photo_id AND p.couple_id=a.couple_id AND p.visibility=a.visibility
  AND (p.visibility='shared' OR (p.owner_user_id=$2 AND a.owner_user_id=$2))
WHERE a.couple_id=$1
GROUP BY a.id, t.title
ORDER BY a.starts_on DESC NULLS LAST, a.created_at DESC
LIMIT 200`;

// Match calendar components without normalizing February 29 into a different day.
// The database searches the entire visible library. Never fill a short day with unrelated shots.
export async function selectMemories(query, coupleId, userId, timeZone, today) {
  if (!coupleId) return [];
  const previous = String(Number(today.slice(0,4))-1) + today.slice(4);
  const {rows} = await query(`
    WITH candidates AS (
      SELECT id, caption, taken_at, created_at,
        to_char(COALESCE(taken_at, created_at) AT TIME ZONE $3, 'YYYY-MM-DD') AS local_day
      FROM couple_photos
      WHERE couple_id=$1 AND (visibility='shared' OR (visibility='private' AND owner_user_id=$2))
    )
    SELECT id, caption, taken_at, created_at,
      CASE WHEN local_day=$4 THEN 0 WHEN left(local_day,7)=left($4,7) THEN 1 ELSE 2 END AS priority
    FROM candidates ORDER BY priority, random() LIMIT 3`, [coupleId,userId,timeZone,previous]);
  return rows.filter(row => row.priority === rows[0].priority)
    .map(photo => ({ ...photo, url: `/api/couples/photos/${photo.id}` }));
}
