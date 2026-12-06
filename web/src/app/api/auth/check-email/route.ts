
import { NextResponse } from "next/server";
import { db } from "@/lib/db";

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const email =
      typeof body.email === "string"
        ? body.email.trim().toLowerCase()
        : "";

    if (
      !email ||
      email.length > 254 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
    ) {
      return NextResponse.json(
        { error: "Укажите корректный email." },
        { status: 400 }
      );
    }

    const result = await db.query(
      `SELECT EXISTS (
         SELECT 1
         FROM users
         WHERE LOWER(email) = $1
       ) AS exists`,
      [email]
    );

    return NextResponse.json(
      { exists: result.rows[0].exists },
      {
        headers: {
          "Cache-Control": "no-store",
        },
      }
    );
  } catch (error) {
    console.error("Ошибка проверки email:", error);

    return NextResponse.json(
      { error: "Не удалось проверить email. Попробуйте ещё раз." },
      { status: 500 }
    );
  }
}
