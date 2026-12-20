import { verifyPassword } from "@/lib/auth";
import { db } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { rollbackAndReleaseClient } from "@/lib/api-safety-core.mjs";
import { consumeRateLimit, isSameOriginRequest, jsonTooManyRequests } from "@/lib/security";
import { readBoundedJson } from "@/lib/request-input.mjs";
import { confirmedPassword, deletionDays, submitDeletion } from "@/lib/deletion-request.mjs";

function reply(body: object, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

async function enabled() {
  if (process.env.TWO_ACCOUNT_DELETION === "disabled") return false;
  const result = await db.query("SELECT FROM pg_trigger WHERE tgrelid='public.users'::regclass AND tgname='erase_confirmed_account' AND tgenabled IN ('O','A')");
  return result.rowCount === 1;
}

export async function GET() {
  if (!await getCurrentUser()) return reply({ error: "Сначала войдите в аккаунт." }, 401);
  if (!await enabled()) return reply({ available: false });
  await db.query("SELECT due_at FROM account_deletion_requests WHERE user_id::text = current_setting('app.user_id', true)");
  return reply({ available: true, days: deletionDays });
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return reply({ error: "Запрос отклонён." }, 403);
  const user = await getCurrentUser();
  if (!user) return reply({ error: "Сначала войдите в аккаунт." }, 401);
  if (!await enabled()) return reply({ error: "Сервис удаления пока недоступен." }, 503);
  if (!await consumeRateLimit("account-deletion:global", 1000, 3600) ||
      !await consumeRateLimit(`account-deletion:user:${user.id}`, 5, 3600)) return jsonTooManyRequests();
  const password = confirmedPassword(await readBoundedJson(request, 16 * 1024));
  if (!password) return reply({ error: "Проверьте пароль и подтвердите удаление." }, 400);
  const client = await db.connect();
  let released = false;
  try {
    await client.query("BEGIN");
    if (!await submitDeletion(client, user.id, password, verifyPassword)) {
      await client.query("ROLLBACK");
      return reply({ error: "Проверьте текущий пароль." }, 403);
    }
    await client.query("COMMIT");
    return reply({ accepted: true, days: deletionDays }, 202);
  } catch {
    await rollbackAndReleaseClient(client);
    released = true;
    return reply({ error: "Не удалось принять запрос. Попробуйте позже." }, 503);
  } finally {
    if (!released) client.release();
  }
}
