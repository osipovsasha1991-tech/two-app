import { getCurrentUser } from "@/lib/session";
import { db } from "@/lib/db";
import { verifyPassword } from "@/lib/auth";
import { consumeRateLimit, isSameOriginRequest, jsonTooManyRequests } from "@/lib/security";
import { readBoundedJson } from "@/lib/request-input.mjs";
import { sendEmail } from "@/lib/mailer";
import { deletionConfig, submitDeletion } from "@/lib/account-deletion-core.mjs";

const headers = { "Cache-Control": "private, no-store" };
const fail = (status: number, error: string) => Response.json({ error }, { status, headers });

export async function GET() {
  if (!(await getCurrentUser())) return fail(401, "Войдите в аккаунт.");
  const config = deletionConfig(process.env);
  return Response.json({ available: Boolean(config), days: config?.days }, { headers });
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return fail(403, "Запрос отклонён.");
  const user = await getCurrentUser();
  if (!user) return fail(401, "Войдите в аккаунт.");
  if (!(await consumeRateLimit("account-deletion:global", 200, 3600)) ||
      !(await consumeRateLimit(`account-deletion:user:${user.id}`, 3, 3600))) return jsonTooManyRequests();

  try {
    const result = await submitDeletion({
      config: deletionConfig(process.env),
      userId: user.id,
      body: await readBoundedJson(request, 4096),
      verify: async (password: string) => {
        const account = await db.query("SELECT password_hash FROM users WHERE id=$1", [user.id]);
        return Boolean(account.rows[0]) && verifyPassword(password, account.rows[0].password_hash);
      },
      deliver: sendEmail,
    });
    const { status, ...payload } = result;
    return Response.json(payload, { status, headers });
  } catch {
    return fail(503, "Не удалось подтвердить приём заявки. Проверьте связь.");
  }
}
