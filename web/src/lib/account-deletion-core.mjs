import { isValidEmail } from "./security-core.mjs";

// A request is accepted only after the configured operations inbox accepts it.
// No partner identifiers, free text, passwords or message recipients come from the form.
export function deletionConfig(env) {
  const days = Number(env.ACCOUNT_DELETION_DAYS);
  const inbox = env.ACCOUNT_DELETION_INBOX;
  if (!Number.isSafeInteger(days) || days < 1 || !isValidEmail(inbox) || /[<>,;:"()]/u.test(inbox)) return null;
  return { days, inbox };
}

export async function submitDeletion({ config, body, userId, verify, deliver }) {
  if (!config) return { status: 503, error: "Приём заявок временно недоступен." };
  if (!body || body.confirm !== true || body.days !== config.days ||
      typeof body.currentPassword !== "string" || !body.currentPassword ||
      new TextEncoder().encode(body.currentPassword).length > 72) {
    return { status: 400, error: "Проверьте пароль и подтвердите условия удаления." };
  }
  if (!(await verify(body.currentPassword))) return { status: 403, error: "Проверьте текущий пароль." };
  if (!/^[a-f0-9-]{36}$/i.test(userId)) throw new Error("Missing user identity");
  const receipt = await deliver({
    to: config.inbox,
    subject: "TWO · запрос на удаление аккаунта",
    html: `Проверенный запрос пользователя ${userId}. Срок обработки в днях — ${config.days}. Проверьте повторные заявки по идентификатору и подтвердите завершение пользователю.`,
  });
  if (!Array.isArray(receipt?.accepted) || !receipt.accepted.includes(config.inbox)) {
    return { status: 503, error: "Не удалось подтвердить приём заявки." };
  }
  return { status: 202, accepted: true, days: config.days };
}
