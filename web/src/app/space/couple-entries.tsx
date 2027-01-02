"use client";
import {useOfflineFetch} from "./offline-provider";
import {ShareButton} from "./smart-cards";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import AppDialog from "@/components/app-dialog";
import Image from "./offline-cover";
import { summarizeHabitProgress } from "@/lib/collection-core.mjs";
import { formatCurrencyAmount } from "@/lib/finance-core.mjs";
import { useUpdateBlocker } from "../pwa-activity";
import { formatTripDate } from "@/lib/trip-date-core.mjs";

type EntryKind = "plan" | "memory" | "collection" | "note" | "goal" | "habit";
export type CollectionCategory = "recipe" | "travel" | "shopping" | "date_idea" | "media" | "task" | "goal" | "place" | "link" | "custom" | "other";
type Entry = {
  id: string;
  kind: EntryKind;
  title: string;
  description: string;
  url: string | null;
  startsAt: string | null;
  completedAt: string | null;
  collectionCategory: CollectionCategory | null;
  shoppingListId?: string | null;
  shoppingListName?: string | null;
  taskListId?: string | null;
  taskListName?: string | null;
  updatedAt?: string;
  calendarEventId: string | null;
  calendarEventStartsAt: string | null;
  recipePhotoId?: string | null;
  sortOrder: number;
  details: Record<string, unknown>;
};
type ShoppingList = { id: string; name: string; itemCount: number; purchasedCount: number };
type TaskList = { id: string; name: string; taskCount: number; completedCount: number };
type HabitCompletion = { habitId: string; userId: string; completionDate: string };

type DetailDraft = Record<string, string>;

const emptyDetails: DetailDraft = { ingredients: "", method: "", recipeSteps: "", servings: "2", prepMinutes: "", recipeFavorite: "false", status: "want", country: "", city: "", startsOn: "", endsOn: "", places: "", hotels: "", transport: "", bookingUrls: "", budget: "", currency: "RUB", travelChecklist: "", listName: "Покупки", shoppingListId: "", quantity: "", unit: "", price: "", productCategory: "Продукты", mediaStatus: "want", location: "", estimatedCost: "", dueDate: "", priority: "normal", assignee: "both", taskListName: "Задачи", taskListId: "", taskStatus: "open", checklist: "", customCategory: "", placeCategory: "Другое", address: "", placeStatus: "want", placeFavorite: "false", linkCategory: "Другое", noteCategory: "Общее", notePinned: "false", goalProgress: "0", goalMilestones: "", habitFrequency: "daily", habitStartDate: "", habitCustomDays: "1,2,3,4,5,6,0" };

function lines(value: string) { return value.split(/\r?\n/u).map((item) => item.trim()).filter(Boolean); }
function localDateValue() {
  const parts = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function detailsFor(category: CollectionCategory, draft: DetailDraft, selectedShoppingListId?: string, selectedShoppingListName?: string, selectedTaskListId?: string, selectedTaskListName?: string) {
  if (category === "recipe") return {
    ingredients: lines(draft.ingredients).map((line) => { const [name = "", quantity = "", unit = ""] = line.split("|").map((part) => part.trim()); return { name, quantity, unit }; }),
    method: draft.method, steps: lines(draft.recipeSteps), servings: Number(draft.servings || 2), prepMinutes: draft.prepMinutes ? Number(draft.prepMinutes) : null, favorite: draft.recipeFavorite === "true", status: draft.status,
  };
  if (category === "travel") return {
    country: draft.country, city: draft.city, startsOn: draft.startsOn || null, endsOn: draft.endsOn || null,
    places: lines(draft.places), hotels: lines(draft.hotels), transport: lines(draft.transport), bookingUrls: lines(draft.bookingUrls),
    budget: draft.budget || null, currency: draft.currency, checklist: lines(draft.travelChecklist),
  };
  if (category === "shopping") return { listName: selectedShoppingListName || draft.listName, shoppingListId: selectedShoppingListId || draft.shoppingListId || undefined, quantity: draft.quantity, unit: draft.unit, price: draft.price || null, productCategory: draft.productCategory, currency: draft.currency };
  if (category === "media") return { mediaStatus: draft.mediaStatus };
  if (category === "date_idea") return { location: draft.location, estimatedCost: draft.estimatedCost || null, currency: draft.currency };
  if (category === "task" || category === "goal") return {
    dueDate: draft.dueDate || null, priority: draft.priority, assignee: draft.assignee, ...(category === "task" ? { listName: selectedTaskListName || draft.taskListName, taskListId: selectedTaskListId || draft.taskListId || undefined } : {}),
    status: draft.taskStatus,
    checklist: lines(draft.checklist).map((line) => ({ text: line.replace(/^\[[ xX]\]\s*/u, ""), done: /^\[x\]/iu.test(line) })),
  };
  if (category === "place") return { placeCategory: draft.placeCategory, address: draft.address, status: draft.placeStatus, favorite: draft.placeFavorite === "true" };
  if (category === "link") return { linkCategory: draft.linkCategory };
  if (category === "custom") return { customCategory: draft.customCategory };
  return {};
}

function sharedDetailsFor(kind: "note" | "goal" | "habit", draft: DetailDraft) {
  if (kind === "note") return { category: draft.noteCategory, pinned: draft.notePinned === "true" };
  if (kind === "goal") return {
    startsOn: draft.startsOn || null,
    dueDate: draft.dueDate || null,
    progress: Number(draft.goalProgress || 0),
    milestones: lines(draft.goalMilestones).map((line) => ({ text: line.replace(/^\[[ xX]\]\s*/u, ""), done: /^\[x\]/iu.test(line) })),
  };
  return {
    frequency: draft.habitFrequency,
    startDate: draft.habitStartDate || null,
    ...(draft.habitFrequency === "custom" ? { customDays: draft.habitCustomDays.split(",").map(Number).filter(Number.isInteger) } : {}),
  };
}

function draftFromSharedDetails(kind: "note" | "goal" | "habit", details: Record<string, unknown> | undefined): DetailDraft {
  const saved = details ?? {};
  const draft = { ...emptyDetails };
  if (kind === "note") {
    draft.noteCategory = typeof saved.category === "string" ? saved.category : "Общее";
    draft.notePinned = saved.pinned === true ? "true" : "false";
  } else if (kind === "goal") {
    draft.startsOn = typeof saved.startsOn === "string" ? saved.startsOn : "";
    draft.dueDate = typeof saved.dueDate === "string" ? saved.dueDate : "";
    draft.goalProgress = typeof saved.progress === "number" ? String(saved.progress) : "0";
    draft.goalMilestones = Array.isArray(saved.milestones) ? saved.milestones.map((item) => `${item?.done ? "[x]" : "[ ]"} ${String(item?.text ?? "")}`).join("\n") : "";
  } else {
    draft.habitFrequency = typeof saved.frequency === "string" ? saved.frequency : "daily";
    draft.habitStartDate = typeof saved.startDate === "string" ? saved.startDate : "";
    draft.habitCustomDays = Array.isArray(saved.customDays) ? saved.customDays.join(",") : "1,2,3,4,5,6,0";
  }
  return draft;
}

function draftFromDetails(category: CollectionCategory, details: Record<string, unknown> | undefined): DetailDraft {
  const saved = details ?? {};
  const stringify = (key: string, fallback = "") => typeof saved[key] === "string" || typeof saved[key] === "number" ? String(saved[key]) : fallback;
  const list = (key: string, map = (item: unknown) => String(item ?? "")) => Array.isArray(saved[key]) ? (saved[key] as unknown[]).map(map).join("\n") : "";
  const draft = { ...emptyDetails };
  if (category === "recipe") {
    draft.ingredients = list("ingredients", (item) => { const row = item as { name?: string; quantity?: string; unit?: string }; return `${row.name ?? ""} | ${row.quantity ?? ""} | ${row.unit ?? ""}`; });
    draft.method = stringify("method"); draft.recipeSteps = list("steps"); draft.servings = stringify("servings", "2"); draft.prepMinutes = stringify("prepMinutes"); draft.recipeFavorite = saved.favorite === true ? "true" : "false"; draft.status = stringify("status", "want");
  } else if (category === "travel") {
    for (const key of ["country", "city", "startsOn", "endsOn", "budget", "currency"] as const) draft[key] = stringify(key, draft[key]);
    draft.places = list("places"); draft.hotels = list("hotels"); draft.transport = list("transport"); draft.bookingUrls = list("bookingUrls"); draft.travelChecklist = list("checklist");
  } else if (category === "shopping") {
    for (const key of ["listName", "shoppingListId", "quantity", "unit", "price", "productCategory", "currency"] as const) draft[key] = stringify(key, draft[key]);
  } else if (category === "media") draft.mediaStatus = stringify("mediaStatus", "want");
  else if (category === "date_idea") { draft.location = stringify("location"); draft.estimatedCost = stringify("estimatedCost"); draft.currency = stringify("currency", "RUB"); }
  else if (category === "task" || category === "goal") {
    for (const key of ["dueDate", "priority", "assignee"] as const) draft[key] = stringify(key, draft[key]);
    draft.taskStatus = stringify("status", "open");
    if (category === "task") { draft.taskListName = stringify("listName", "Задачи"); draft.taskListId = stringify("taskListId"); }
    draft.checklist = list("checklist", (item) => `${(item as { done?: boolean }).done ? "[x]" : "[ ]"} ${String((item as { text?: string }).text ?? "")}`);
  } else if (category === "place") {
    draft.placeCategory = stringify("placeCategory", "Другое"); draft.address = stringify("address"); draft.placeStatus = stringify("status", "want"); draft.placeFavorite = saved.favorite === true ? "true" : "false";
  } else if (category === "link") draft.linkCategory = stringify("linkCategory", "Другое");
  else if (category === "custom") draft.customCategory = stringify("customCategory");
  return draft;
}

const categories: Array<{ id: CollectionCategory; label: string }> = [
  { id: "date_idea", label: "Идея для свидания" },
  { id: "recipe", label: "Рецепт" },
  { id: "travel", label: "Путешествие" },
  { id: "shopping", label: "Покупки" },
  { id: "media", label: "Книги и медиа" },
  { id: "task", label: "Задача" },
  { id: "goal", label: "Общая цель" },
  { id: "place", label: "Место" },
  { id: "link", label: "Ссылка" },
  { id: "custom", label: "Своя категория" },
  { id: "other", label: "Другое" },
];

const labels: Record<EntryKind, string> = {
  plan: "план",
  memory: "воспоминание",
  collection: "идею",
  note: "заметку",
  goal: "цель",
  habit: "привычку",
};

export default function CoupleEntries({ kind, title, shortcuts=false, onAddPhoto, compact = false, fixedCategory, focusEntryId, onFocused, currentUserId, members = [] }: { kind: EntryKind; title: string; shortcuts?:boolean; onAddPhoto?: () => void; compact?: boolean; fixedCategory?: CollectionCategory; focusEntryId?: string | null; onFocused?: () => void; currentUserId?: string; members?: Array<{ user_id: string; display_name: string | null }> }) {
  const fetch=useOfflineFetch();
  const [entries, setEntries] = useState<Entry[]>([]);
  const [shoppingLists, setShoppingLists] = useState<ShoppingList[]>([]);
  const [taskLists, setTaskLists] = useState<TaskList[]>([]);
  const [selectedShoppingListId, setSelectedShoppingListId] = useState("");
  const [selectedTaskListId, setSelectedTaskListId] = useState("");
  const [newShoppingListName, setNewShoppingListName] = useState("");
  const [newTaskListName, setNewTaskListName] = useState("");
  const [editingListId, setEditingListId] = useState<string | null>(null);
  const [editingListName, setEditingListName] = useState("");
  const [pendingDeleteList, setPendingDeleteList] = useState<ShoppingList | null>(null);
  const [editingTaskListId, setEditingTaskListId] = useState<string | null>(null);
  const [editingTaskListName, setEditingTaskListName] = useState("");
  const [pendingDeleteTaskList, setPendingDeleteTaskList] = useState<TaskList | null>(null);
  const [habitCompletions, setHabitCompletions] = useState<HabitCompletion[]>([]);
  const [habitDate, setHabitDate] = useState(localDateValue);
  const [ingredientSelection, setIngredientSelection] = useState<Record<string, number[]>>({});
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [url, setUrl] = useState("");
  const [startsAt, setStartsAt] = useState("");
  const [collectionCategory, setCollectionCategory] = useState<CollectionCategory>(fixedCategory ?? "date_idea");
  const [detailDraft, setDetailDraft] = useState<DetailDraft>(emptyDetails);
  const [createCalendarEvent, setCreateCalendarEvent] = useState(false);
  const [filter, setFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [shoppingListFilter, setShoppingListFilter] = useState(()=>typeof window!=="undefined"&&new URLSearchParams(location.search).get("shopping")||"all");
  const [taskListFilter, setTaskListFilter] = useState("all");
  const [editing, setEditing] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editDescription, setEditDescription] = useState("");
  const [editUrl, setEditUrl] = useState("");
  const [editCategory, setEditCategory] = useState<CollectionCategory>("date_idea");
  const [pendingDelete, setPendingDelete] = useState<Entry | null>(null);
  const [calendarEntry, setCalendarEntry] = useState<Entry | null>(null);
  const [calendarDateTime, setCalendarDateTime] = useState("");
  const [message, setMessage] = useState("");
  const compactPlans = compact && kind === "plan";
  const [stories,setStories]=useState(false);
  const [creatingEntry, setCreatingEntry] = useState(false);
  const [busy, setBusy] = useState(false);
  useUpdateBlocker(busy || !!editing || creatingEntry);

  const loadShoppingLists = useCallback(async () => {
    const response = await fetch("/api/couples/shopping-lists", { cache: "no-store" });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Не удалось загрузить списки покупок.");
    const lists = result.lists as ShoppingList[];
    setShoppingLists(lists);
    setSelectedShoppingListId((current) => current && lists.some((list) => list.id === current) ? current : lists[0]?.id ?? "");
  }, [fetch]);

  const loadTaskLists = useCallback(async () => {
    const response = await fetch("/api/couples/task-lists", { cache: "no-store" });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Не удалось загрузить списки задач.");
    const lists = result.lists as TaskList[];
    setTaskLists(lists);
    setSelectedTaskListId((current) => current && lists.some((list) => list.id === current) ? current : lists[0]?.id ?? "");
  }, [fetch]);

  const load = useCallback(async () => {
    const activeCategory = fixedCategory ?? (filter !== "all" ? filter : null);
    const category = kind === "collection" && activeCategory ? `&category=${encodeURIComponent(activeCategory)}` : "";
    const response = await fetch(`/api/couples/entries?kind=${kind}${category}`, { cache: "no-store" });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Не удалось загрузить записи.");
    setEntries(result.entries);
    setHabitCompletions(Array.isArray(result.habitCompletions) ? result.habitCompletions : []);
    if (kind === "collection" && (fixedCategory === "shopping" || fixedCategory === "recipe")) await loadShoppingLists();
    if (kind === "collection" && fixedCategory === "task") await loadTaskLists();
  }, [fetch, filter, fixedCategory, kind, loadShoppingLists, loadTaskLists]);

  useEffect(() => {
    let active = true;
    void Promise.resolve().then(load).catch((error: unknown) => {
      if (active) setMessage(error instanceof Error ? error.message : "Не удалось загрузить записи.");
    });
    return () => { active = false; };
  }, [load]);

  useEffect(()=>{
    const refresh=()=>{if(fixedCategory==="task")void load().catch(()=>setMessage("Не удалось обновить задачи."));};
    window.addEventListener("two:tasks-updated",refresh);
    return ()=>window.removeEventListener("two:tasks-updated",refresh);
  },[fixedCategory,load]);

  useEffect(() => {
    if (!focusEntryId || !entries.length) return;
    const target = document.getElementById(`collection-entry-${focusEntryId}`);
    if (!target) return;
    target.scrollIntoView({ behavior: "smooth", block: "center" });
    target.focus({ preventScroll: true });
    onFocused?.();
  }, [entries, focusEntryId, kind, onFocused]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const createsTravelEvent = kind === "collection" && collectionCategory === "travel" && Boolean(detailDraft.startsOn);
    const shouldCreateCalendarEvent = kind === "collection" && (createCalendarEvent || createsTravelEvent);
    const travelStart = createsTravelEvent ? new Date(`${detailDraft.startsOn}T09:00:00`).toISOString() : undefined;
    const calendarStart = startsAt ? new Date(startsAt).toISOString() : travelStart;
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/couples/entries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind,
          title: name,
          description,
          url: kind === "collection" ? url : undefined,
          collectionCategory: kind === "collection" ? collectionCategory : undefined,
          details: kind === "collection" ? detailsFor(collectionCategory, detailDraft, selectedShoppingListId, shoppingLists.find((list) => list.id === selectedShoppingListId)?.name, selectedTaskListId, taskLists.find((list) => list.id === selectedTaskListId)?.name)
            : ["note", "goal", "habit"].includes(kind) ? sharedDetailsFor(kind as "note" | "goal" | "habit", detailDraft) : undefined,
          createCalendarEvent: shouldCreateCalendarEvent,
          timeZone: shouldCreateCalendarEvent ? Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC" : undefined,
          startsAt: kind === "plan" || kind === "memory" ? (startsAt ? new Date(startsAt).toISOString() : undefined) : shouldCreateCalendarEvent ? calendarStart : undefined,
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Не удалось сохранить запись.");
      setName("");
      setDescription("");
      setUrl("");
      setStartsAt("");
      setCreateCalendarEvent(false);
      setDetailDraft({ ...emptyDetails });
      setMessage(shouldCreateCalendarEvent ? "Добавлено в коллекцию и календарь." : "Добавлено.");
      setCreatingEntry(false);
      await load();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Не удалось сохранить запись.");
    } finally {
      setBusy(false);
    }
  }

  async function update(entry: Entry, values: { title: string; description: string; url: string | null; collectionCategory?: CollectionCategory; completed?: boolean; details?: Record<string, unknown> }) {
    const response = await fetch("/api/couples/entries", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: entry.id,
        kind,
        title: values.title,
        description: values.description,
        url: values.url,
        startsAt: entry.startsAt,
        collectionCategory: values.collectionCategory,
        completed: values.completed ?? Boolean(entry.completedAt),
        details: values.details,
      }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Не удалось обновить запись.");
  }

  async function toggle(entry: Entry) {
    setBusy(true);
    setMessage("");
    try {
      await update(entry, {
        title: entry.title,
        description: entry.description,
        url: entry.url,
        collectionCategory: entry.collectionCategory ?? "date_idea",
        completed: !entry.completedAt,
        details: { ...(entry.details ?? {}), ...(entry.collectionCategory === "shopping" ? { purchased: !entry.completedAt } : {}), ...(["task", "goal"].includes(entry.collectionCategory ?? "") ? { status: entry.completedAt ? "open" : "done" } : {}) },
      });
      await load();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Не удалось обновить запись.");
    } finally {
      setBusy(false);
    }
  }

  function startEdit(entry: Entry) {
    setEditing(entry.id);
    setEditTitle(entry.title);
    setEditDescription(entry.description);
    setEditUrl(entry.url ?? "");
    setEditCategory(fixedCategory ?? entry.collectionCategory ?? "date_idea");
    const draft = kind === "collection" ? draftFromDetails(fixedCategory ?? entry.collectionCategory ?? "date_idea", entry.details) : ["note", "goal", "habit"].includes(kind) ? draftFromSharedDetails(kind as "note" | "goal" | "habit", entry.details) : { ...emptyDetails };
    if (entry.collectionCategory === "shopping") draft.shoppingListId = entry.shoppingListId ?? "";
    if (entry.collectionCategory === "task") draft.taskListId = entry.taskListId ?? "";
    setDetailDraft(draft);
  }

  async function saveEdit(entry: Entry) {
    setBusy(true);
    setMessage("");
    try {
      await update(entry, {
        title: editTitle,
        description: editDescription,
        url: editUrl || null,
        collectionCategory: editCategory,
        details: kind === "collection" ? detailsFor(editCategory, detailDraft, detailDraft.shoppingListId || selectedShoppingListId, shoppingLists.find((list) => list.id === (detailDraft.shoppingListId || selectedShoppingListId))?.name, detailDraft.taskListId || selectedTaskListId, taskLists.find((list) => list.id === (detailDraft.taskListId || selectedTaskListId))?.name)
          : ["note", "goal", "habit"].includes(kind) ? sharedDetailsFor(kind as "note" | "goal" | "habit", detailDraft) : undefined,
      });
      setEditing(null);
      await load();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Не удалось обновить запись.");
    } finally {
      setBusy(false);
    }
  }

  async function move(entry: Entry, direction: "up" | "down") {
    setBusy(true);
    try {
      const response = await fetch("/api/couples/entries", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "move", id: entry.id, direction }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Не удалось изменить порядок.");
      await load();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Не удалось изменить порядок.");
    } finally {
      setBusy(false);
    }
  }

  async function collectionAction(entry: Entry, action: string, extra: Record<string, unknown> = {}) {
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/couples/entries", {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, id: entry.id, ...extra }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Не удалось обновить запись.");
      if (action === "transfer-ingredients") setMessage(result.queued ? "Перенос ингредиентов в покупки сохранён. Обновим список при подключении." :
        `В список «${result.listName}» добавлено ингредиентов: ${result.count}.`);
      await load();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Не удалось обновить запись.");
    } finally { setBusy(false); }
  }

  async function clearCompletedShopping() {
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/couples/entries", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "clear-shopping-completed", shoppingListId: shoppingListFilter === "all" ? null : shoppingListFilter }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Не удалось очистить список.");
      setMessage(`Удалено купленных позиций: ${result.count}.`);
      await load();
    } catch (error) { setMessage(error instanceof Error ? error.message : "Не удалось очистить список."); }
    finally { setBusy(false); }
  }

  async function createShoppingList(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = newShoppingListName.trim();
    if (!name) return;
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/couples/shopping-lists", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Не удалось создать список.");
      setNewShoppingListName("");
      setSelectedShoppingListId(result.list.id);
      setShoppingListFilter(result.list.id);
      await load();
    } catch (error) { setMessage(error instanceof Error ? error.message : "Не удалось создать список."); }
    finally { setBusy(false); }
  }

  async function renameShoppingList(list: ShoppingList) {
    const name = editingListName.trim();
    if (!name) return;
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/couples/shopping-lists", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: list.id, name }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Не удалось изменить список.");
      setEditingListId(null);
      await load();
    } catch (error) { setMessage(error instanceof Error ? error.message : "Не удалось изменить список."); }
    finally { setBusy(false); }
  }

  async function deleteShoppingList(list: ShoppingList) {
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch(`/api/couples/shopping-lists?id=${encodeURIComponent(list.id)}`, { method: "DELETE" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Не удалось удалить список.");
      setPendingDeleteList(null);
      if (selectedShoppingListId === list.id) setSelectedShoppingListId("");
      if (shoppingListFilter === list.id) setShoppingListFilter("all");
      await load();
    } catch (error) { setMessage(error instanceof Error ? error.message : "Не удалось удалить список."); }
    finally { setBusy(false); }
  }

  async function createTaskList(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = newTaskListName.trim();
    if (!name) return;
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/couples/task-lists", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Не удалось создать список задач.");
      setNewTaskListName("");
      setSelectedTaskListId(result.list.id);
      setTaskListFilter(result.list.id);
      await load();
    } catch (error) { setMessage(error instanceof Error ? error.message : "Не удалось создать список задач."); }
    finally { setBusy(false); }
  }

  async function renameTaskList(list: TaskList) {
    const name = editingTaskListName.trim();
    if (!name) return;
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/couples/task-lists", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: list.id, name }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Не удалось изменить список задач.");
      setEditingTaskListId(null);
      await load();
    } catch (error) { setMessage(error instanceof Error ? error.message : "Не удалось изменить список задач."); }
    finally { setBusy(false); }
  }

  async function deleteTaskList(list: TaskList) {
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch(`/api/couples/task-lists?id=${encodeURIComponent(list.id)}`, { method: "DELETE" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Не удалось удалить список задач.");
      setPendingDeleteTaskList(null);
      if (selectedTaskListId === list.id) setSelectedTaskListId("");
      if (taskListFilter === list.id) setTaskListFilter("all");
      await load();
    } catch (error) { setMessage(error instanceof Error ? error.message : "Не удалось удалить список задач."); }
    finally { setBusy(false); }
  }

  async function toggleHabitCompletion(entry: Entry, completionDate = habitDate) {
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/couples/entries", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "toggle-habit-completion", id: entry.id, completionDate, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC" }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Не удалось отметить привычку.");
      setMessage(result.completed ? "Отметка сохранена." : "Отметка снята.");
      await load();
    } catch (error) { setMessage(error instanceof Error ? error.message : "Не удалось отметить привычку."); }
    finally { setBusy(false); }
  }

  function openCalendarEditor(entry: Entry) {
    const source = entry.calendarEventStartsAt || entry.startsAt;
    const date = source ? new Date(source) : typeof entry.details?.dueDate === "string" ? new Date(`${entry.details.dueDate}T19:00:00`) : new Date();
    if (!source) date.setHours(19, 0, 0, 0);
    const localDateTime = new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    setCalendarDateTime(localDateTime);
    setCalendarEntry(entry);
  }

  async function saveCalendarLink() {
    if (!calendarEntry || !calendarDateTime) return;
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/couples/entries", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "schedule-calendar", id: calendarEntry.id, startsAt: new Date(calendarDateTime).toISOString(), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC" }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Не удалось сохранить событие.");
      setCalendarEntry(null);
      setMessage("Событие календаря сохранено.");
      await load();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Не удалось сохранить событие.");
    } finally { setBusy(false); }
  }

  async function unlinkCalendarEvent() {
    if (!calendarEntry) return;
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/couples/entries", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "unlink-calendar", id: calendarEntry.id }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Не удалось убрать связь.");
      setCalendarEntry(null);
      setMessage("Связь убрана. Событие и запись сохранены.");
      await load();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Не удалось убрать связь.");
    } finally { setBusy(false); }
  }

  async function remove(entry: Entry) {
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch(`/api/couples/entries?id=${encodeURIComponent(entry.id)}&kind=${kind}`, { method: "DELETE" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Не удалось удалить запись.");
      setPendingDelete(null);
      await load();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Не удалось удалить запись.");
    } finally {
      setBusy(false);
    }
  }

  function detailInput(key: keyof DetailDraft, label: string, type = "text") {
    return <label key={key} className="grid gap-1 text-sm">{label}<input type={type} value={detailDraft[key] ?? ""} onChange={(event) => setDetailDraft((current) => ({ ...current, [key]: event.target.value }))} className="min-w-0 rounded-xl border border-[var(--color-control-border)] bg-[#fbfaf7] px-3 py-3" /></label>;
  }

  function detailTextarea(key: keyof DetailDraft, label: string, hint?: string) {
    return <label key={key} className="grid gap-1 text-sm">{label}<textarea value={detailDraft[key] ?? ""} onChange={(event) => setDetailDraft((current) => ({ ...current, [key]: event.target.value }))} rows={3} className="rounded-xl border border-[var(--color-control-border)] bg-[#fbfaf7] px-3 py-3" />{hint && <span className="text-xs text-[var(--color-text-secondary)]">{hint}</span>}</label>;
  }

  function renderDetailsFields(category: CollectionCategory) {
    if (category === "recipe") return <>
      {detailTextarea("ingredients", "Ингредиенты", "По одному в строке: название | количество | единица измерения.")}
      {detailTextarea("method", "Способ приготовления")}
      {detailTextarea("recipeSteps", "Шаги приготовления", "По одному шагу в строке.")}
      <div className="grid grid-cols-2 gap-3">{detailInput("servings", "Порций", "number")}{detailInput("prepMinutes", "Минут на приготовление", "number")}</div>
      <label className="flex items-center gap-3 text-sm"><input type="checkbox" checked={detailDraft.recipeFavorite === "true"} onChange={(event) => setDetailDraft((current) => ({ ...current, recipeFavorite: String(event.target.checked) }))} className="size-5 accent-[#29483A]" />В избранное</label>
      <label className="grid gap-1 text-sm">Статус<select value={detailDraft.status} onChange={(event) => setDetailDraft((current) => ({ ...current, status: event.target.value }))} className="rounded-xl border border-[var(--color-control-border)] bg-[#fbfaf7] px-3 py-3"><option value="want">Хотим приготовить</option><option value="made">Приготовили</option></select></label>
    </>;
    if (category === "travel") return <>
      <div className="grid grid-cols-2 gap-3">{detailInput("country", "Страна")}{detailInput("city", "Город")}</div>
      <div className="grid grid-cols-2 gap-3">{detailInput("startsOn", "Начало", "date")}{detailInput("endsOn", "Окончание", "date")}</div>
      {detailTextarea("places", "Места для посещения", "По одному месту в строке.")}
      {detailTextarea("hotels", "Отели", "По одному отелю в строке.")}
      {detailTextarea("transport", "Транспорт", "По одному варианту в строке.")}
      {detailTextarea("bookingUrls", "Ссылки на бронирования", "Только HTTP/HTTPS, по одной ссылке в строке.")}
      <div className="grid grid-cols-2 gap-3">{detailInput("budget", "Бюджет", "number")}<label className="grid gap-1 text-sm">Валюта<select value={detailDraft.currency} onChange={(event) => setDetailDraft((current) => ({ ...current, currency: event.target.value }))} className="rounded-xl border border-[var(--color-control-border)] bg-[#fbfaf7] px-3 py-3">{["RUB", "USD", "EUR", "KZT", "BYN", "TRY", "AED", "GEL"].map((currency) => <option key={currency}>{currency}</option>)}</select></label></div>
      {detailTextarea("travelChecklist", "Подготовка", "По одному пункту в строке.")}
    </>;
    if (category === "shopping") return <>
      <label className="grid gap-1 text-sm">Список покупок<select value={editing ? detailDraft.shoppingListId : selectedShoppingListId} onChange={(event) => { if (editing) setDetailDraft((current) => ({ ...current, shoppingListId: event.target.value })); else setSelectedShoppingListId(event.target.value); }} required className="rounded-xl border border-[var(--color-control-border)] bg-[#fbfaf7] px-3 py-3"><option value="">Выберите список</option>{shoppingLists.map((list) => <option key={list.id} value={list.id}>{list.name}</option>)}</select></label>
      <div className="grid grid-cols-2 gap-3">{detailInput("quantity", "Количество")}{detailInput("unit", "Единица")}</div>
      <div className="grid grid-cols-2 gap-3">{detailInput("price", "Цена", "number")}{detailInput("productCategory", "Категория товара")}</div>
      {detailInput("currency", "Валюта")}
    </>;
    if (category === "media") return <label className="grid gap-1 text-sm">Статус просмотра<select value={detailDraft.mediaStatus} onChange={(event) => setDetailDraft((current) => ({ ...current, mediaStatus: event.target.value }))} className="rounded-xl border border-[var(--color-control-border)] bg-[#fbfaf7] px-3 py-3"><option value="want">Хотим посмотреть</option><option value="watching">Смотрим</option><option value="watched">Посмотрели</option></select></label>;
    if (category === "date_idea") return <>
      {detailInput("location", "Место")}
      <div className="grid grid-cols-2 gap-3">{detailInput("estimatedCost", "Примерная стоимость", "number")}{detailInput("currency", "Валюта")}</div>
    </>;
    if (category === "task" || category === "goal") return <>
      {detailInput("dueDate", "Срок", "date")}
      {category === "task" && <label className="grid gap-1 text-sm">Список задач<select value={editing ? detailDraft.taskListId : selectedTaskListId} onChange={(event) => { if (editing) setDetailDraft((current) => ({ ...current, taskListId: event.target.value })); else setSelectedTaskListId(event.target.value); }} required className="rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-3"><option value="">Выберите список</option>{taskLists.map((list) => <option key={list.id} value={list.id}>{list.name}</option>)}</select></label>}
      <label className="grid gap-1 text-sm">Статус<select value={detailDraft.taskStatus} onChange={(event) => setDetailDraft((current) => ({ ...current, taskStatus: event.target.value }))} className="rounded-xl border border-[var(--color-control-border)] bg-[#fbfaf7] px-3 py-3"><option value="open">Открыто</option><option value="in_progress">В работе</option><option value="done">Выполнено</option></select></label>
      <label className="grid gap-1 text-sm">Приоритет<select value={detailDraft.priority} onChange={(event) => setDetailDraft((current) => ({ ...current, priority: event.target.value }))} className="rounded-xl border border-[var(--color-control-border)] bg-[#fbfaf7] px-3 py-3"><option value="low">Низкий</option><option value="normal">Обычный</option><option value="high">Высокий</option></select></label>
      <label className="grid gap-1 text-sm">Ответственный<select value={detailDraft.assignee} onChange={(event) => setDetailDraft((current) => ({ ...current, assignee: event.target.value }))} className="rounded-xl border border-[var(--color-control-border)] bg-[#fbfaf7] px-3 py-3"><option value="both">Оба участника</option>{members.map((member) => <option key={member.user_id} value={member.user_id}>{member.user_id === currentUserId ? "Я" : member.display_name || "Партнёр"}</option>)}</select></label>
      {detailTextarea("checklist", "Чек-лист", "По одному пункту в строке; при редактировании [x] сохраняет выполненный пункт.")}
    </>;
    if (category === "place") return <>
      {detailInput("placeCategory", "Категория места")}
      {detailInput("address", "Адрес")}
      <label className="grid gap-1 text-sm">Статус<select value={detailDraft.placeStatus} onChange={(event) => setDetailDraft((current) => ({ ...current, placeStatus: event.target.value }))} className="rounded-xl border border-[var(--color-control-border)] bg-[#fbfaf7] px-3 py-3"><option value="want">Хотим посетить</option><option value="visited">Посетили</option></select></label>
      <label className="flex items-center gap-3 text-sm"><input type="checkbox" checked={detailDraft.placeFavorite === "true"} onChange={(event) => setDetailDraft((current) => ({ ...current, placeFavorite: String(event.target.checked) }))} className="size-5 accent-[#29483A]" />В избранное</label>
    </>;
    if (category === "link") return detailInput("linkCategory", "Категория ссылки");
    if (category === "custom") return detailInput("customCategory", "Название пользовательской категории");
    return null;
  }

  function renderSharedDetailsFields(entryKind: "note" | "goal" | "habit") {
    if (entryKind === "note") return <>
      {detailInput("noteCategory", "Категория заметки")}
      <label className="flex items-center gap-3 text-sm"><input type="checkbox" checked={detailDraft.notePinned === "true"} onChange={(event) => setDetailDraft((current) => ({ ...current, notePinned: String(event.target.checked) }))} className="size-5 accent-[#29483A]" />Закрепить заметку</label>
    </>;
    if (entryKind === "goal") return <>
      <div className="grid grid-cols-2 gap-3">{detailInput("startsOn", "Начало", "date")}{detailInput("dueDate", "Срок", "date")}</div>
      <label className="grid gap-1 text-sm">Прогресс · {detailDraft.goalProgress}%<input type="range" min="0" max="100" step="1" value={detailDraft.goalProgress} onChange={(event) => setDetailDraft((current) => ({ ...current, goalProgress: event.target.value }))} className="accent-[#29483A]" /></label>
      {detailTextarea("goalMilestones", "Этапы цели", "По одному этапу в строке; префикс [x] отмечает завершённый этап.")}
      <p className="text-xs text-[var(--color-text-secondary)]">История изменения прогресса сохраняется автоматически.</p>
    </>;
    return <>
      <label className="grid gap-1 text-sm">Периодичность<select value={detailDraft.habitFrequency} onChange={(event) => setDetailDraft((current) => ({ ...current, habitFrequency: event.target.value }))} className="rounded-xl border border-[var(--color-control-border)] bg-[#fbfaf7] px-3 py-3"><option value="daily">Каждый день</option><option value="weekdays">По будням</option><option value="weekly">Раз в неделю</option><option value="custom">Выбрать дни недели</option></select></label>
      {detailInput("habitStartDate", "Начать с", "date")}
      {detailDraft.habitFrequency === "custom" && <fieldset className="grid gap-2"><legend className="text-sm">Дни недели</legend><div className="flex flex-wrap gap-2">{[[1,"Пн"],[2,"Вт"],[3,"Ср"],[4,"Чт"],[5,"Пт"],[6,"Сб"],[0,"Вс"]].map(([day,label]) => { const selected = detailDraft.habitCustomDays.split(",").includes(String(day)); return <label key={day} className="flex items-center gap-1 rounded-full border border-[var(--line)] px-3 py-2 text-sm"><input type="checkbox" checked={selected} onChange={(event) => setDetailDraft((current) => { const days = new Set(current.habitCustomDays.split(",").filter(Boolean)); if (event.target.checked) days.add(String(day)); else days.delete(String(day)); return { ...current, habitCustomDays: [...days].join(",") }; })} />{label}</label>; })}</div></fieldset>}
    </>;
  }

  function renderEntryDetails(entry: Entry) {
    const details = entry.details ?? {};
    const list = (key: string) => Array.isArray(details[key]) ? (details[key] as unknown[]).map((value) => String(value)).join(" · ") : "";
    if (entry.collectionCategory === "recipe") return <div className="mt-2 grid gap-2 text-sm text-[var(--color-text-secondary)]">
      <p className="font-medium text-[var(--color-text-primary)]">{String(details.servings || 2)} порции{details.prepMinutes !== undefined ? ` · ${String(details.prepMinutes)} мин.` : ""}{details.favorite === true ? " · ★ В избранном" : ""}</p>
      {Array.isArray(details.ingredients) && details.ingredients.length > 0 && <fieldset className="grid gap-1"><legend className="font-medium text-[var(--color-text-primary)]">Ингредиенты — выберите для покупок:</legend>{(details.ingredients as Array<{ name: string; quantity: string; unit: string }>).map((item, index) => {
        const selected = ingredientSelection[entry.id] ?? (details.ingredients as unknown[]).map((_, ingredientIndex) => ingredientIndex);
        return <label key={entry.id + "-ingredient-" + index} className="flex items-start gap-2"><input type="checkbox" checked={selected.includes(index)} onChange={(event) => setIngredientSelection((current) => { const next = new Set(current[entry.id] ?? (details.ingredients as unknown[]).map((_, ingredientIndex) => ingredientIndex)); if (event.target.checked) next.add(index); else next.delete(index); return { ...current, [entry.id]: [...next].sort((a, b) => a - b) }; })} className="mt-0.5 size-4 accent-[#29483A]" /><span>{item.name}{item.quantity ? " — " + item.quantity : ""}{item.unit ? " " + item.unit : ""}</span></label>;
      })}</fieldset>}
      {typeof details.method === "string" && details.method && <p className="whitespace-pre-wrap">{details.method}</p>}
      {Array.isArray(details.steps) && details.steps.length > 0 && <ol className="list-decimal space-y-1 pl-5">{(details.steps as unknown[]).map((step, index) => <li key={`${entry.id}-step-${index}`}>{String(step)}</li>)}</ol>}
      <p>{details.status === "made" ? "Приготовили" : "Хотим приготовить"}</p>
      {entry.url && <a href={entry.url} target="_blank" rel="noopener noreferrer" className="w-fit text-[var(--forest)] underline">Источник рецепта ↗</a>}
      {Array.isArray(details.ingredients) && details.ingredients.length > 0 && <div className="flex flex-wrap items-end gap-2"><label className="grid flex-1 gap-1 text-xs">Список<select aria-label="Список покупок для рецепта" value={selectedShoppingListId} onChange={(event) => setSelectedShoppingListId(event.target.value)} className="rounded-lg border border-[var(--line)] bg-[var(--paper)] px-3 py-2"><option value="">Выберите список</option>{shoppingLists.map((shoppingList) => <option key={shoppingList.id} value={shoppingList.id}>{shoppingList.name}</option>)}</select></label><button data-button-variant="primary" type="button" disabled={busy || !selectedShoppingListId || !(ingredientSelection[entry.id] ?? (details.ingredients as unknown[]).map((_, ingredientIndex) => ingredientIndex)).length} onClick={() => void collectionAction(entry, "transfer-ingredients", { shoppingListId: selectedShoppingListId, ingredientIndexes: ingredientSelection[entry.id] ?? (details.ingredients as unknown[]).map((_, ingredientIndex) => ingredientIndex) })} className="w-fit rounded-lg bg-[var(--forest)] px-3 py-2 text-sm text-white disabled:opacity-50">Перенести выбранное</button></div>}
      {!shoppingLists.length && <p className="text-xs">Сначала создайте список покупок в разделе «Покупки».</p>}
    </div>;
    if (entry.collectionCategory === "travel") return <div className="mt-2 grid gap-1 text-sm text-[var(--color-text-secondary)]">
      {Boolean(details.city || details.country) && <p>{[details.city, details.country].filter(Boolean).map(String).join(", ")}</p>}
      {Boolean(details.startsOn || details.endsOn) && <p>{typeof details.startsOn === "string" ? formatTripDate(details.startsOn) : "Дата не выбрана"} — {typeof details.endsOn === "string" ? formatTripDate(details.endsOn) : "дата не выбрана"}</p>}
      {list("places") && <p>Посетить: {list("places")}</p>}{list("hotels") && <p>Отели: {list("hotels")}</p>}{list("transport") && <p>Транспорт: {list("transport")}</p>}
      {details.budget !== undefined && <p>Бюджет: {formatCurrencyAmount(String(details.budget), String(details.currency || "RUB"))}</p>}
    </div>;
    if (entry.collectionCategory === "shopping") return <p className="mt-2 text-sm text-[var(--color-text-secondary)]">Список: {String(details.listName || "Покупки")}{details.quantity ? ` · ${String(details.quantity)} ${String(details.unit || "")}` : ""}{details.price !== undefined ? ` · ${formatCurrencyAmount(String(details.price), String(details.currency || "RUB"))}` : ""}{details.productCategory ? ` · ${String(details.productCategory)}` : ""}</p>;
    if (entry.collectionCategory === "media") {
      const ratings = details.ratings && typeof details.ratings === "object" ? details.ratings as Record<string, number> : {};
      const myRating = currentUserId ? ratings[currentUserId] : undefined;
      return <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-[var(--color-text-secondary)]">
        <span>{details.mediaStatus === "watched" ? "Посмотрели" : details.mediaStatus === "watching" ? "Смотрим" : "Хотим посмотреть"}</span>
      <span aria-label="Ваша оценка" className="flex gap-1">{[1, 2, 3, 4, 5].map((rating) => <button key={rating} type="button" disabled={busy || !currentUserId} onClick={() => void collectionAction(entry, "rate-media", { rating: myRating === rating ? null : rating })} aria-label={`Оценить на ${rating} из 5`} aria-pressed={myRating === rating} className={myRating === rating ? "text-[var(--color-accent)]" : "text-[var(--color-text-muted)]"}>★</button>)}</span>
        {Object.keys(ratings).length > 1 && <span>Оценки обоих участников</span>}
      </div>;
    }
    if (entry.collectionCategory === "date_idea") return <p className="mt-2 text-sm text-[var(--color-text-secondary)]">{[details.location, details.estimatedCost !== undefined ? formatCurrencyAmount(String(details.estimatedCost), String(details.currency || "RUB")) : null].filter(Boolean).join(" · ")}</p>;
    if (entry.collectionCategory === "task" || entry.collectionCategory === "goal") {
      const checklist = Array.isArray(details.checklist) ? details.checklist as Array<{ text: string; done: boolean }> : [];
      return <div className="mt-2 grid gap-2 text-sm text-[var(--color-text-secondary)]">
        {entry.collectionCategory === "task" && <p>Список: {String(details.listName || "Задачи")}</p>}{typeof details.dueDate === "string" && details.dueDate && <p>Срок: {details.dueDate}</p>}<p>Приоритет: {details.priority === "high" ? "Высокий" : details.priority === "low" ? "Низкий" : "Обычный"} · {details.status === "done" ? "Готово" : details.status === "in_progress" ? "В работе" : "Открыто"}</p><p>Ответственный: {details.assignee === "both" ? "Оба участника" : members.find((member) => member.user_id === details.assignee)?.display_name || "Участник пары"}</p>
        {checklist.map((item, index) => <label key={`${entry.id}-check-${index}`} className="flex items-center gap-2"><input type="checkbox" checked={item.done} disabled={busy} onChange={() => void collectionAction(entry, "toggle-checklist", { index })} className="size-4 accent-[#29483A]" />{item.text}</label>)}
      </div>;
    }
    if (entry.collectionCategory === "place") return <div className="mt-2 grid gap-1 text-sm text-[var(--color-text-secondary)]"><p>{String(details.placeCategory || "Другое")} · {details.status === "visited" ? "Посетили" : "Хотим посетить"}{details.favorite === true ? " · ★ В избранном" : ""}</p>{Boolean(details.address) && <><p>{String(details.address)}</p><a href={`https://maps.google.com/?q=${encodeURIComponent(String(details.address))}`} target="_blank" rel="noopener noreferrer" className="w-fit text-[var(--forest)] underline">Открыть адрес на карте ↗</a></>}</div>;
    if (entry.collectionCategory === "link") return <div className="mt-2 grid gap-1 text-sm text-[var(--color-text-secondary)]"><p>{String(details.linkCategory || "Другое")}</p>{entry.url && <a href={entry.url} target="_blank" rel="noopener noreferrer" className="w-fit break-all text-[var(--forest)] underline">Открыть ссылку ↗</a>}</div>;
    if (entry.collectionCategory === "custom") return <p className="mt-1 text-xs text-[var(--color-accent)]">{String(details.customCategory || "Своя категория")}</p>;
    return null;
  }

  function renderSharedEntryDetails(entry: Entry) {
    const details = entry.details ?? {};
    if (entry.kind === "note") return <p className="mt-2 text-xs text-[var(--color-accent)]">{String(details.category || "Общее")}{details.pinned === true ? " · Закреплено" : ""}</p>;
    if (entry.kind === "goal") {
      const progress = typeof details.progress === "number" ? details.progress : 0;
      const history = Array.isArray(details.history) ? details.history as Array<{ progress: number; changedAt: string }> : [];
      const milestones = Array.isArray(details.milestones) ? details.milestones as Array<{ text: string; done: boolean }> : [];
      return <div className="mt-2 grid gap-2 text-sm text-[var(--color-text-secondary)]"><p>{progress}% выполнено{entry.completedAt ? " · Цель достигнута" : ""}</p><div role="progressbar" aria-label={`Прогресс цели ${progress}%`} aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100} className="h-2 overflow-hidden rounded-full bg-white"><div className="h-full bg-[var(--forest)]" style={{ width: `${progress}%` }} /></div>{typeof details.startsOn === "string" && <p>Начало: {details.startsOn}</p>}{typeof details.dueDate === "string" && <p>Срок: {details.dueDate}</p>}{milestones.map((item, index) => <p key={`${entry.id}-milestone-${index}`}>{item.done ? "✓" : "○"} {item.text}</p>)}{history.length > 0 && <details><summary className="cursor-pointer text-[var(--forest)]">История прогресса · {history.length}</summary><ol className="mt-2 grid gap-1">{history.slice().reverse().map((item, index) => <li key={`${entry.id}-history-${index}`}>{item.progress}% · {new Date(item.changedAt).toLocaleString("ru-RU")}</li>)}</ol></details>}</div>;
    }
    if (entry.kind === "habit") {
      const frequency = typeof details.frequency === "string" ? details.frequency : "daily";
      const customDays = Array.isArray(details.customDays) ? details.customDays as number[] : [];
      const todayCompletion = habitCompletions.some((item) => item.habitId === entry.id && item.userId === currentUserId && item.completionDate === habitDate);
      const own = currentUserId ? summarizeHabitProgress(habitCompletions, entry.id, currentUserId, frequency, customDays, localDateValue()) : null;
      const partner = members.find((member) => member.user_id !== currentUserId);
      const partnerSummary = partner ? summarizeHabitProgress(habitCompletions, entry.id, partner.user_id, frequency, customDays, localDateValue()) : null;
      const history = habitCompletions.filter((item) => item.habitId === entry.id).slice().sort((left, right) => right.completionDate.localeCompare(left.completionDate));
      return <div className="mt-2 grid gap-2 text-sm text-[var(--color-text-secondary)]">
        <p>Ритм: {frequency === "daily" ? "каждый день" : frequency === "weekdays" ? "по будням" : frequency === "weekly" ? "раз в неделю" : "выбранные дни"}</p>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2"><p>Ваша серия: {own?.streak ?? 0} · за 30 дней {own?.completedLast30 ?? 0}/{own?.expectedLast30 ?? 0}</p>{partnerSummary && <p>{partner?.display_name || "Партнёр"}: серия {partnerSummary.streak} · за 30 дней {partnerSummary.completedLast30}/{partnerSummary.expectedLast30}</p>}</div>
        <label className="grid max-w-xs gap-1 text-xs">Дата отметки<input type="date" max={localDateValue()} value={habitDate} onChange={(event) => setHabitDate(event.target.value)} className="rounded-lg border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-sm" /></label>
        <button data-button-variant="primary" type="button" disabled={busy || !currentUserId} onClick={() => void toggleHabitCompletion(entry)} className="w-fit rounded-lg bg-[var(--forest)] px-3 py-2 text-sm text-white">{todayCompletion ? "Снять отметку за эту дату" : "Отметить выполнение"}</button>
        <details><summary className="cursor-pointer text-[var(--forest)]">История за год · {history.length} отметок пары</summary><div className="mt-2 grid gap-3 sm:grid-cols-2">{members.map((member) => <div key={member.user_id}><p className="font-medium">{member.user_id === currentUserId ? "Вы" : member.display_name || "Партнёр"}</p><ul className="mt-1 flex flex-wrap gap-1">{history.filter((item) => item.userId === member.user_id).map((item) => <li key={`${entry.id}-${item.userId}-${item.completionDate}`} className="rounded-full bg-[var(--paper)] px-2 py-1 text-xs">{new Date(`${item.completionDate}T00:00:00Z`).toLocaleDateString("ru-RU", { day: "numeric", month: "short", timeZone: "UTC" })}</li>)}</ul></div>)}</div></details>
      </div>;
    }
    return null;
  }

  const visibleEntries = entries.filter((entry) => {
    const matchesList = kind === "collection" && fixedCategory === "shopping" && shoppingListFilter !== "all"
      ? entry.shoppingListId === shoppingListFilter : true;
    const matchesTaskList = kind === "collection" && fixedCategory === "task" && taskListFilter !== "all"
      ? entry.taskListId === taskListFilter : true;
    const needle = search.trim().toLocaleLowerCase("ru-RU");
    const matchesSearch = !needle || [entry.title, entry.description, entry.url ?? "", JSON.stringify(entry.details ?? {})].join(" ").toLocaleLowerCase("ru-RU").includes(needle);
    const matchesFavorite = !favoritesOnly || entry.details?.favorite === true;
    return matchesList && matchesTaskList && matchesSearch && matchesFavorite;
  });

  const creationForm = (
    <>
      <form onSubmit={submit} className="mt-4 grid gap-3">
        <label className="grid gap-1 text-sm">
          Название
          <input required maxLength={160} value={name} onChange={(event) => setName(event.target.value)} className="rounded-xl border border-[var(--color-control-border)] bg-[#fbfaf7] px-3 py-3" />
        </label>
        <label className="grid gap-1 text-sm">
          {kind === "note" ? "Текст заметки" : "Описание"}
          <textarea maxLength={kind === "collection" ? 5000 : 10000} rows={compact ? 2 : 3} value={description} onChange={(event) => setDescription(event.target.value)} className="rounded-xl border border-[var(--color-control-border)] bg-[#fbfaf7] px-3 py-3" />
        </label>
        {(kind === "plan" || kind === "memory") && <label className="grid gap-1 text-sm">Дата и время<input type="datetime-local" value={startsAt} onChange={(event) => setStartsAt(event.target.value)} className="rounded-xl border border-[var(--color-control-border)] bg-[#fbfaf7] px-3 py-3" /></label>}
        {kind === "collection" && (
          <>
            {!fixedCategory && <label className="grid gap-1 text-sm">Раздел коллекции
              <select value={collectionCategory} onChange={(event) => setCollectionCategory(event.target.value as CollectionCategory)} className="rounded-xl border border-[var(--color-control-border)] bg-[#fbfaf7] px-3 py-3">
                {categories.map((category) => <option key={category.id} value={category.id}>{category.label}</option>)}
              </select>
            </label>}
            <div className="grid gap-3 rounded-xl border border-[#e4dfd4] bg-white/70 p-4">{renderDetailsFields(collectionCategory)}</div>
            <label className="grid gap-1 text-sm">Ссылка, если есть<input type="url" maxLength={2048} value={url} onChange={(event) => setUrl(event.target.value)} className="rounded-xl border border-[var(--color-control-border)] bg-[#fbfaf7] px-3 py-3" /></label>
            <label className="flex items-center gap-3 text-sm"><input type="checkbox" checked={createCalendarEvent} onChange={(event) => setCreateCalendarEvent(event.target.checked)} className="size-5 accent-[#29483A]" />Добавить событие в общий календарь</label>
            {createCalendarEvent && <label className="grid gap-1 text-sm">Дата и время<input required type="datetime-local" value={startsAt} onChange={(event) => setStartsAt(event.target.value)} className="rounded-xl border border-[var(--color-control-border)] bg-[#fbfaf7] px-3 py-3" /></label>}
          </>
        )}
        {["note", "goal", "habit"].includes(kind) && <div className="grid gap-3 rounded-xl border border-[#e4dfd4] bg-white/70 p-4">{renderSharedDetailsFields(kind as "note" | "goal" | "habit")}</div>}
        <button data-button-variant="primary" disabled={busy} className="rounded-xl bg-[var(--color-primary)] px-4 py-3 text-sm font-medium text-white disabled:opacity-60">Добавить {labels[kind]}</button>
      </form>
      {message && <p role="status" className="mt-3 text-sm text-[var(--color-error)]">{message}</p>}
    </>
  );

  if(shortcuts)return <div className="flex items-center gap-1 text-[var(--forest)]">
    <button type="button" className="min-h-11 px-1 font-medium" onClick={()=>setStories(true)}>Истории</button>
    <button type="button" aria-label="Записать историю" className="grid size-11 place-items-center" onClick={()=>{setMessage("");setCreatingEntry(true)}}>
      <svg aria-hidden="true" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round"><path d="M12 4H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-7M9 15l1-4 9-9 3 3-9 9Z"/></svg>
    </button>
    {stories&&<AppDialog title="Истории" onClose={()=>setStories(false)}><CoupleEntries kind="memory" title="Воспоминания"/></AppDialog>}
    {creatingEntry&&<AppDialog title="Записать историю" onClose={()=>setCreatingEntry(false)} closeDisabled={busy} showCloseButton>{creationForm}</AppDialog>}
    {message&&!creatingEntry&&<p role="status" className="text-sm">{message}</p>}
  </div>;
  return (
    <>
      <section className={`rounded-2xl border border-[#e4dfd4] bg-white/70 p-5 ${compact ? "mt-5" : "mt-8"}`}>
        <p className="eyebrow">ВАШ ОБЩИЙ МИР</p>
        <h2 className="mt-2 text-xl">{title}</h2>
        {kind === "collection" && (
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            {!fixedCategory && <label className="grid max-w-sm gap-1 text-sm">Показать<select value={filter} onChange={(event) => { setFilter(event.target.value); setShoppingListFilter("all"); }} className="rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-3"><option value="all">Всё из коллекции</option>{categories.map((category) => <option key={category.id} value={category.id}>{category.label}</option>)}</select></label>}
            {fixedCategory === "shopping" && shoppingLists.length > 0 && <label className="grid max-w-sm gap-1 text-sm">Показать список<select value={shoppingListFilter} onChange={(event) => { setShoppingListFilter(event.target.value); if (event.target.value !== "all") setSelectedShoppingListId(event.target.value); }} className="rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-3"><option value="all">Все списки</option>{shoppingLists.map((list) => <option key={list.id} value={list.id}>{list.name}</option>)}</select></label>}
            {fixedCategory === "task" && taskLists.length > 0 && <label className="grid max-w-sm gap-1 text-sm">Список задач<select value={taskListFilter} onChange={(event) => setTaskListFilter(event.target.value)} className="rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-3"><option value="all">Все задачи</option>{taskLists.map((list) => <option key={list.id} value={list.id}>{list.name}</option>)}</select></label>}
            {(fixedCategory === "recipe" || fixedCategory === "place") && <button type="button" aria-pressed={favoritesOnly} onClick={() => setFavoritesOnly((value) => !value)} className="w-fit self-end rounded-xl border border-[var(--line)] px-4 py-3 text-sm">{favoritesOnly ? "Показать всё" : "★ Избранное"}</button>}
            <label className="grid max-w-sm gap-1 text-sm">Поиск<input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Поиск по разделу" className="rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-3" /></label>
            {kind === "collection" && fixedCategory === "shopping" && shoppingListFilter !== "all" && entries.some((entry) => entry.shoppingListId === shoppingListFilter && (entry.completedAt || entry.details?.purchased === true)) && <button type="button" disabled={busy} onClick={() => void clearCompletedShopping()} className="w-fit self-end rounded-xl border border-[var(--line)] px-4 py-3 text-sm">Очистить купленное в списке</button>}
          </div>
        )}
        {fixedCategory === "shopping" && <section aria-label="Списки покупок" className="mt-4 grid gap-3 rounded-xl border border-[var(--line)] bg-[var(--paper)] p-4">
          <div className="flex flex-wrap gap-2">{shoppingLists.map((list) => {
            const progress = list.itemCount ? Math.round((list.purchasedCount / list.itemCount) * 100) : 0;
            return <article key={list.id} className={`min-w-0 flex-1 basis-56 rounded-xl border p-3 ${shoppingListFilter === list.id ? "border-[var(--gold)]" : "border-[var(--line)]"}`}>
              <ShareButton type="shopping" id={list.id}/>
              {editingListId === list.id ? <form onSubmit={(event) => { event.preventDefault(); void renameShoppingList(list); }} className="flex gap-2"><input aria-label="Новое название списка" maxLength={100} required value={editingListName} onChange={(event) => setEditingListName(event.target.value)} className="min-w-0 flex-1 rounded-lg border border-[var(--line)] bg-[var(--ivory)] px-2 py-2 text-sm" /><button data-button-variant="primary" disabled={busy} className="rounded-lg bg-[var(--forest)] px-3 py-2 text-xs text-white">Сохранить</button></form> : <button type="button" onClick={() => { setShoppingListFilter(list.id); setSelectedShoppingListId(list.id); }} className="w-full text-left"><span className="block font-medium text-[var(--ink)]">{list.name}</span><span className="mt-1 block text-xs text-[var(--muted)]">{list.purchasedCount} из {list.itemCount} куплено</span><span role="progressbar" aria-label={`Выполнено ${progress}%`} aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100} className="mt-2 block h-1.5 overflow-hidden rounded-full bg-[var(--ivory)]"><span className="block h-full bg-[var(--forest)]" style={{ width: `${progress}%` }} /></span></button>}
              <div className="mt-2 flex gap-3 text-xs"><button type="button" onClick={() => { setEditingListId(list.id); setEditingListName(list.name); }} className="text-[var(--forest)] underline">Переименовать</button><button type="button" onClick={() => setPendingDeleteList(list)} className="text-[var(--color-error)] underline">Удалить пустой список</button></div>
            </article>;
          })}</div>
          <form onSubmit={(event) => void createShoppingList(event)} className="flex flex-wrap gap-2"><input aria-label="Название нового списка покупок" maxLength={100} required value={newShoppingListName} onChange={(event) => setNewShoppingListName(event.target.value)} placeholder="Например, для дома" className="min-w-0 flex-1 rounded-xl border border-[var(--line)] bg-[var(--ivory)] px-3 py-3 text-sm" /><button data-button-variant="primary" disabled={busy} className="rounded-xl bg-[var(--forest)] px-4 py-3 text-sm font-medium text-white">Создать список</button></form>
          {!shoppingLists.length && <p className="text-sm text-[var(--muted)]">Создайте первый список, чтобы добавлять товары.</p>}
        </section>}
        {fixedCategory === "task" && <section aria-label="Списки задач" className="mt-4 grid gap-3 rounded-xl border border-[var(--line)] bg-[var(--paper)] p-4">
          <div className="flex flex-wrap gap-2">{taskLists.map((list) => <article key={list.id} className={`min-w-0 flex-1 basis-56 rounded-xl border p-3 ${taskListFilter === list.id ? "border-[var(--gold)]" : "border-[var(--line)]"}`}>
            {editingTaskListId === list.id ? <form onSubmit={(event) => { event.preventDefault(); void renameTaskList(list); }} className="flex gap-2"><input aria-label="Новое название списка задач" maxLength={100} required value={editingTaskListName} onChange={(event) => setEditingTaskListName(event.target.value)} className="min-w-0 flex-1 rounded-lg border border-[var(--line)] bg-[var(--ivory)] px-2 py-2 text-sm" /><button data-button-variant="primary" disabled={busy} className="rounded-lg bg-[var(--forest)] px-3 py-2 text-xs text-white">Сохранить</button></form> : <button type="button" onClick={() => setTaskListFilter(list.id)} className="w-full text-left"><span className="block font-medium text-[var(--ink)]">{list.name}</span><span className="mt-1 block text-xs text-[var(--muted)]">{list.completedCount} из {list.taskCount} выполнено</span></button>}
            <div className="mt-2 flex gap-3 text-xs"><button type="button" onClick={() => { setEditingTaskListId(list.id); setEditingTaskListName(list.name); }} className="text-[var(--forest)] underline">Переименовать</button><button type="button" onClick={() => setPendingDeleteTaskList(list)} className="text-[var(--color-error)] underline">Удалить пустой список</button></div>
          </article>)}</div>
          <form onSubmit={(event) => void createTaskList(event)} className="flex flex-wrap gap-2"><input aria-label="Название нового списка задач" maxLength={100} required value={newTaskListName} onChange={(event) => setNewTaskListName(event.target.value)} placeholder="Например, планы на отпуск" className="min-w-0 flex-1 rounded-xl border border-[var(--line)] bg-[var(--ivory)] px-3 py-3 text-sm" /><button data-button-variant="primary" disabled={busy} className="rounded-xl bg-[var(--forest)] px-4 py-3 text-sm font-medium text-white">Создать список</button></form>
          {!taskLists.length && <p className="text-sm text-[var(--muted)]">Создайте первый список, чтобы добавить задачу.</p>}
        </section>}
        {kind === "memory" ? <>
          <div className="mt-4 grid grid-cols-2 gap-2">
            {onAddPhoto && <button type="button" data-button-variant="primary" onClick={onAddPhoto}
              className="min-h-11 rounded-xl bg-[var(--forest)] px-2 py-2 text-sm text-white">Добавить фото</button>}
            <button type="button" aria-haspopup="dialog" className="min-h-11 rounded-xl border border-[var(--line)] px-2 py-2 text-sm text-[var(--forest)]"
              onClick={() => { setMessage(""); setCreatingEntry(true); }}>Записать историю</button>
          </div>
          {creatingEntry ? <AppDialog title="Записать историю" onClose={() => setCreatingEntry(false)} closeDisabled={busy} showCloseButton>
            {creationForm}
          </AppDialog> : message && <p role="status" className="mt-2 text-sm">{message}</p>}
        </> : compactPlans ? (
          <>
            <button type="button" aria-haspopup="dialog" data-button-variant="primary" className="mt-3 min-h-11 rounded-xl bg-[var(--forest)] px-4 py-2 text-sm font-medium text-white" onClick={() => { setMessage(""); setCreatingEntry(true); }}>Добавить план</button>
            {creatingEntry ? (
              <AppDialog title="Добавить план" closeButtonLabel="Закрыть окно плана" onClose={() => setCreatingEntry(false)} closeDisabled={busy}>
                {creationForm}
              </AppDialog>
            ) : message && <p role="status" className="mt-2 text-sm">{message}</p>}
          </>
        ) : <>
          <button type="button" aria-haspopup="dialog" className="two-entry-add" onClick={()=>{setMessage("");setCreatingEntry(true)}}>
            <span aria-hidden="true">＋</span> Добавить {labels[kind]}
          </button>
          {creatingEntry?<AppDialog title={"Добавить "+labels[kind]} onClose={()=>setCreatingEntry(false)} closeDisabled={busy} showCloseButton>
            {creationForm}
          </AppDialog>:message&&<p role="status" className="mt-2 text-sm">{message}</p>}
        </>}
        <ul className={compactPlans ? "mt-3 grid grid-cols-1 gap-2 empty:hidden" : "mt-5 grid gap-3"}>
          {visibleEntries.map((entry) => {
            const categoryLabel = categories.find((category) => category.id === entry.collectionCategory)?.label;
            const canComplete = kind === "plan" || kind === "goal" || (kind === "collection" && ["shopping", "task", "goal"].includes(entry.collectionCategory ?? ""));
            const categoryEntries = kind === "collection" ? entries.filter((item) => (item.collectionCategory ?? "date_idea") === (entry.collectionCategory ?? "date_idea")) : entries;
            const categoryIndex = categoryEntries.findIndex((item) => item.id === entry.id);
            return (
              <li id={`collection-entry-${entry.id}`} key={entry.id} tabIndex={kind === "collection" ? -1 : undefined} className={`rounded-xl bg-[var(--color-background)] ${compactPlans ? "px-3 py-2" : "p-3"} outline-none focus-visible:ring-2 focus-visible:ring-[var(--gold)]`}>
                {editing === entry.id ? (
                  <div className="grid gap-3">
                    <label className="grid gap-1 text-sm">Название<input value={editTitle} onChange={(event) => setEditTitle(event.target.value)} maxLength={160} className="rounded-lg border border-[var(--color-control-border)] bg-white px-3 py-2" /></label>
                    <label className="grid gap-1 text-sm">Описание<textarea value={editDescription} onChange={(event) => setEditDescription(event.target.value)} maxLength={10000} rows={3} className="rounded-lg border border-[var(--color-control-border)] bg-white px-3 py-2" /></label>
                    {kind === "collection" && !fixedCategory && <label className="grid gap-1 text-sm">Раздел<select value={editCategory} onChange={(event) => { const next = event.target.value as CollectionCategory; setEditCategory(next); setDetailDraft(draftFromDetails(next, {})); }} className="rounded-lg border border-[var(--color-control-border)] bg-white px-3 py-2">{categories.map((category) => <option key={category.id} value={category.id}>{category.label}</option>)}</select></label>}
                    {kind === "collection" && <div className="grid gap-3 rounded-xl border border-[#e4dfd4] bg-white/70 p-4">{renderDetailsFields(editCategory)}</div>}
                    {kind === "collection" && <label className="grid gap-1 text-sm">Ссылка<input type="url" value={editUrl} onChange={(event) => setEditUrl(event.target.value)} maxLength={2048} className="rounded-lg border border-[var(--color-control-border)] bg-white px-3 py-2" /></label>}
                    {["note", "goal", "habit"].includes(kind) && <div className="grid gap-3 rounded-xl border border-[#e4dfd4] bg-white/70 p-4">{renderSharedDetailsFields(kind as "note" | "goal" | "habit")}</div>}
                    <div className="flex gap-2"><button data-button-variant="primary" type="button" disabled={busy} onClick={() => void saveEdit(entry)} className="rounded-lg bg-[var(--color-primary)] px-3 py-2 text-sm text-white">Сохранить</button><button type="button" onClick={() => setEditing(null)} className="rounded-lg border border-[var(--color-control-border)] px-3 py-2 text-sm">Отмена</button></div>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1"><h3 className={`font-medium text-[var(--color-text-primary)] ${entry.completedAt ? "line-through opacity-60" : ""}`}>{entry.title}</h3>
                      {kind==="collection"? !["shopping","travel"].includes(entry.collectionCategory??"")&&<ShareButton compact id={entry.id} type={["task","goal","recipe","place","link","media"].includes(entry.collectionCategory??"")?entry.collectionCategory!:"collection"}/>:["note","habit","goal"].includes(kind)&&<ShareButton compact id={entry.id} type={kind}/>}</div>
                      {(entry.collectionCategory === "recipe" || entry.collectionCategory === "place") && entry.recipePhotoId && <button type="button" onClick={() => window.dispatchEvent(new CustomEvent("two:navigate", { detail: { tab: "memories", photoId: entry.recipePhotoId } }))} aria-label={`Открыть фотографию: ${entry.title}`} className="mt-3 block w-full"><Image src={`/api/couples/photos/${entry.recipePhotoId}`} alt={`Фотография: ${entry.title}`} width={960} height={640} unoptimized loading="lazy" className="max-h-64 w-full rounded-xl object-cover" /></button>}
                      {categoryLabel && <p className="mt-1 text-xs font-medium text-[var(--color-accent)]">{categoryLabel}</p>}
                      {entry.description && <p className="mt-1 whitespace-pre-wrap text-sm text-[var(--color-text-secondary)]">{entry.description}</p>}
                      {kind === "collection" && renderEntryDetails(entry)}
                      {["note", "goal", "habit"].includes(kind) && renderSharedEntryDetails(entry)}
                      {kind === "note" && entry.updatedAt && <p className="mt-2 text-xs text-[var(--color-text-secondary)]">Изменено {new Date(entry.updatedAt).toLocaleString("ru-RU")}</p>}
                      {entry.startsAt && <p className="mt-2 text-xs text-[var(--color-text-secondary)]">{new Date(entry.startsAt).toLocaleString("ru-RU")}</p>}
                      {entry.url && <a href={entry.url} target="_blank" rel="noreferrer" className="mt-2 inline-block break-all text-sm text-[var(--color-primary)] underline">Открыть ссылку</a>}
                      {kind === "collection" && <div className="mt-1 flex flex-wrap gap-2">
                        {entry.calendarEventId && <button type="button" className="text-sm text-[var(--color-primary)] underline" onClick={() => window.dispatchEvent(new CustomEvent("two:navigate", { detail: { tab: "calendar", eventId: entry.calendarEventId, eventDate: entry.calendarEventStartsAt } }))}>Открыть в календаре</button>}
                        <button type="button" className="text-sm text-[var(--color-primary)] underline" disabled={busy} onClick={() => openCalendarEditor(entry)}>{entry.calendarEventId ? "Изменить дату" : "Запланировать в календаре"}</button>
                      </div>}
                    </div>
                    <div className="entry-actions flex max-w-full flex-wrap items-start justify-end gap-1">
                      {kind === "collection" && <>
                        <button type="button" disabled={busy || categoryIndex === 0} onClick={() => void move(entry, "up")} aria-label="Переместить выше" className="rounded-lg border border-[var(--color-control-border)] px-2 py-1 text-sm disabled:opacity-40">↑</button>
                        <button type="button" disabled={busy || categoryIndex === categoryEntries.length - 1} onClick={() => void move(entry, "down")} aria-label="Переместить ниже" className="rounded-lg border border-[var(--color-control-border)] px-2 py-1 text-sm disabled:opacity-40">↓</button>
                      </>}
                      {canComplete && <button type="button" disabled={busy} onClick={() => void toggle(entry)} aria-label={entry.completedAt ? "Вернуть в активные" : entry.collectionCategory === "shopping" ? "Отметить купленным" : "Отметить выполненным"} className="rounded-lg border border-[var(--color-control-border)] px-2 py-1 text-sm">{entry.completedAt ? "↶" : entry.collectionCategory === "shopping" ? "Куплено" : "✓"}</button>}
                      <button type="button" disabled={busy} onClick={() => startEdit(entry)} aria-label="Изменить запись" className="rounded-lg border border-[var(--color-control-border)] px-2 py-1 text-sm">Изменить</button>
                      <button type="button" disabled={busy} onClick={() => setPendingDelete(entry)} aria-label="Удалить запись" className="rounded-lg border border-[var(--color-control-border)] px-2 py-1 text-sm">Удалить</button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
          {visibleEntries.length === 0 && <li className="py-3 text-sm text-[var(--color-text-secondary)]">Пока здесь пусто. Добавьте первую запись вместе.</li>}
        </ul>
      </section>
      {pendingDelete && <AppDialog title="Удалить запись?" description="Запись будет удалена из общего пространства." onClose={() => setPendingDelete(null)} closeDisabled={busy}>
        <div className="flex justify-end gap-3"><button type="button" disabled={busy} onClick={() => setPendingDelete(null)} className="rounded-xl border border-[var(--color-control-border)] px-4 py-3">Отмена</button><button data-button-variant="primary" type="button" disabled={busy} onClick={() => void remove(pendingDelete)} className="rounded-xl bg-[var(--color-primary)] px-4 py-3 text-white">Удалить</button></div>
      </AppDialog>}
      {pendingDeleteList && <AppDialog title="Удалить список покупок?" description="Удалить можно только пустой список. Товары останутся защищены от случайного удаления." onClose={() => setPendingDeleteList(null)} closeDisabled={busy}>
        <div className="grid gap-3"><p className="text-sm">{pendingDeleteList.name}</p><div className="flex justify-end gap-3"><button type="button" disabled={busy} onClick={() => setPendingDeleteList(null)} className="rounded-xl border border-[var(--line)] px-4 py-3">Отмена</button><button data-button-variant="primary" type="button" disabled={busy} onClick={() => void deleteShoppingList(pendingDeleteList)} className="rounded-xl bg-[var(--forest)] px-4 py-3 text-white">Удалить пустой список</button></div></div>
      </AppDialog>}
      {pendingDeleteTaskList && <AppDialog title="Удалить список задач?" description="Удалить можно только пустой список. Сначала переместите задачи в другой список." onClose={() => setPendingDeleteTaskList(null)} closeDisabled={busy}>
        <div className="grid gap-3"><p className="text-sm">{pendingDeleteTaskList.name}</p><div className="flex justify-end gap-3"><button type="button" disabled={busy} onClick={() => setPendingDeleteTaskList(null)} className="rounded-xl border border-[var(--line)] px-4 py-3">Отмена</button><button data-button-variant="primary" type="button" disabled={busy} onClick={() => void deleteTaskList(pendingDeleteTaskList)} className="rounded-xl bg-[var(--forest)] px-4 py-3 text-white">Удалить пустой список</button></div></div>
      </AppDialog>}
      {calendarEntry && <AppDialog title={calendarEntry.calendarEventId ? "Изменить событие" : "Запланировать в календаре"} description="Событие будет создано или обновлено в общем календаре. Повторный запуск не создаст дубликат." onClose={() => setCalendarEntry(null)} closeDisabled={busy}>
        <div className="grid gap-3">
          <label className="grid gap-1 text-sm">Дата и время<input required type="datetime-local" value={calendarDateTime} onChange={(event) => setCalendarDateTime(event.target.value)} className="rounded-xl border border-[var(--line)] bg-[var(--ivory)] px-3 py-3" /></label>
          <button data-button-variant="primary" type="button" disabled={busy || !calendarDateTime} onClick={() => void saveCalendarLink()} className="rounded-xl bg-[var(--forest)] px-4 py-3 text-sm font-medium text-white">{busy ? "Сохраняем…" : "Сохранить событие"}</button>
          {calendarEntry.calendarEventId && <button type="button" disabled={busy} onClick={() => void unlinkCalendarEvent()} className="rounded-xl border border-[var(--line)] px-4 py-3 text-sm">Убрать связь, оставив запись и событие</button>}
          <button type="button" disabled={busy} onClick={() => setCalendarEntry(null)} className="rounded-xl border border-[var(--line)] px-4 py-3 text-sm">Отмена</button>
        </div>
      </AppDialog>}
    </>
  );
}
