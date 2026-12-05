
import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";


const supabaseAdmin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
  {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  }
);

// Простое ограничение частоты запросов на одном экземпляре сервера.
const attempts = new Map<string, { count: number; resetAt: number }>();

export async function POST(request: Request) {
  try {
    const forwardedFor = request.headers.get("x-forwarded-for");
    const ip = forwardedFor?.split(",")[0]?.trim() || "unknown";
    const now = Date.now();

    const record = attempts.get(ip);

    if (record && record.resetAt > now && record.count >= 10) {
      return NextResponse.json(
        { error: "Слишком много попыток. Попробуй позже." },
        { status: 429 }
      );
    }

    if (!record || record.resetAt <= now) {
      attempts.set(ip, { count: 1, resetAt: now + 60_000 });
    } else {
      record.count += 1;
    }

    const body = await request.json();
    const email =
      typeof body.email === "string" ? body.email.trim().toLowerCase() : "";

    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return NextResponse.json(
        { error: "Введи корректный email." },
        { status: 400 }
      );
    }

    const { data, error } = await supabaseAdmin.auth.admin.listUsers({
      page: 1,
      perPage: 1000,
    });

    if (error) {
      console.error("Ошибка проверки email:", error);

      return NextResponse.json(
        { error: "Не удалось проверить email." },
        { status: 500 }
      );
    }

    const exists = data.users.some(
      (user) => user.email?.toLowerCase() === email
    );

    return NextResponse.json({ exists });
  } catch (error) {
    console.error("Ошибка API проверки email:", error);

    return NextResponse.json(
      { error: "Внутренняя ошибка сервера." },
      { status: 500 }
    );
  }
}
