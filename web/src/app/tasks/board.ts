export type Item = {
  id: number;
  title: string;
  assignee: string;
  completed: boolean;
  due_date: string | null;
};
export type Task = Item & {
  status: string;
  completion_comment: string | null;
  subtasks: Item[];
  history: {
    field: string;
    old_value: string | null;
    new_value: string | null;
    changed_at: string;
  }[];
};
export type Board = { tasks: Task[]; nextTask: number; nextSub: number };
export type Notice = { assignee: string; text: string };
export const coworkers = ["Бодров", "Гуков", "Чулисов"] as const;
export type Coworker = (typeof coworkers)[number];
const assignees: readonly string[] = [...coworkers, "Осипов"];

function assignment(item: Item, parent: string): Notice {
  const kind = parent ? "подзадача" : "задача";
  const date = item.due_date?.split("-").reverse().join(".") ?? "не указан";
  const state = item.completed
    ? "Выполнена"
    : "status" in item
      ? item.status
      : "В работе";
  return {
    assignee: item.assignee,
    text: `🆕 Вам назначена ${kind}\n\n${item.title}${parent}\nСрок — ${date}\nСтатус — ${state}`,
  };
}
export function initialize(tasks: Task[]): Board {
  return {
    tasks,
    nextTask: 1 + Math.max(0, ...tasks.map((t) => t.id)),
    nextSub:
      1 + Math.max(0, ...tasks.flatMap((t) => t.subtasks.map((s) => s.id))),
  };
}
const fields = {
  title: "Название",
  assignee: "Ответственный",
  due_date: "Срок исполнения",
  status: "Статус",
};
export class Invalid extends Error {}
function validate(b: Record<string, unknown>, sub: boolean) {
  for (const [k, v] of Object.entries(b)) {
    if (k === "title" && typeof v === "string" && v.trim() && v.length <= 500)
      continue;
    if (k === "assignee" && typeof v === "string" && assignees.includes(v))
      continue;
    if (
      k === "status" &&
      !sub &&
      ["В работе", "В ожидании информации", "Отложена"].includes(String(v)) &&
      typeof v === "string"
    )
      continue;
    if (
      k === "due_date" &&
      (v === null ||
        (typeof v === "string" &&
          /^\d{4}-\d{2}-\d{2}$/.test(v) &&
          Number.isFinite(Date.parse(v)) &&
          new Date(v).toISOString().slice(0, 10) === v))
    )
      continue;
    if (k === "completed" && typeof v === "boolean") continue;
    if (
      k === "completion_comment" &&
      !sub &&
      (v === null || (typeof v === "string" && v.length <= 10000))
    )
      continue;
    throw new Invalid("Неверное поле");
  }
}
export function change(
  board: Board,
  method: string,
  path: string,
  body: Record<string, unknown>,
) {
  const [kind, key, child] = path.split("/");
  const isSub = kind === "subtasks" || !!child;
  validate(body, isSub);
  const items = board.tasks;
  const task =
    kind === "tasks"
      ? items.find((t) => t.id === Number(key))
      : items.find((t) => t.subtasks.some((s) => s.id === Number(key)));
  const item =
    kind === "subtasks"
      ? task?.subtasks.find((s) => s.id === Number(key))
      : task;
  if (method === "POST") {
    if (typeof body.title !== "string" || (!body.assignee && !child))
      throw new Invalid();
    const base = {
      title: body.title.trim(),
      due_date: (body.due_date ?? null) as string | null,
      completed: false,
      assignee: String(body.assignee ?? task?.assignee),
    };
    if (path === "tasks") {
      const created: Task = {
        ...base,
        id: board.nextTask++,
        status: String(body.status ?? "В работе"),
        completion_comment: null,
        history: [],
        subtasks: [],
      };
      items.push(created);
      return {
        result: created,
        personal: [assignment(created, "")],
        message:
          "Создана задача: " +
          created.title +
          " — " +
          created.assignee +
          " · " +
          (created.due_date ?? "без срока") +
          " · " +
          created.status,
      };
    }
    if (!task || !child) throw new Invalid();
    const sub = { ...base, id: board.nextSub++ };
    task.subtasks.push(sub);
    return {
      result: task,
      personal: [assignment(sub, "\nОсновная задача: " + task.title)],
      message:
        "Создана подзадача: " +
        base.title +
        " — " +
        base.assignee +
        " · " +
        (base.due_date ?? "без срока") +
        "\nОсновная задача: " +
        task.title,
    };
  }
  if (!task || !item || child) throw new Invalid();
  const parent = isSub ? "\nОсновная задача: " + task.title : "";
  const actor = item.assignee || task.assignee;
  if (method === "DELETE") {
    const message =
      (isSub ? "Удалена подзадача: " : "Удалена задача: ") +
      item.title +
      parent;
    const personal: Notice[] = [{ assignee: actor, text: message }];
    if (!isSub) {
      for (const sub of task.subtasks) {
        if (sub.assignee && sub.assignee !== actor)
          personal.push({
            assignee: sub.assignee,
            text:
              "Удалена подзадача: " +
              sub.title +
              "\nОсновная задача: " +
              task.title,
          });
      }
    }
    if (isSub) task.subtasks = task.subtasks.filter((s) => s !== item);
    else board.tasks = items.filter((t) => t !== task);
    return {
      result: { ok: true },
      message,
      personal,
    };
  }
  if (method !== "PATCH") throw new Invalid();
  const oldTitle = item.title;
  const details: string[] = [];
  const now = new Date().toISOString();
  for (const [name, value] of Object.entries(body)) {
    const old = Reflect.get(item, name);
    const next = typeof value === "string" ? value.trim() : value;
    if (old === next) continue;
    const field = fields[name as keyof typeof fields];
    if (!isSub && field)
      task.history.unshift({
        field,
        old_value: old,
        new_value: next as string | null,
        changed_at: now,
      });
    const label =
      field ?? (name === "completed" ? "Выполнение" : "Комментарий");
    details.push(
      name === "completed"
        ? next
          ? "Выполнена"
          : "Снова в работе"
        : label + ": " + (old ?? "—") + " → " + (next ?? "—"),
    );
    Reflect.set(item, name, next);
  }
  const message = details.length
    ? (isSub ? "Изменена подзадача: " : "Изменена задача: ") +
      item.title +
      parent +
      "\n" +
      details.join("\n")
    : "";
  const current = item.assignee || task.assignee;
  const personal: Notice[] = [];
  if (message && actor !== current) {
    // Neither side of a transfer needs the other person's edits or prior comments.
    personal.push(
      {
        assignee: actor,
        text:
          (isSub ? "Подзадача" : "Задача") +
          " передана другому исполнителю: " +
          oldTitle +
          parent,
      },
      assignment(item, parent),
    );
  } else if (message) {
    personal.push({ assignee: current, text: "✏️ " + message });
  }
  return { result: task, message, personal };
}
