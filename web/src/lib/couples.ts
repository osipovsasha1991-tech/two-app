import type { PoolClient } from "pg";
import { createToken, hashToken } from "@/lib/auth";
import { getApplicationOrigin } from "@/lib/security";

export async function createCoupleInvite(client: PoolClient, coupleId: string, userId: string) {
  const code = createToken().slice(0, 12).toUpperCase();
  const linkToken = createToken();
  const link = new URL(`/join/${linkToken}`, getApplicationOrigin()).toString();

  await client.query("DELETE FROM couple_invites WHERE couple_id = $1", [coupleId]);
  await client.query(
    `INSERT INTO couple_invites (couple_id, code_hash, link_token_hash, created_by, expires_at)
     VALUES ($1, $2, $3, $4, NOW() + INTERVAL '7 days')`,
    [coupleId, hashToken(code), hashToken(linkToken), userId]
  );
  return { code, link, expiresInDays: 7 };
}
