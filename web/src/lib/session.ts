import { admittedBetaUser, betaRequest, isBetaEnabled } from "@/lib/staging-beta-core.mjs";
import { sessionDigest } from "@/lib/staging-beta";
import { cookies, headers } from "next/headers";
import { db } from "@/lib/db";
import { createToken } from "@/lib/auth";

const COOKIE_NAME = "two_session";
const SESSION_DURATION_DAYS = 30;

export async function createSession(userId: string, deadline?: number): Promise<void> {
  const token = createToken();
  const tokenHash = await sessionDigest(token);
  const cookieStore = await cookies();
  const previousToken = cookieStore.get(COOKIE_NAME)?.value;
  if (previousToken) {
    await db.query("DELETE FROM sessions WHERE token_hash = $1", [await sessionDigest(previousToken)]);
  }

  const expiresAt = new Date();
  expiresAt.setDate(expiresAt.getDate() + SESSION_DURATION_DAYS);
  if (deadline !== undefined) {
    if (!Number.isFinite(deadline) || deadline <= Date.now()) throw new Error("Session window ended");
    expiresAt.setTime(Math.min(expiresAt.getTime(), deadline));
  }

  await db.query(
    `INSERT INTO sessions (user_id, token_hash, expires_at)
     VALUES ($1, $2, $3)`,
    [userId, tokenHash, expiresAt]
  );

  cookieStore.set(COOKIE_NAME, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    expires: expiresAt,
  });
}

export async function getCurrentUser() {
  const cookieStore = await cookies();
  const token = cookieStore.get(COOKIE_NAME)?.value;

  if (!token) {
    return null;
  }

  const tokenHash = await sessionDigest(token);

  const result = await db.query(
    `SELECT
       users.id,
       users.email,
       users.created_at AS account_created,
       profiles.display_name,
       profiles.avatar_url
     FROM sessions
     JOIN users ON users.id = sessions.user_id
     LEFT JOIN profiles ON profiles.user_id = users.id
     WHERE sessions.token_hash = $1
       AND sessions.expires_at > NOW()
       AND users.email_verified_at IS NOT NULL
     LIMIT 1`,
    [tokenHash]
  );

  const account = result.rows[0];
  if (!account) return null;
  if (isBetaEnabled(process.env) && betaRequest(process.env, await headers()) &&
      !admittedBetaUser(process.env, account.email, account.account_created)) return null;
  return { id: account.id, email: account.email, display_name: account.display_name, avatar_url: account.avatar_url };
}

export async function getCurrentSessionTokenHash(): Promise<string | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(COOKIE_NAME)?.value;
  return token ? await sessionDigest(token) : null;
}

export async function deleteCurrentSession(): Promise<void> {
  const cookieStore = await cookies();
  const token = cookieStore.get(COOKIE_NAME)?.value;

  try {
    if (token) await db.query("DELETE FROM sessions WHERE token_hash = $1", [await sessionDigest(token)]);
  } finally {
    cookieStore.delete(COOKIE_NAME);
  }
}
