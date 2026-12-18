import { admittedBetaUser, betaRequest } from "@/lib/staging-beta-core.mjs";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { verifyPassword } from "@/lib/auth";
import { createSession } from "@/lib/session";
import { createLoginFailureAcknowledgement } from "@/lib/api-safety-core.mjs";
import { consumeRateLimit, consumeRequestRateLimit, isSameOriginRequest, isValidEmail, jsonTooManyRequests, normalizeEmail } from "@/lib/security";
import { readBoundedJson } from "@/lib/request-input.mjs";

const DUMMY_PASSWORD_HASH = "$2b$12$lGCNe3pxabpE9v4/fQ5bUu20xKB/VqghuwduFVsU3fLzxa0IovSNO";

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403 });
  try {
    const body = await readBoundedJson(request, 16 * 1024);
    if (!body || typeof body !== "object") return NextResponse.json({ error: "Укажите корректные данные для входа." }, { status: 400 });

    const email = normalizeEmail(typeof body.email === "string" ? body.email : "");

    const password =
      typeof body.password === "string" ? body.password : "";

    if (!(await consumeRequestRateLimit(request, "login", { globalLimit: 5000, ipLimit: 100, identity: email, identityLimit: 10, windowSeconds: 900 }))) return jsonTooManyRequests();

    if (!isValidEmail(email) || !password || password.length > 72 || new TextEncoder().encode(password).length > 72) {
      return NextResponse.json(
        { error: "Неверный email или пароль" },
        { status: 400 }
      );
    }

    const beta = betaRequest(process.env, request.headers);
    if (beta && !await consumeRateLimit("beta-login:" + email, 10, 900)) return jsonTooManyRequests();
    const result = await db.query(
      `SELECT id, password_hash, email_verified_at, created_at
       FROM users
       WHERE LOWER(email) = $1
       LIMIT 1`,
      [email]
    );

    const candidate = result.rows[0];
    const user = beta && !admittedBetaUser(process.env, email, candidate?.created_at) ? undefined : candidate;

    const passwordMatches = await verifyPassword(
      password,
      user?.password_hash ?? DUMMY_PASSWORD_HASH
    );
    if (!user || !passwordMatches) {
      return createLoginFailureAcknowledgement();
    }

    if (!user.email_verified_at) {
      return NextResponse.json(
        { error: "Подтвердите адрес электронной почты, чтобы войти.", emailVerificationRequired: true },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      );
    }

    await createSession(user.id);

    return NextResponse.json({
      success: true,
      message: "Вход выполнен",
    });
  } catch {
    console.error("Login request could not be completed.");

    return NextResponse.json(
      { error: "Не удалось выполнить вход" },
      { status: 500 }
    );
  }
}
