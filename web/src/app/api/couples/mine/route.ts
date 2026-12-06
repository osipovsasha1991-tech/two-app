
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const user = await getCurrentUser();

    if (!user) {
      return NextResponse.json(
        { error: "Сначала войдите в аккаунт." },
        { status: 401 }
      );
    }

    const coupleResult = await db.query(
      `SELECT
         c.id,
         c.name,
         c.created_at,
         cm.role
       FROM couple_members cm
       JOIN couples c ON c.id = cm.couple_id
       WHERE cm.user_id = $1
       LIMIT 1`,
      [user.id]
    );

    if (coupleResult.rows.length === 0) {
      return NextResponse.json(
        {
          couple: null,
          members: [],
        },
        {
          headers: { "Cache-Control": "no-store" },
        }
      );
    }

    const couple = coupleResult.rows[0];

    const membersResult = await db.query(
      `SELECT
         cm.user_id,
         cm.role,
         cm.joined_at,
         p.display_name,
         p.avatar_url
       FROM couple_members cm
       LEFT JOIN profiles p ON p.user_id = cm.user_id
       WHERE cm.couple_id = $1
       ORDER BY
         CASE WHEN cm.role = 'owner' THEN 0 ELSE 1 END,
         cm.joined_at ASC`,
      [couple.id]
    );

    return NextResponse.json(
      {
        couple,
        members: membersResult.rows,
      },
      {
        headers: { "Cache-Control": "no-store" },
      }
    );
  } catch (error) {
    console.error("Get couple error:", error);

    return NextResponse.json(
      { error: "Не удалось загрузить общее пространство." },
      { status: 500 }
    );
  }
}
