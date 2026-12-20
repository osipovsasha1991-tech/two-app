/** Apply request identity only within the caller's already-open transaction. */
export async function initializeDatabaseContext(client, sessionTokenHash) {
  const session = sessionTokenHash
    ? await client.query(
        `SELECT s.user_id
         FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = $1 AND s.expires_at > NOW() AND u.email_verified_at IS NOT NULL
         LIMIT 1`,
        [sessionTokenHash]
      )
    : { rows: [] };
  const userId = session.rows[0]?.user_id ?? "";

  const localSettings = [
    ["app.user_id", userId],
    ["app.couple_id", ""],
    ["app.is_owner", "0"],
    ["app.invitation_hash", ""],
    ["app.space_created", "0"],
    ["app.signup_user_id", ""],
    ["app.storage_worker", "0"],
    ["app.notification_worker", "0"],
    // Protocol marker only. Existing owner and worker policies still apply.
    ["app.calendar_v2", "1"],
  ];
  for (const [name, value] of localSettings) {
    await client.query("SELECT set_config($1, $2, true)", [name, value]);
  }

  if (!userId) return;
  const membership = await client.query(
    "SELECT couple_id, role FROM couple_members WHERE user_id = $1 LIMIT 1",
    [userId]
  );
  if (membership.rows[0]) {
    await client.query("SELECT set_config($1, $2, true)", ["app.couple_id", membership.rows[0].couple_id]);
    await client.query("SELECT set_config($1, $2, true)", ["app.is_owner", membership.rows[0].role === "owner" ? "1" : "0"]);
  }
}
