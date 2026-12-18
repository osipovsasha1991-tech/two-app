import { betaRequest } from "@/lib/staging-beta-core.mjs";

import { NextResponse } from "next/server";
import { deleteCurrentSession, getCurrentUser } from "@/lib/session";
import { isSameOriginRequest } from "@/lib/security";

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403 });
  if (betaRequest(process.env, request.headers) && !await getCurrentUser()) {
    return NextResponse.json({ error: "Сессия истекла." }, { status: 401 });
  }
  try {
    await deleteCurrentSession();

    return NextResponse.json({
      success: true,
      message: "Вы вышли из аккаунта",
    });
  } catch {
    console.error("Logout request failed.");

    return NextResponse.json(
      { error: "Не удалось выйти из аккаунта" },
      { status: 500 }
    );
  }
}
