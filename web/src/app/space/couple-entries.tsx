"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import AppDialog from "@/components/app-dialog";
import Image from "next/image";

type EntryKind = "plan" | "memory" | "collection" | "note" | "goal" | "habit";
type CollectionCategory = "recipe" | "travel" | "shopping" | "date_idea" | "media" | "task" | "goal" | "custom" | "other";
type Entry = {
  id: string;
  kind: EntryKind;
  title: string;
  description: string;
  url: string | null;
  startsAt: string | null;
  completedAt: string | null;
  collectionCategory: CollectionCategory | null;
  calendarEventId: string | null;
  calendarEventStartsAt: string | null;
  recipePhotoId?: string | null;
  sortOrder: number;
  details: Record<string, unknown>;
};

type DetailDraft = Record<string, string>;

const emptyDetails: DetailDraft = { ingredients: "", method: "", status: "want", country: "", city: "", startsOn: "", endsOn: "", places: "", hotels: "", transport: "", bookingUrls: "", budget: "", currency: "RUB", travelChecklist: "", listName: "Покупки", quantity: "", unit: "", price: "", productCategory: "Продукты", mediaStatus: "want", location: "", estimatedCost: "", dueDate: "", priority: "normal", assignee: "both", checklist: "", customCategory: "" };

function lines(value: string) { return value.split(/\r?\n/u).map((item) => item.trim()).filter(Boolean); }

function detailsFor(category: CollectionCategory, draft: DetailDraft) {
  if (category === "recipe") return {
    ingredients: lines(draft.ingredients).map((line) => { const [name = "", quantity = "", unit = ""] = line.split("|").map((part) => part.trim()); return { name, quantity, unit }; }),
    method: draft.method, status: draft.status,
  };
  if (category === "travel") return {
    country: draft.country, city: draft.city, startsOn: draft.startsOn || null, endsOn: draft.endsOn || null,
    places: lines(draft.places), hotels: lines(draft.hotels), transport: lines(draft.transport), bookingUrls: lines(draft.bookingUrls),
    budget: draft.budget || null, currency: draft.currency, checklist: lines(draft.travelChecklist),
  };
  if (category === "shopping") return { listName: draft.listName, quantity: draft.quantity, unit: draft.unit, price: draft.price || null, productCategory: draft.productCategory, currency: draft.currency };
  if (category === "media") return { mediaStatus: draft.mediaStatus };
  if (category === "date_idea") return { location: draft.location, estimatedCost: draft.estimatedCost || null, currency: draft.currency };
  if (category === "task" || category === "goal") return {
    dueDate: draft.dueDate || null, priority: draft.priority, assignee: draft.assignee,
    checklist: lines(draft.checklist).map((text) => ({ text, done: false })),
  };
  if (category === "custom") return { customCategory: draft.customCategory };
  return {};
}

function draftFromDetails(category: CollectionCategory, details: Record<string, unknown> | undefined): DetailDraft {
  const saved = details ?? {};
  const stringify = (key: string, fallback = "") => typeof saved[key] === "string" || typeof saved[key] === "number" ? String(saved[key]) : fallback;
  const list = (key: string, map = (item: unknown) => String(item ?? "")) => Array.isArray(saved[key]) ? (saved[key] as unknown[]).map(map).join("\n") : "";
  const draft = { ...emptyDetails };
  if (category === "recipe") {
    draft.ingredients = list("ingredients", (item) => { const row = item as { name?: string; quantity?: string; unit?: string }; return `${row.name ?? ""} | ${row.quantity ?? ""} | ${row.unit ?? ""}`; });
    draft.method = stringify("method"); draft.status = stringify("status", "want");
  } else if (category === "travel") {
    for (const key of ["country", "city", "startsOn", "endsOn", "budget", "currency"] as const) draft[key] = stringify(key, draft[key]);
    draft.places = list("places"); draft.hotels = list("hotels"); draft.transport = list("transport"); draft.bookingUrls = list("bookingUrls"); draft.travelChecklist = list("checklist");
  } else if (category === "shopping") {
    for (const key of ["listName", "quantity", "unit", "price", "productCategory", "currency"] as const) draft[key] = stringify(key, draft[key]);
  } else if (category === "media") draft.mediaStatus = stringify("mediaStatus", "want");
  else if (category === "date_idea") { draft.location = stringify("location"); draft.estimatedCost = stringify("estimatedCost"); draft.currency = stringify("currency", "RUB"); }
  else if (category === "task" || category === "goal") {
    for (const key of ["dueDate", "priority", "assignee"] as const) draft[key] = stringify(key, draft[key]);
    draft.checklist = list("checklist", (item) => String((item as { text?: string }).text ?? ""));
  } else if (category === "custom") draft.customCategory = stringify("customCategory");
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

export default function CoupleEntries({ kind, title, compact = false, focusEntryId, onFocused, currentUserId, members = [] }: { kind: EntryKind; title: string; compact?: boolean; focusEntryId?: string | null; onFocused?: () => void; currentUserId?: string; members?: Array<{ user_id: string; display_name: string | null }> }) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [url, setUrl] = useState("");
  const [startsAt, setStartsAt] = useState("");
  const [collectionCategory, setCollectionCategory] = useState<CollectionCategory>("date_idea");
  const [detailDraft, setDetailDraft] = useState<DetailDraft>(emptyDetails);
  const [createCalendarEvent, setCreateCalendarEvent] = useState(false);
  const [filter, setFilter] = useState("all");
  const [shoppingListFilter, setShoppingListFilter] = useState("all");
  const [editing, setEditing] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editDescription, setEditDescription] = useState("");
  const [editUrl, setEditUrl] = useState("");
  const [editCategory, setEditCategory] = useState<CollectionCategory>("date_idea");
  const [pendingDelete, setPendingDelete] = useState<Entry | null>(null);
  const [calendarEntry, setCalendarEntry] = useState<Entry | null>(null);
  const [calendarDateTime, setCalendarDateTime] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const category = kind === "collection" && filter !== "all" ? `&category=${encodeURIComponent(filter)}` : "";
    const response = await fetch(`/api/couples/entries?kind=${kind}${category}`, { cache: "no-store" });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Не удалось загрузить записи.");
    setEntries(result.entries);
  }, [filter, kind]);

  useEffect(() => {
    let active = true;
    void Promise.resolve().then(load).catch((error: unknown) => {
      if (active) setMessage(error instanceof Error ? error.message : "Не удалось загрузить записи.");
    });
    return () => { active = false; };
  }, [load]);

  useEffect(() => {
    if (!focusEntryId || kind !== "collection" || !entries.length) return;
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
          details: kind === "collection" ? detailsFor(collectionCategory, detailDraft) : undefined,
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
        details: { ...(entry.details ?? {}), ...(entry.collectionCategory === "shopping" ? { purchased: !entry.completedAt } : {}) },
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
    setEditCategory(entry.collectionCategory ?? "date_idea");
    setDetailDraft(draftFromDetails(entry.collectionCategory ?? "date_idea", entry.details));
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
        details: detailsFor(editCategory, detailDraft),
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
      if (action === "transfer-ingredients") setMessage(`В список «${entry.title}» добавлено ингредиентов: ${result.count}.`);
      await load();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Не удалось обновить запись.");
    } finally { setBusy(false); }
  }

  async function clearCompletedShopping() {
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/couples/entries", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "clear-shopping-completed" }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Не удалось очистить список.");
      setMessage(`Удалено купленных позиций: ${result.count}.`);
      await load();
    } catch (error) { setMessage(error instanceof Error ? error.message : "Не удалось очистить список."); }
    finally { setBusy(false); }
  }

  function openCalendarEditor(entry: Entry) {
    const source = entry.calendarEventStartsAt || entry.startsAt;
    const date = source ? new Date(source) : new Date();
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
    return <label key={key} className="grid gap-1 text-sm">{label}<input type={type} value={detailDraft[key] ?? ""} onChange={(event) => setDetailDraft((current) => ({ ...current, [key]: event.target.value }))} className="min-w-0 rounded-xl border border-[#d8d2c5] bg-[#fbfaf7] px-3 py-3" /></label>;
  }

  function detailTextarea(key: keyof DetailDraft, label: string, hint?: string) {
    return <label key={key} className="grid gap-1 text-sm">{label}<textarea value={detailDraft[key] ?? ""} onChange={(event) => setDetailDraft((current) => ({ ...current, [key]: event.target.value }))} rows={3} className="rounded-xl border border-[#d8d2c5] bg-[#fbfaf7] px-3 py-3" />{hint && <span className="text-xs text-[#77776f]">{hint}</span>}</label>;
  }

  function renderDetailsFields(category: CollectionCategory) {
    if (category === "recipe") return <>
      {detailTextarea("ingredients", "Ингредиенты", "По одному в строке: название | количество | единица измерения.")}
      {detailTextarea("method", "Способ приготовления")}
      <label className="grid gap-1 text-sm">Статус<select value={detailDraft.status} onChange={(event) => setDetailDraft((current) => ({ ...current, status: event.target.value }))} className="rounded-xl border border-[#d8d2c5] bg-[#fbfaf7] px-3 py-3"><option value="want">Хотим приготовить</option><option value="made">Приготовили</option></select></label>
    </>;
    if (category === "travel") return <>
      <div className="grid grid-cols-2 gap-3">{detailInput("country", "Страна")}{detailInput("city", "Город")}</div>
      <div className="grid grid-cols-2 gap-3">{detailInput("startsOn", "Начало", "date")}{detailInput("endsOn", "Окончание", "date")}</div>
      {detailTextarea("places", "Места для посещения", "По одному месту в строке.")}
      {detailTextarea("hotels", "Отели", "По одному отелю в строке.")}
      {detailTextarea("transport", "Транспорт", "По одному варианту в строке.")}
      {detailTextarea("bookingUrls", "Ссылки на бронирования", "Только HTTP/HTTPS, по одной ссылке в строке.")}
      <div className="grid grid-cols-2 gap-3">{detailInput("budget", "Бюджет", "number")}<label className="grid gap-1 text-sm">Валюта<select value={detailDraft.currency} onChange={(event) => setDetailDraft((current) => ({ ...current, currency: event.target.value }))} className="rounded-xl border border-[#d8d2c5] bg-[#fbfaf7] px-3 py-3">{["RUB", "USD", "EUR", "KZT", "BYN", "TRY", "AED", "GEL"].map((currency) => <option key={currency}>{currency}</option>)}</select></label></div>
      {detailTextarea("travelChecklist", "Подготовка", "По одному пункту в строке.")}
    </>;
    if (category === "shopping") return <>
      {detailInput("listName", "Название списка")}
      <div className="grid grid-cols-2 gap-3">{detailInput("quantity", "Количество")}{detailInput("unit", "Единица")}</div>
      <div className="grid grid-cols-2 gap-3">{detailInput("price", "Цена", "number")}{detailInput("productCategory", "Категория товара")}</div>
      {detailInput("currency", "Валюта")}
    </>;
    if (category === "media") return <label className="grid gap-1 text-sm">Статус просмотра<select value={detailDraft.mediaStatus} onChange={(event) => setDetailDraft((current) => ({ ...current, mediaStatus: event.target.value }))} className="rounded-xl border border-[#d8d2c5] bg-[#fbfaf7] px-3 py-3"><option value="want">Хотим посмотреть</option><option value="watching">Смотрим</option><option value="watched">Посмотрели</option></select></label>;
    if (category === "date_idea") return <>
      {detailInput("location", "Место")}
      <div className="grid grid-cols-2 gap-3">{detailInput("estimatedCost", "Примерная стоимость", "number")}{detailInput("currency", "Валюта")}</div>
    </>;
    if (category === "task" || category === "goal") return <>
      {detailInput("dueDate", "Срок", "date")}
      <label className="grid gap-1 text-sm">Приоритет<select value={detailDraft.priority} onChange={(event) => setDetailDraft((current) => ({ ...current, priority: event.target.value }))} className="rounded-xl border border-[#d8d2c5] bg-[#fbfaf7] px-3 py-3"><option value="low">Низкий</option><option value="normal">Обычный</option><option value="high">Высокий</option></select></label>
      <label className="grid gap-1 text-sm">Ответственный<select value={detailDraft.assignee} onChange={(event) => setDetailDraft((current) => ({ ...current, assignee: event.target.value }))} className="rounded-xl border border-[#d8d2c5] bg-[#fbfaf7] px-3 py-3"><option value="both">Оба участника</option>{members.map((member) => <option key={member.user_id} value={member.user_id}>{member.user_id === currentUserId ? "Я" : member.display_name || "Партнёр"}</option>)}</select></label>
      {detailTextarea("checklist", "Чек-лист", "По одному пункту в строке.")}
    </>;
    if (category === "custom") return detailInput("customCategory", "Название пользовательской категории");
    return null;
  }

  function renderEntryDetails(entry: Entry) {
    const details = entry.details ?? {};
    const list = (key: string) => Array.isArray(details[key]) ? (details[key] as unknown[]).map((value) => String(value)).join(" · ") : "";
    if (entry.collectionCategory === "recipe") return <div className="mt-2 grid gap-2 text-sm text-[#77776f]">
      {Array.isArray(details.ingredients) && details.ingredients.length > 0 && <p><span className="font-medium text-[#263b32]">Ингредиенты:</span> {(details.ingredients as Array<{ name: string; quantity: string; unit: string }>).map((item) => `${item.name}${item.quantity ? ` — ${item.quantity}` : ""}${item.unit ? ` ${item.unit}` : ""}`).join("; ")}</p>}
      {typeof details.method === "string" && details.method && <p className="whitespace-pre-wrap">{details.method}</p>}
      <p>{details.status === "made" ? "Приготовили" : "Хотим приготовить"}</p>
      {Array.isArray(details.ingredients) && details.ingredients.length > 0 && <button type="button" disabled={busy} onClick={() => void collectionAction(entry, "transfer-ingredients")} className="w-fit text-sm text-[#29483a] underline">Перенести ингредиенты в список покупок</button>}
    </div>;
    if (entry.collectionCategory === "travel") return <div className="mt-2 grid gap-1 text-sm text-[#77776f]">
      {Boolean(details.city || details.country) && <p>{[details.city, details.country].filter(Boolean).map(String).join(", ")}</p>}
      {Boolean(details.startsOn || details.endsOn) && <p>{String(details.startsOn || "Дата не выбрана")} — {String(details.endsOn || "дата не выбрана")}</p>}
      {list("places") && <p>Посетить: {list("places")}</p>}{list("hotels") && <p>Отели: {list("hotels")}</p>}{list("transport") && <p>Транспорт: {list("transport")}</p>}
      {details.budget !== undefined && <p>Бюджет: {String(details.budget)} {String(details.currency || "RUB")}</p>}
    </div>;
    if (entry.collectionCategory === "shopping") return <p className="mt-2 text-sm text-[#77776f]">Список: {String(details.listName || "Покупки")}{details.quantity ? ` · ${String(details.quantity)} ${String(details.unit || "")}` : ""}{details.price !== undefined ? ` · ${String(details.price)} ${String(details.currency || "RUB")}` : ""}{details.productCategory ? ` · ${String(details.productCategory)}` : ""}</p>;
    if (entry.collectionCategory === "media") {
      const ratings = details.ratings && typeof details.ratings === "object" ? details.ratings as Record<string, number> : {};
      const myRating = currentUserId ? ratings[currentUserId] : undefined;
      return <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-[#77776f]">
        <span>{details.mediaStatus === "watched" ? "Посмотрели" : details.mediaStatus === "watching" ? "Смотрим" : "Хотим посмотреть"}</span>
        <span aria-label="Ваша оценка" className="flex gap-1">{[1, 2, 3, 4, 5].map((rating) => <button key={rating} type="button" disabled={busy || !currentUserId} onClick={() => void collectionAction(entry, "rate-media", { rating: myRating === rating ? null : rating })} aria-label={`Оценить на ${rating} из 5`} className={myRating === rating ? "text-[#9a7941]" : "text-[#b8b2a7]"}>★</button>)}</span>
        {Object.keys(ratings).length > 1 && <span>Оценки обоих участников</span>}
      </div>;
    }
    if (entry.collectionCategory === "date_idea") return <p className="mt-2 text-sm text-[#77776f]">{[details.location, details.estimatedCost !== undefined ? `${String(details.estimatedCost)} ${String(details.currency || "RUB")}` : null].filter(Boolean).join(" · ")}</p>;
    if (entry.collectionCategory === "task" || entry.collectionCategory === "goal") {
      const checklist = Array.isArray(details.checklist) ? details.checklist as Array<{ text: string; done: boolean }> : [];
      return <div className="mt-2 grid gap-2 text-sm text-[#77776f]">
        {typeof details.dueDate === "string" && details.dueDate && <p>Срок: {details.dueDate}</p>}<p>Приоритет: {details.priority === "high" ? "Высокий" : details.priority === "low" ? "Низкий" : "Обычный"}</p>
        {checklist.map((item, index) => <label key={`${entry.id}-check-${index}`} className="flex items-center gap-2"><input type="checkbox" checked={item.done} disabled={busy} onChange={() => void collectionAction(entry, "toggle-checklist", { index })} className="size-4 accent-[#29483A]" />{item.text}</label>)}
      </div>;
    }
    if (entry.collectionCategory === "custom") return <p className="mt-1 text-xs text-[#9a7941]">{String(details.customCategory || "Своя категория")}</p>;
    return null;
  }

  const shoppingLists = Array.from(new Set(entries.filter((entry) => entry.collectionCategory === "shopping").map((entry) => String(entry.details?.listName || "Покупки")))).sort((left, right) => left.localeCompare(right, "ru"));
  const visibleEntries = kind === "collection" && shoppingListFilter !== "all"
    ? entries.filter((entry) => entry.collectionCategory === "shopping" && String(entry.details?.listName || "Покупки") === shoppingListFilter)
    : entries;

  return (
    <>
      <section className={`rounded-2xl border border-[#e4dfd4] bg-white/70 p-5 ${compact ? "mt-5" : "mt-8"}`}>
        <p className="eyebrow">ВАШ ОБЩИЙ МИР</p>
        <h2 className="mt-2 text-xl">{title}</h2>
        {kind === "collection" && (
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <label className="grid max-w-sm gap-1 text-sm">Показать<select value={filter} onChange={(event) => { setFilter(event.target.value); setShoppingListFilter("all"); }} className="rounded-xl border border-[#d8d2c5] bg-[#fbfaf7] px-3 py-3"><option value="all">Всё из коллекции</option>{categories.map((category) => <option key={category.id} value={category.id}>{category.label}</option>)}</select></label>
            {shoppingLists.length > 0 && <label className="grid max-w-sm gap-1 text-sm">Список покупок<select value={shoppingListFilter} onChange={(event) => setShoppingListFilter(event.target.value)} className="rounded-xl border border-[#d8d2c5] bg-[#fbfaf7] px-3 py-3"><option value="all">Все списки</option>{shoppingLists.map((list) => <option key={list}>{list}</option>)}</select></label>}
            {entries.some((entry) => entry.collectionCategory === "shopping" && (entry.completedAt || entry.details?.purchased === true)) && <button type="button" disabled={busy} onClick={() => void clearCompletedShopping()} className="w-fit self-end rounded-xl border border-[#d8d2c5] px-4 py-3 text-sm">Очистить купленное</button>}
          </div>
        )}
        <form onSubmit={submit} className="mt-4 grid gap-3">
          <label className="grid gap-1 text-sm">
            Название
            <input required maxLength={160} value={name} onChange={(event) => setName(event.target.value)} className="rounded-xl border border-[#d8d2c5] bg-[#fbfaf7] px-3 py-3" />
          </label>
          <label className="grid gap-1 text-sm">
            {kind === "note" ? "Текст заметки" : "Описание"}
            <textarea maxLength={kind === "collection" ? 5000 : 10000} rows={compact ? 2 : 3} value={description} onChange={(event) => setDescription(event.target.value)} className="rounded-xl border border-[#d8d2c5] bg-[#fbfaf7] px-3 py-3" />
          </label>
          {(kind === "plan" || kind === "memory") && <label className="grid gap-1 text-sm">Дата и время<input type="datetime-local" value={startsAt} onChange={(event) => setStartsAt(event.target.value)} className="rounded-xl border border-[#d8d2c5] bg-[#fbfaf7] px-3 py-3" /></label>}
          {kind === "collection" && (
            <>
              <label className="grid gap-1 text-sm">Раздел коллекции
                <select value={collectionCategory} onChange={(event) => setCollectionCategory(event.target.value as CollectionCategory)} className="rounded-xl border border-[#d8d2c5] bg-[#fbfaf7] px-3 py-3">
                  {categories.map((category) => <option key={category.id} value={category.id}>{category.label}</option>)}
                </select>
              </label>
              <div className="grid gap-3 rounded-xl border border-[#e4dfd4] bg-white/70 p-4">{renderDetailsFields(collectionCategory)}</div>
              <label className="grid gap-1 text-sm">Ссылка, если есть<input type="url" maxLength={2048} value={url} onChange={(event) => setUrl(event.target.value)} className="rounded-xl border border-[#d8d2c5] bg-[#fbfaf7] px-3 py-3" /></label>
              <label className="flex items-center gap-3 text-sm"><input type="checkbox" checked={createCalendarEvent} onChange={(event) => setCreateCalendarEvent(event.target.checked)} className="size-5 accent-[#29483A]" />Добавить событие в общий календарь</label>
              {createCalendarEvent && <label className="grid gap-1 text-sm">Дата и время<input required type="datetime-local" value={startsAt} onChange={(event) => setStartsAt(event.target.value)} className="rounded-xl border border-[#d8d2c5] bg-[#fbfaf7] px-3 py-3" /></label>}
            </>
          )}
          <button disabled={busy} className="rounded-xl bg-[#29483A] px-4 py-3 text-sm font-medium text-white disabled:opacity-60">Добавить {labels[kind]}</button>
        </form>
        {message && <p role="status" className="mt-3 text-sm text-[#8b3c30]">{message}</p>}
        <ul className="mt-5 grid gap-3">
          {visibleEntries.map((entry) => {
            const categoryLabel = categories.find((category) => category.id === entry.collectionCategory)?.label;
            const canComplete = kind === "plan" || kind === "goal" || kind === "habit" || (kind === "collection" && ["shopping", "task", "goal"].includes(entry.collectionCategory ?? ""));
            const categoryEntries = kind === "collection" ? entries.filter((item) => (item.collectionCategory ?? "date_idea") === (entry.collectionCategory ?? "date_idea")) : entries;
            const categoryIndex = categoryEntries.findIndex((item) => item.id === entry.id);
            return (
              <li id={kind === "collection" ? `collection-entry-${entry.id}` : undefined} key={entry.id} tabIndex={kind === "collection" ? -1 : undefined} className="rounded-xl bg-[#f7f5ef] p-4 outline-none focus-visible:ring-2 focus-visible:ring-[var(--gold)]">
                {editing === entry.id ? (
                  <div className="grid gap-3">
                    <label className="grid gap-1 text-sm">Название<input value={editTitle} onChange={(event) => setEditTitle(event.target.value)} maxLength={160} className="rounded-lg border border-[#d8d2c5] bg-white px-3 py-2" /></label>
                    <label className="grid gap-1 text-sm">Описание<textarea value={editDescription} onChange={(event) => setEditDescription(event.target.value)} maxLength={10000} rows={3} className="rounded-lg border border-[#d8d2c5] bg-white px-3 py-2" /></label>
                    {kind === "collection" && <label className="grid gap-1 text-sm">Раздел<select value={editCategory} onChange={(event) => { const next = event.target.value as CollectionCategory; setEditCategory(next); setDetailDraft(draftFromDetails(next, {})); }} className="rounded-lg border border-[#d8d2c5] bg-white px-3 py-2">{categories.map((category) => <option key={category.id} value={category.id}>{category.label}</option>)}</select></label>}
                    {kind === "collection" && <div className="grid gap-3 rounded-xl border border-[#e4dfd4] bg-white/70 p-4">{renderDetailsFields(editCategory)}</div>}
                    {kind === "collection" && <label className="grid gap-1 text-sm">Ссылка<input type="url" value={editUrl} onChange={(event) => setEditUrl(event.target.value)} maxLength={2048} className="rounded-lg border border-[#d8d2c5] bg-white px-3 py-2" /></label>}
                    <div className="flex gap-2"><button type="button" disabled={busy} onClick={() => void saveEdit(entry)} className="rounded-lg bg-[#29483A] px-3 py-2 text-sm text-white">Сохранить</button><button type="button" onClick={() => setEditing(null)} className="rounded-lg border border-[#d8d2c5] px-3 py-2 text-sm">Отмена</button></div>
                  </div>
                ) : (
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h3 className={`font-medium text-[#263b32] ${entry.completedAt ? "line-through opacity-60" : ""}`}>{entry.title}</h3>
                      {entry.collectionCategory === "recipe" && entry.recipePhotoId && <Image src={`/api/couples/photos/${entry.recipePhotoId}`} alt={`Фотография блюда: ${entry.title}`} width={960} height={640} unoptimized loading="lazy" className="mt-3 max-h-64 w-full rounded-xl object-cover" />}
                      {categoryLabel && <p className="mt-1 text-xs font-medium text-[#9a7941]">{categoryLabel}</p>}
                      {entry.description && <p className="mt-1 whitespace-pre-wrap text-sm text-[#77776f]">{entry.description}</p>}
                      {kind === "collection" && renderEntryDetails(entry)}
                      {entry.startsAt && <p className="mt-2 text-xs text-[#77776f]">{new Date(entry.startsAt).toLocaleString("ru-RU")}</p>}
                      {entry.url && <a href={entry.url} target="_blank" rel="noreferrer" className="mt-2 inline-block break-all text-sm text-[#29483a] underline">Открыть ссылку</a>}
                      {kind === "collection" && <div className="mt-3 flex flex-wrap gap-3">
                        {entry.calendarEventId && <button type="button" className="text-sm text-[#29483a] underline" onClick={() => window.dispatchEvent(new CustomEvent("two:navigate", { detail: { tab: "calendar", eventId: entry.calendarEventId, eventDate: entry.calendarEventStartsAt } }))}>Открыть в календаре</button>}
                        <button type="button" className="text-sm text-[#29483a] underline" disabled={busy} onClick={() => openCalendarEditor(entry)}>{entry.calendarEventId ? "Изменить дату" : "Запланировать в календаре"}</button>
                      </div>}
                    </div>
                    <div className="flex shrink-0 flex-wrap justify-end gap-2">
                      {kind === "collection" && <>
                        <button type="button" disabled={busy || categoryIndex === 0} onClick={() => void move(entry, "up")} aria-label="Переместить выше" className="rounded-lg border border-[#d8d2c5] px-2 py-1 text-sm disabled:opacity-40">↑</button>
                        <button type="button" disabled={busy || categoryIndex === categoryEntries.length - 1} onClick={() => void move(entry, "down")} aria-label="Переместить ниже" className="rounded-lg border border-[#d8d2c5] px-2 py-1 text-sm disabled:opacity-40">↓</button>
                      </>}
                      {canComplete && <button type="button" disabled={busy} onClick={() => void toggle(entry)} aria-label={entry.completedAt ? "Вернуть в активные" : entry.collectionCategory === "shopping" ? "Отметить купленным" : "Отметить выполненным"} className="rounded-lg border border-[#d8d2c5] px-2 py-1 text-sm">{entry.completedAt ? "↶" : entry.collectionCategory === "shopping" ? "Куплено" : "✓"}</button>}
                      <button type="button" disabled={busy} onClick={() => startEdit(entry)} aria-label="Изменить запись" className="rounded-lg border border-[#d8d2c5] px-2 py-1 text-sm">Изменить</button>
                      <button type="button" disabled={busy} onClick={() => setPendingDelete(entry)} aria-label="Удалить запись" className="rounded-lg border border-[#d8d2c5] px-2 py-1 text-sm">Удалить</button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
          {visibleEntries.length === 0 && <li className="py-3 text-sm text-[#77776f]">Пока здесь пусто. Добавьте первую запись вместе.</li>}
        </ul>
      </section>
      {pendingDelete && <AppDialog title="Удалить запись?" description="Запись будет удалена из общего пространства." onClose={() => setPendingDelete(null)} closeDisabled={busy}>
        <div className="flex justify-end gap-3"><button type="button" disabled={busy} onClick={() => setPendingDelete(null)} className="rounded-xl border border-[#d8d2c5] px-4 py-3">Отмена</button><button type="button" disabled={busy} onClick={() => void remove(pendingDelete)} className="rounded-xl bg-[#29483A] px-4 py-3 text-white">Удалить</button></div>
      </AppDialog>}
      {calendarEntry && <AppDialog title={calendarEntry.calendarEventId ? "Изменить событие" : "Запланировать в календаре"} description="Событие будет создано или обновлено в общем календаре. Повторный запуск не создаст дубликат." onClose={() => setCalendarEntry(null)} closeDisabled={busy}>
        <div className="grid gap-3">
          <label className="grid gap-1 text-sm">Дата и время<input required type="datetime-local" value={calendarDateTime} onChange={(event) => setCalendarDateTime(event.target.value)} className="rounded-xl border border-[var(--line)] bg-[var(--ivory)] px-3 py-3" /></label>
          <button type="button" disabled={busy || !calendarDateTime} onClick={() => void saveCalendarLink()} className="rounded-xl bg-[var(--forest)] px-4 py-3 text-sm font-medium text-white">{busy ? "Сохраняем…" : "Сохранить событие"}</button>
          {calendarEntry.calendarEventId && <button type="button" disabled={busy} onClick={() => void unlinkCalendarEvent()} className="rounded-xl border border-[var(--line)] px-4 py-3 text-sm">Убрать связь, оставив запись и событие</button>}
          <button type="button" disabled={busy} onClick={() => setCalendarEntry(null)} className="rounded-xl border border-[var(--line)] px-4 py-3 text-sm">Отмена</button>
        </div>
      </AppDialog>}
    </>
  );
}
