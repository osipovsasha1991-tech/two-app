import { normalizeCollectionDetails } from "./collection-core.mjs";

type Details = Record<string, string | number | boolean>;
export type List = { id: string; name: string };
export type Item = List & { listId: string; details: Details };
export type Row = List | Item;
export type Change = { before: Row | null; after: Row | null; deleteItems?: true };
export type Pending = Change & { key: string };
export type Snapshot = { scope: string; rows: Row[]; pending: Pending[] };

export const isItem = (row: Row): row is Item => "listId" in row;
export const target = (change: Change) => change.after ?? change.before!;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function parseRow(value: unknown): Row {
  if (!value || typeof value !== "object") throw Error("Проверьте данные покупки.");
  const {id, name, listId, details} = value as Item;
  if (typeof id !== "string" || !uuid.test(id) || typeof name !== "string" ||
      !name.trim() || name.trim().length > (listId === undefined ? 100 : 160))
    throw Error("Проверьте название.");
  if (listId === undefined) return {id, name:name.trim()};
  if (typeof listId !== "string" || !uuid.test(listId)) throw Error("Выберите список.");
  const result = normalizeCollectionDetails("shopping", details);
  if (!result.details) throw Error(result.error || "Проверьте данные товара.");
  // List membership is relational. A rename must not dirty every item.
  delete result.details.shoppingListId;
  delete result.details.listName;
  return {id, name:name.trim(), listId, details:result.details as Details};
}

export function parseChange(value: Record<string,unknown>): Change {
  const before = value.before === null ? null : parseRow(value.before);
  const after = value.after === null ? null : parseRow(value.after);
  if ((!before && !after) || (before && after && (before.id !== after.id ||
      isItem(before) !== isItem(after) || (isItem(before) && isItem(after) && before.listId !== after.listId))))
    throw Error("Проверьте изменения.");
  if (value.deleteItems !== undefined) {
    if (value.deleteItems !== true || !before || isItem(before) || after) throw Error("Проверьте удаление списка.");
    return {before, after, deleteItems:true};
  }
  return {before, after};
}

export function apply(rows: Row[], change: Change): Row[] {
  const {after} = change;
  const id = target(change).id;
  if (!after) return rows.filter(r => r.id !== id && !(change.deleteItems && isItem(r) && r.listId === id));
  return rows.some(r => r.id === id) ? rows.map(r => r.id === id ? after : r) : [...rows, after];
}

function fields(row: Row) {
  return JSON.stringify([row.name, isItem(row) && row.listId,
    isItem(row) && Object.entries(row.details).sort(([a],[b]) => a.localeCompare(b))]);
}

export function same(a: Row | null, b: Row | null) {
  return a === b || (!!a && !!b && a.id === b.id && fields(a) === fields(b));
}

// Merge only what the editor actually changed. Treat a quantity and its unit
// as one field, so concurrent edits cannot accidentally change the measure.
function merge(before: Item, after: Item, current: Item): Item | null {
  if (current.listId !== before.listId) return null;
  const result = {...current, details:{...current.details}};
  if (before.name !== after.name) {
    if (current.name !== before.name && current.name !== after.name) return null;
    result.name = after.name;
  }
  for (const group of [["quantity","unit"],["price","currency"],["store"],["purchaseDate"],["purchased"],["productCategory"]]) {
    const read = (item: Item) => JSON.stringify(group.map(k => item.details[k]));
    if (read(before) === read(after)) continue;
    if (read(current) !== read(before) && read(current) !== read(after)) return null;
    for (const key of group) {
      if (key in after.details) result.details[key] = after.details[key];
      else delete result.details[key];
    }
  }
  return result;
}

export type Resolution = "choose" | "rename" | "missing-list" | "not-empty";
export function reconcile(rows: Row[], change: Change): {change?: Change; error?: string; resolution?:Resolution} {
  const {before, after} = change;
  const row = target(change);
  const current = rows.find(r => r.id === row.id) ?? null;
  if (same(current, after)) return {}; // Response may have been lost after commit.
  if (after && isItem(after) && !rows.some(r => !isItem(r) && r.id === after.listId))
    return {error:"Список удалён на другом устройстве.",resolution:"missing-list"};
  if (after && !isItem(after) && rows.some(r => !isItem(r) && r.id !== after.id && r.name.toLowerCase() === after.name.toLowerCase()))
    return {error:"Список с таким названием уже есть.",resolution:"rename"};
  if (!after && !isItem(row) && !change.deleteItems && rows.some(r => isItem(r) && r.listId === row.id))
    return {error:"Сначала переместите или удалите товары из списка.",resolution:"not-empty"};
  if (same(current, before)) return {change};
  if (before && after && current && isItem(before) && isItem(after) && isItem(current)) {
    const merged = merge(before, after, current);
    if (merged) return same(merged, current) ? {} : {change:{before:current, after:merged}};
  }
  return {error:current ? "На другом устройстве запись изменили." : "На другом устройстве запись удалили.",resolution:"choose"};
}

export function projected({rows,pending}: Snapshot) {
  return pending.reduce((all, change) => apply(all, reconcile(all, change).change ?? change), rows);
}
