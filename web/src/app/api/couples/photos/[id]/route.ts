import { NextResponse } from "next/server";
import { db, inOfflineTransaction } from "@/lib/offline-db";
import { getCurrentUser } from "@/lib/session";
import { objectStorage, getPrivatePhoto } from "@/lib/object-storage";
import { consumeRateLimit, jsonTooManyRequests } from "@/lib/security";
import { isUuid } from "@/lib/image-upload";

export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Сначала войдите в аккаунт." }, { status: 401, headers: { "Cache-Control": "no-store" } });
    // Both thumbnails and full images use authenticated redirects. Keep this
    // separate from the write budget when warming a device's local library.
    if (!(await consumeRateLimit(`couple-photo-view:user:${user.id}`, 1800, 3600))) return jsonTooManyRequests();
    const { id } = await context.params;
    if (!isUuid(id)) return NextResponse.json({ error: "Фотография не найдена." }, { status: 404, headers: { "Cache-Control": "no-store" } });
    const urlParams = new URL(request.url).searchParams;
    const variant = urlParams.get("variant");
    if (variant !== null && variant !== "thumbnail" && variant !== "full") return NextResponse.json({ error: "Фотография не найдена." }, { status: 404, headers: { "Cache-Control": "no-store, private" } });
    const download = urlParams.get("download") === "1";
    const result = await db.query(
      `SELECT p.object_key,p.thumbnail_key FROM couple_photos p
       JOIN couple_members cm ON cm.couple_id = p.couple_id
       WHERE p.id = $1 AND cm.user_id = $2`, [id, user.id]);
    if (!result.rows[0]) return NextResponse.json({ error: "Фотография не найдена." }, { status: 404, headers: { "Cache-Control": "no-store" } });
    const key = variant === "thumbnail" && result.rows[0].thumbnail_key ? result.rows[0].thumbnail_key : result.rows[0].object_key;
    // The authenticated offline reader needs bytes, never a signed URL.
    if (inOfflineTransaction()) {
      const file=await getPrivatePhoto(key);
      if(!file) return NextResponse.json({error:"Фото недоступно."},{status:404,headers:{"Cache-Control":"no-store"}});
      return new Response(new Uint8Array(file.body),{headers:{
        "Content-Type":file.contentType,"X-Content-Type-Options":"nosniff","Cache-Control":"private, no-store",Vary:"Cookie"
      }});
    }
    const url = await objectStorage.createPrivateImageUrl(key, 60, download);
    if (!url) return NextResponse.json({ error: "Хранилище фотографий не настроено." }, { status: 503, headers: { "Cache-Control": "no-store" } });
    return NextResponse.redirect(url, { status: 302, headers: { "Cache-Control": "no-store, private", "Referrer-Policy": "no-referrer" } });
  } catch {
    console.error("Couple photo could not be served.");
    return NextResponse.json({ error: "Не удалось открыть фотографию." }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}
