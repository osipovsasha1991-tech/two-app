import { db } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { isSameOriginRequest, consumeRateLimit, jsonTooManyRequests } from "@/lib/security";
import { readBoundedJson } from "@/lib/request-input.mjs";
import { sendEmail } from "@/lib/mailer";
import { registerReport, reportInput } from "@/lib/safety.mjs";

function reply(body: object, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control":"private, no-store" } });
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return reply({ error:"Запрос отклонён." },403);
  const user = await getCurrentUser();
  if (!user) return reply({ error:"Сначала войдите в аккаунт." },401);
  if (!await consumeRateLimit(`safety-report:user:${user.id}`,15,3600)) return jsonTooManyRequests();
  const input = reportInput(await readBoundedJson(request,4096).catch(() => null));
  if (!input) return reply({ error:"Выберите материал и причину." },400);
  const ticket = await registerReport(db,user.id,input);
  if (!ticket) return reply({ error:"Материал недоступен." },404);
  if (ticket.notify) {
    try {
      await sendEmail({
        to:"osipov.sasha.1991@gmail.com",
        subject:"TWO — новая жалоба",
        html:`Проверьте обращение ${ticket.id} в очереди модерации в течение 24 часов.`,
      });
      await db.query("UPDATE public.safety_reports SET notified_at=now() WHERE id=$1 AND reporter=$2",[ticket.id,user.id]);
    } catch {
      console.error("Safety notification failed. Check pending safety_reports.");
    }
  }
  return reply({ success:true });
}
