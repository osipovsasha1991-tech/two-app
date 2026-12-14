
import { messengerPushEnabled } from "@/lib/messaging/push";
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const user = await getCurrentUser();

    if (!user) {
      return NextResponse.json(
        { user: null },
        {
          status: 401,
          headers: { "Cache-Control": "no-store" },
        }
      );
    }

    return NextResponse.json(
      { user, messengerPush: messengerPushEnabled(), messagingEnabled: process.env.TWO_MESSAGING_ENABLED === "1" },
      {
        headers: { "Cache-Control": "no-store" },
      }
    );
  } catch {
    console.error("Session check failed.");

    return NextResponse.json(
      { error: "Не удалось проверить авторизацию" },
      { status: 500 }
    );
  }
}
