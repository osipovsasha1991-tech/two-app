
import { NextResponse } from "next/server";
import { deleteCurrentSession } from "@/lib/session";

export async function POST() {
  try {
    await deleteCurrentSession();

    return NextResponse.json({
      success: true,
      message: "Вы вышли из аккаунта",
    });
  } catch (error) {
    console.error("Logout error:", error);

    return NextResponse.json(
      { error: "Не удалось выйти из аккаунта" },
      { status: 500 }
    );
  }
}
