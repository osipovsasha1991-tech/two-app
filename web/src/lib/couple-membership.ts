import type { PoolClient } from "pg";

// Call after the couple row lock, inside the mutation transaction. RLS hides
// membership rows from non-owners on locking SELECTs. Serialize with join/leave
// before taking a fresh, RLS-filtered snapshot of the pair.
export async function lockedMemberIds(client: PoolClient, coupleId: string) {
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text,340))", [coupleId]);
  const result = await client.query<{ user_id: string }>(
    "SELECT user_id FROM couple_members WHERE couple_id=$1 ORDER BY user_id", [coupleId]
  );
  return result.rows.map(row => row.user_id);
}
