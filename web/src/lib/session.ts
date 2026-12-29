import { cookies } from "next/headers";
import {resetOfflineSelection} from "./offline-selection";
import { db } from "@/lib/db";
import { createToken, hashToken } from "@/lib/auth";

const COOKIE_NAME = "two_session";
const SESSION_DURATION_DAYS = 30;

export async function createSession(userId: string, deadline?: number): Promise<void> {
  const token = createToken();
  const tokenHash = hashToken(token);
  const cookieStore = await cookies();
  const previousToken = cookieStore.get(COOKIE_NAME)?.value;
  if (previousToken) {
    await db.query("DELETE FROM sessions WHERE token_hash = $1", [hashToken(previousToken)]);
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

  await resetOfflineSelection();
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

  const tokenHash = hashToken(token);

  const result = await db.query(
    `SELECT
       users.id,
       users.email,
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

  return result.rows[0] ?? null;
}

export async function getCurrentSessionTokenHash(): Promise<string | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(COOKIE_NAME)?.value;
  return token ? hashToken(token) : null;
}

export async function deleteCurrentSession(): Promise<void> {
  const cookieStore = await cookies();
  const token = cookieStore.get(COOKIE_NAME)?.value;

  try {
    if (token) await db.query("DELETE FROM sessions WHERE token_hash = $1", [hashToken(token)]);
  } finally {
    cookieStore.delete(COOKIE_NAME);
    await resetOfflineSelection();
  }
}
