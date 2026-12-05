
import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";


export async function POST(request: Request) {
  try {
    const body = await request.json();
    const email = String(body.email || "").trim().toLowerCase();

    if (
      !email ||
      email.length > 254 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
    ) {
      return NextResponse.json(
        { error: "Укажи корректный email." },
        { status: 400 }
      );
    }

    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

    if (!supabaseUrl || !serviceKey) {
      console.error("Не настроены серверные переменные Supabase.");
      return NextResponse.json(
        { error: "Ошибка настройки сервера." },
        { status: 500 }
      );
    }

    const admin = createClient(supabaseUrl, serviceKey, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
    });

    const perPage = 1000;
    let page = 1;
    let exists = false;

    while (true) {
      const { data, error } = await admin.auth.admin.listUsers({
        page,
        perPage,
      });

      if (error) throw error;

      exists = data.users.some(
        (user) => user.email?.toLowerCase() === email
      );

      if (exists || data.users.length < perPage) break;

      page++;
    }

    return NextResponse.json(
      { exists },
      {
        headers: {
          "Cache-Control": "no-store",
        },
      }
    );
  } catch (error) {
    console.error("Ошибка проверки email:", error);

    return NextResponse.json(
      { error: "Не удалось проверить email. Попробуй ещё раз." },
      { status: 500 }
    );
  }
}
