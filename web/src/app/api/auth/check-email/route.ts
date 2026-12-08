
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { checkEmailAccountExists } from "@/lib/auth-flow-core.mjs";
import { consumeRequestRateLimit, isSameOriginRequest, isValidEmail, jsonTooManyRequests, normalizeEmail } from "@/lib/security";
import { readBoundedJson } from "@/lib/request-input.mjs";

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403 });
  try {
    const body = await readBoundedJson(request, 16 * 1024);
    if (!body || typeof body !== "object") return NextResponse.json({ error: "Укажите корректный email." }, { status: 400 });
    const email = normalizeEmail(typeof body.email === "string" ? body.email : "");

    if (
      !isValidEmail(email)
    ) {
      return NextResponse.json(
        { error: "Укажите корректный email." },
        { status: 400 }
      );
    }

    if (!(await consumeRequestRateLimit(request, "email-check", { globalLimit: 5000, ipLimit: 200, identity: email, identityLimit: 30, windowSeconds: 3600 }))) return jsonTooManyRequests();

    const accountExists = await checkEmailAccountExists(db, email);

    return NextResponse.json(
      { success: true, accountExists },
      {
        headers: {
          "Cache-Control": "no-store",
        },
      }
    );
  } catch {
    console.error("Email check request failed.");

    return NextResponse.json(
      { error: "Не удалось проверить email. Попробуйте ещё раз." },
      { status: 500 }
    );
  }
}
