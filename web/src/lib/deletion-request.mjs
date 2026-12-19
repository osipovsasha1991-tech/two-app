export const deletionDays = 7;

export function confirmedPassword(body) {
  if (body?.confirm !== true || body.days !== deletionDays) return null;
  const password = body.currentPassword;
  if (typeof password !== "string" || !password || new TextEncoder().encode(password).length > 72) return null;
  return password;
}

// The authenticated transaction supplies the identity. Never accept a target from the request body.
export async function submitDeletion(client, id, password, verify) {
  const account = await client.query(
    "SELECT password_hash FROM users WHERE id = $1 AND id::text = current_setting('app.user_id', true) FOR UPDATE",
    [id],
  );
  if (!account.rows[0] || !(await verify(password, account.rows[0].password_hash))) return false;
  await client.query(
    "INSERT INTO account_deletion_requests (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING", [id],
  );
  return true;
}
