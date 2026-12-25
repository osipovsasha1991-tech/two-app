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
    if (
      k === "assignee" &&
      typeof v === "string" &&
      ["Бодров", "Гуков", "Осипов", "Чулисов"].includes(v)
    )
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
    task.subtasks.push({ ...base, id: board.nextSub++ });
    return {
      result: task,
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
  if (method === "DELETE") {
    if (isSub) task.subtasks = task.subtasks.filter((s) => s !== item);
    else board.tasks = items.filter((t) => t !== task);
    return {
      result: { ok: true },
      message:
        (isSub ? "Удалена подзадача: " : "Удалена задача: ") +
        item.title +
        parent,
    };
  }
  if (method !== "PATCH") throw new Invalid();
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
  return {
    result: task,
    message: details.length
      ? (isSub ? "Изменена подзадача: " : "Изменена задача: ") +
        item.title +
        parent +
        "\n" +
        details.join("\n")
      : "",
  };
}
