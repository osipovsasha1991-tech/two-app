import type { Task } from "./board";
const esc = (v: string) =>
  v.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const fmt = (v: string) => v.split("-").reverse().join(".");
export const today = () =>
  new Date(Date.now() + 10800000).toISOString().slice(0, 10);

export function report(
  tasks: Task[],
  mode: "email" | "daily" | "end-of-day",
  date = today(),
) {
  const mail = mode === "email",
    end = mode === "end-of-day";
  const groups: { done: boolean; text: string }[][] = [[], [], [], []];
  const titles = end
    ? ["Просроченные дела", "Срок сегодня"]
    : ["Просрочено", "Сегодня", "Завтра", "Ближайшие 7 дней"];
  const tokens = ["🔴", "🟠", "🟡", "🟢"];
  for (const task of [...tasks].sort(
    (a, b) =>
      (a.due_date ?? "z").localeCompare(b.due_date ?? "z") || a.id - b.id,
  )) {
    if (mail && task.completed) continue;
    for (const item of [task, ...task.subtasks]) {
      if (!item.due_date) continue;
      const days = (Date.parse(item.due_date) - Date.parse(date)) / 86400000;
      if (
        days > 7 ||
        (end && days > 0) ||
        (item.completed && (end || mail || days < 0))
      )
        continue;
      const index = days < 0 ? 0 : days === 0 ? 1 : days === 1 ? 2 : 3;
      const name = item.assignee || task.assignee || "Исполнитель не указан";
      const parent = item === task ? "" : " (задача: " + task.title + ")";
      const title = item.completed
        ? "<s>" + esc(item.title) + "</s>"
        : esc(item.title);
      const due = fmt(item.due_date);
      const text = mail
        ? (item === task ? "• " : "  ↳ ") +
          item.title +
          parent +
          " — " +
          name +
          " (срок: " +
          due +
          ")"
        : (end && item !== task ? "↳ " : "📌 ") +
          title +
          esc(parent) +
          " — <b>" +
          esc(name) +
          "</b>" +
          (end && days === 0 ? "" : " (срок: <b>" + due + "</b>)");
      groups[index].push({ done: item.completed, text });
    }
  }
  if (end && !groups[0].length && !groups[1].length) return null;
  const heading = "Отчёт по задачам на " + fmt(date) + " (Москва)";
  const lines = end
    ? [
        "<b>До конца рабочего дня осталось 2 часа</b>",
        "Незакрытые дела на " + fmt(date) + ":",
        "",
      ]
    : [mail ? heading : "<b>" + heading + "</b>", ""];
  titles.forEach((title, i) => {
    const items = groups[i].sort((a, b) => Number(a.done) - Number(b.done));
    if (end && !items.length) return;
    lines.push(
      mail ? title + ":" : tokens[i] + " <b>" + title + "</b>",
      ...items.map((t) => t.text),
    );
    if (!items.length) lines.push("Нет задач");
    lines.push("");
  });
  if (!mail)
    lines.push(
      '🔗 <a href="https://only-two.ru/tasks">Открыть Task Tracker</a>',
    );
  return lines.join("\n");
}
