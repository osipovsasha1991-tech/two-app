import { createHash } from "node:crypto";
import type { Notice } from "./board";
import type { Settings } from "./delivery";

export function recipients(
  s: Settings,
  event: { message: string; personal: Notice[] },
) {
  const messages = new Map<string, string>();
  if (!event.message) return messages;
  if (s.chat) messages.set(String(s.chat), event.message);
  for (const notice of event.personal) {
    const person = s.personal?.people.find((p) => p.name === notice.assignee);
    if (
      !person?.chat ||
      person.paused ||
      person.chat === String(s.chat) ||
      !/^[1-9]\d{0,15}$/.test(person.chat)
    )
      continue;
    const previous = messages.get(person.chat);
    messages.set(
      person.chat,
      previous ? previous + "\n\n" + notice.text : notice.text,
    );
  }
  return messages;
}

// Only the already configured manager can receive all events. No invitation grants that role.
export function subscribe(
  s: Settings,
  chat: string,
  command: string,
  id: number,
) {
  const personal = s.personal;
  if (!personal || !/^[1-9]\d{0,15}$/.test(chat)) return;
  if (chat === String(s.chat))
    return "Осипов, вы уже получаете все изменения по задачам и подзадачам команды. Ссылки сотрудников остаются свободными до их подключения.";
  let person = personal.people.find((p) => p.chat === chat);
  if (person?.lastUpdate === id) return;
  const code = command.split(" ")[1];
  if (command === "/stop") {
    if (!person) return "У вас нет активной подписки.";
    person.paused = true;
    person.lastUpdate = id;
    return "Личные уведомления приостановлены. Для возобновления нажмите /start.";
  }
  if (code && !person) {
    const digest = createHash("sha256").update(code).digest("hex");
    person = personal.people.find((p) => !p.chat && p.digest === digest);
    if (!person || !(Date.parse(personal.expires) > Date.now()))
      return "Ссылка недействительна или уже использована. Запросите новую у руководителя.";
    person.chat = chat;
    delete person.digest;
  }
  if (!person)
    return "Откройте персональную ссылку от руководителя и нажмите «Запустить».";
  if (code && person.paused)
    return "Этот чат уже привязан. Чтобы возобновить свои уведомления, нажмите /start.";
  person.paused = false;
  person.lastUpdate = id;
  return (
    "✅ " +
    person.name +
    ", уведомления подключены. Сюда будут приходить изменения только по вашим задачам и подзадачам.\n\nПриостановить уведомления — /stop."
  );
}
