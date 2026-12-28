import type { Task } from "./board";
const esc = (v: string) =>
  v.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const fmt = (v: string) => v.split("-").reverse().join(".");
export const today = () =>
  new Date(Date.now() + 10800000).toISOString().slice(0, 10);

export function report(
  tasks: Task[],
  mode: "daily" | "end-of-day",
  date = today(),
) {
  const end = mode === "end-of-day";
  const groups: { done: boolean; text: string }[][] = [[], [], [], []];
  const titles = end
    ? ["Просроченные дела", "Срок сегодня"]
    : ["Просрочено", "Сегодня", "Завтра", "Ближайшие 7 дней"];
  const tokens = ["🔴", "🟠", "🟡", "🟢"];
  for (const task of [...tasks].sort(
    (a, b) =>
      (a.due_date ?? "z").localeCompare(b.due_date ?? "z") || a.id - b.id,
  )) {
    for (const item of [task, ...task.subtasks]) {
      if (!item.due_date) continue;
      const days = (Date.parse(item.due_date) - Date.parse(date)) / 86400000;
      // Completed tasks and subtasks must never appear in scheduled or test reports.
      if (item.completed || days > 7 || (end && days > 0)) continue;
      const index = days < 0 ? 0 : days === 0 ? 1 : days === 1 ? 2 : 3;
      const name = item.assignee || task.assignee || "Исполнитель не указан";
      const parent = item === task ? "" : " (задача: " + task.title + ")";
      const title = item.completed
        ? "<s>" + esc(item.title) + "</s>"
        : esc(item.title);
      const due = fmt(item.due_date);
      const text =
        (end && item !== task ? "↳ " : "📌 ") +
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
    : ["<b>" + heading + "</b>", ""];
  titles.forEach((title, i) => {
    const items = groups[i].sort((a, b) => Number(a.done) - Number(b.done));
    if (end && !items.length) return;
    lines.push(
      tokens[i] + " <b>" + title + "</b>",
      ...items.map((t) => t.text),
    );
    if (!items.length) lines.push("Нет задач");
    lines.push("");
  });
  lines.push('🔗 <a href="https://only-two.ru/tasks">Открыть Task Tracker</a>');
  return lines.join("\n");
}

// The daily report contains only escaped user text and our own Telegram HTML tags.
export function emailReport(tasks: Task[], date = today(), test = false) {
  const daily = report(tasks, "daily", date)!;
  const lines = daily.split("\n");
  const heading = lines.shift();
  const link = lines.pop();
  const sections = lines
    .map((line) => {
      if (!line) return "";
      const section = /^(🔴|🟠|🟡|🟢) <b>/.test(line);
      const style = section
        ? "margin:22px 0 6px;font-size:17px"
        : line === "Нет задач"
          ? "margin:0;color:#63788a"
          : "margin:0 0 9px";
      return '<p style="' + style + '">' + line + "</p>";
    })
    .join("");
  const html = `<!doctype html><html lang="ru"><body style="margin:0;background:#e8f1f7;color:#152637;font:15px/1.5 Arial,sans-serif">
  <div style="max-width:570px;margin:16px auto;padding:20px;background:white;border-radius:16px;overflow-wrap:anywhere">
    ${test ? "<b>ТЕСТОВОЕ ПИСЬМО</b>" : ""}
    <div style="font-size:19px">${heading}</div>${sections}
    <div style="border-top:1px solid #dce5ec;padding-top:14px;margin-top:22px">${link}</div>
  </div></body></html>`;
  const text =
    (test ? "ТЕСТОВОЕ ПИСЬМО\n\n" : "") +
    daily
      .replace(/<a href="([^"]+)">([^<]+)<\/a>/g, "$2 $1")
      .replaceAll("<s>", "✓ ")
      .replace(/<\/?[bs]>/g, "")
      .replaceAll("&lt;", "<")
      .replaceAll("&gt;", ">")
      .replaceAll("&amp;", "&");
  return { text, html };
}
