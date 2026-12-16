"use client";
import {ShareButton} from "./smart-cards";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import Image from "next/image";
import AppDialog from "@/components/app-dialog";
import { imageContentType, uploadPresignedImage } from "@/lib/image-upload-client.mjs";
import { useUpdateBlocker } from "../pwa-activity";
import { notifyCalendarDataUpdated } from "@/lib/calendar-refresh.mjs";
import { formatCurrencyAmount } from "@/lib/finance-core.mjs";

type Preference = { id: string; categoryKey: string; categoryLabel: string; answer: string; visibility: "private" | "partner"; isMine: boolean };
type WishlistItem = { id: string; title: string; url: string | null; description: string; imageUrl: string | null; price: string | null; currency: string; priority: number; category: string; status: "want" | "received" | "archived"; visibility: "private" | "partner"; isMine: boolean; createdAt: string };
type RelationshipDate = { id: string; kind: string; title: string; eventDate: string; showInCalendar: boolean; showOnHome: boolean; sensitive: boolean };
type Child = { id: string; display_name: string | null; birthday: string; show_in_calendar: boolean };
type DeleteRequest = { kind: "preference" | "wishlist" | "date" | "child"; id: string; label: string };

const preferenceCategories = [
  ["food", "Любимые блюда"], ["desserts", "Любимые десерты"], ["drinks", "Любимые напитки"],
  ["music", "Исполнители и группы"], ["restaurants", "Рестораны"], ["flowers", "Любимые цветы"],
  ["films", "Фильмы"], ["series", "Сериалы"], ["books", "Книги"], ["perfume", "Парфюм"],
  ["places", "Любимые места"], ["hobbies", "Хобби и увлечения"], ["date", "Идеальное свидание"],
  ["gifts", "Предпочтения в подарках"], ["mood", "Что поднимает настроение"], ["dislikes", "Что не нравится"],
];

export default function ProfilePanels({ hasCouple, gender, initialTab = "preferences", showTabs = true, panelId, labelId, focusWishlistItemId = null }: { hasCouple: boolean; gender: string; initialTab?: "preferences" | "wishlist" | "shared"; showTabs?: boolean; panelId?: string; labelId?: string; focusWishlistItemId?: string | null }) {
  const [tab, setTab] = useState<"preferences" | "wishlist" | "shared">(initialTab);
  const [preferences, setPreferences] = useState<Preference[]>([]);
  const [items, setItems] = useState<WishlistItem[]>([]);
  const [plannedIds, setPlannedIds] = useState<string[]>([]);
  const [dates, setDates] = useState<RelationshipDate[]>([]);
  const [children, setChildren] = useState<Child[]>([]);
  const [categoryKey, setCategoryKey] = useState(gender === "woman" ? "flowers" : "food");
  const [editingPreference, setEditingPreference] = useState<string | null>(null);
  const [customCategory, setCustomCategory] = useState("");
  const [answer, setAnswer] = useState("");
  const [preferenceVisibility, setPreferenceVisibility] = useState<"private" | "partner">("partner");
  const [itemTitle, setItemTitle] = useState("");
  const [itemUrl, setItemUrl] = useState("");
  const [itemDescription, setItemDescription] = useState("");
  const [wishlistImage, setWishlistImage] = useState<File | null>(null);
  const wishlistImagePreview = useMemo(() => wishlistImage ? URL.createObjectURL(wishlistImage) : null, [wishlistImage]);
  const [wishlistImageProgress, setWishlistImageProgress] = useState(0);
  const [wishlistImageStage, setWishlistImageStage] = useState<"uploading" | "processing" | null>(null);
  const [wishlistImageRetry, setWishlistImageRetry] = useState(false);
  const [itemPrice, setItemPrice] = useState("");
  const [itemCurrency, setItemCurrency] = useState("RUB");
  const [itemCategory, setItemCategory] = useState("other");
  const [itemPriority, setItemPriority] = useState(2);
  const [itemVisibility, setItemVisibility] = useState<"private" | "partner">("partner");
  const [wishlistStatusFilter, setWishlistStatusFilter] = useState("all");
  const [wishlistCategoryFilter, setWishlistCategoryFilter] = useState("all");
  const [wishlistSort, setWishlistSort] = useState<"priority" | "newest">("priority");
  const [editingItem, setEditingItem] = useState<string | null>(null);
  const [dateKind, setDateKind] = useState("relationship_start");
  const [editingDateId, setEditingDateId] = useState<string | null>(null);
  const [dateTitle, setDateTitle] = useState("");
  const [dateValue, setDateValue] = useState("");
  const [sensitive, setSensitive] = useState(false);
  const [showDateInCalendar, setShowDateInCalendar] = useState(true);
  const [showDateOnHome, setShowDateOnHome] = useState(true);
  const [editingChildId, setEditingChildId] = useState<string | null>(null);
  const [childName, setChildName] = useState("");
  const [childBirthday, setChildBirthday] = useState("");
  const [showChildInCalendar, setShowChildInCalendar] = useState(true);
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  useUpdateBlocker(busy || !!wishlistImage || !!wishlistImageStage);
  const [confirmDelete, setConfirmDelete] = useState<DeleteRequest | null>(null);

  useEffect(() => {
    return () => { if (wishlistImagePreview) URL.revokeObjectURL(wishlistImagePreview); };
  }, [wishlistImagePreview]);
  const visibleWishlistItems = items.filter((item) => (wishlistStatusFilter === "all" || item.status === wishlistStatusFilter)
    && (wishlistCategoryFilter === "all" || item.category === wishlistCategoryFilter)).slice().sort((left, right) => {
    if (left.id === focusWishlistItemId) return -1;
    if (right.id === focusWishlistItemId) return 1;
    return wishlistSort === "priority"
      ? left.priority - right.priority || left.title.localeCompare(right.title, "ru")
      : new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime();
  });
  const availablePreferenceCategories = preferenceCategories.filter(([key]) => key !== "flowers" || gender === "woman"
    || Boolean(editingPreference && preferences.some((item) => item.id === editingPreference && item.categoryKey === "flowers")));

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [preferenceResponse, wishlistResponse, surpriseResponse, milestoneResponse] = await Promise.all([
        fetch("/api/profile/preferences", { cache: "no-store" }),
        fetch("/api/profile/wishlist", { cache: "no-store" }),
        fetch("/api/profile/wishlist/surprises", { cache: "no-store" }),
        hasCouple ? fetch("/api/couples/milestones", { cache: "no-store" }) : Promise.resolve(null),
      ]);
      const [preferenceData, wishlistData, surpriseData, milestoneData] = await Promise.all([
        preferenceResponse.json(), wishlistResponse.json(), surpriseResponse.json(), milestoneResponse?.json() ?? null,
      ]);
      if (!preferenceResponse.ok || !wishlistResponse.ok || !surpriseResponse.ok || (milestoneResponse && !milestoneResponse.ok)) {
        throw new Error("Не удалось обновить данные профиля.");
      }
      setPreferences(preferenceData.preferences ?? []);
      setItems(wishlistData.items ?? []);
      setPlannedIds(surpriseData.plannedItemIds ?? []);
      setDates(milestoneData?.dates ?? []);
      setChildren(milestoneData?.children ?? []);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Не удалось загрузить данные профиля.");
    } finally { setLoading(false); }
  }, [hasCouple]);

  // The effect starts an async refresh; state changes occur after the fetch resolves.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void load(); }, [load]);

  async function submitPreference(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true); setMessage("");
    const category = preferenceCategories.find(([key]) => key === categoryKey);
    const categoryLabel = categoryKey === "custom" ? customCategory.trim() : category?.[1] ?? "";
    const key = categoryKey === "custom" ? `custom-${categoryLabel.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/gu, "").slice(0, 40) || "answer"}` : categoryKey;
    try {
      const response = await fetch("/api/profile/preferences", { method: editingPreference ? "PATCH" : "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(editingPreference
        ? { id: editingPreference, answer, visibility: preferenceVisibility }
        : { categoryKey: key, categoryLabel, answer, visibility: preferenceVisibility }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Не удалось сохранить ответ.");
      setAnswer(""); setCustomCategory(""); setEditingPreference(null); await load();
    } catch (error) { setMessage(error instanceof Error ? error.message : "Не удалось сохранить ответ."); }
    finally { setBusy(false); }
  }

  function editPreference(item: Preference) {
    setEditingPreference(item.id);
    setCategoryKey(preferenceCategories.some(([key]) => key === item.categoryKey) ? item.categoryKey : "custom");
    setCustomCategory(item.categoryKey.startsWith("custom-") ? item.categoryLabel : "");
    setAnswer(item.answer);
    setPreferenceVisibility(item.visibility);
  }

  async function updatePreference(item: Preference, updates: Partial<Preference>) {
    setBusy(true);
    try {
      const response = await fetch("/api/profile/preferences", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: item.id, answer: updates.answer ?? item.answer, visibility: updates.visibility ?? item.visibility }) });
      const result = await response.json(); if (!response.ok) throw new Error(result.error || "Не удалось обновить ответ.");
      await load();
    } catch (error) { setMessage(error instanceof Error ? error.message : "Не удалось обновить ответ."); }
    finally { setBusy(false); }
  }

  async function saveWishlist(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setMessage("");
    const payload = { title: itemTitle, url: itemUrl || null, description: itemDescription, price: itemPrice || null, currency: itemCurrency, priority: itemPriority, category: itemCategory, visibility: itemVisibility, status: editingItem ? items.find((item) => item.id === editingItem)?.status ?? "want" : "want" };
    let savedItemId: string | null = null;
    try {
      const response = await fetch("/api/profile/wishlist", { method: editingItem ? "PATCH" : "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(editingItem ? { id: editingItem, ...payload } : payload) });
      const result = await response.json(); if (!response.ok) throw new Error(result.error || "Не удалось сохранить желание.");
      const itemId = typeof result.item?.id === "string" ? result.item.id : "";
      if (!itemId) throw new Error("Не удалось определить сохранённое желание.");
      savedItemId = itemId;
      if (wishlistImage) await uploadWishlistImage(itemId, wishlistImage);
      clearWishlistForm(); setWishlistImageRetry(false); await load();
    } catch (error) {
      if (savedItemId) setEditingItem(savedItemId);
      setMessage(error instanceof Error ? error.message : "Не удалось сохранить желание.");
    }
    finally { setBusy(false); }
  }

  async function uploadWishlistImage(itemId: string, file: File) {
    const contentType = imageContentType(file);
    if (!contentType || file.size < 1 || file.size > 40 * 1024 * 1024) throw new Error("Выберите JPEG, PNG, WebP, HEIC или HEIF размером до 40 МБ.");
    let uploadId: string | null = null;
    setWishlistImageProgress(0);
    setWishlistImageStage("uploading");
    try {
      const start = await fetch("/api/profile/wishlist/image", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "upload", itemId, contentType }) });
      const upload = await start.json();
      if (!start.ok) throw new Error(upload.error || "Не удалось начать загрузку изображения.");
      uploadId = upload.id as string;
      await uploadPresignedImage(upload.url as string, upload.fields as Record<string, string>, file, { onProgress: setWishlistImageProgress });
      setWishlistImageStage("processing");
      const complete = await fetch("/api/profile/wishlist/image", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "complete", itemId, id: upload.id }) });
      const result = await complete.json();
      if (!complete.ok) throw new Error(result.error || "Не удалось проверить и сохранить изображение.");
      setWishlistImageRetry(false);
    } catch (error) {
      setWishlistImageRetry(true);
      if (uploadId) await fetch("/api/profile/wishlist/image", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "cancel", itemId, id: uploadId }) }).catch(() => undefined);
      throw error;
    } finally { setWishlistImageStage(null); }
  }

  function clearWishlistForm() { setEditingItem(null); setItemTitle(""); setItemUrl(""); setItemDescription(""); setWishlistImage(null); setItemPrice(""); setItemCurrency("RUB"); setItemCategory("other"); setItemPriority(2); setItemVisibility("partner"); }
  function editWishlist(item: WishlistItem) { setEditingItem(item.id); setItemTitle(item.title); setItemUrl(item.url ?? ""); setItemDescription(item.description); setWishlistImage(null); setItemPrice(item.price ?? ""); setItemCurrency(item.currency); setItemCategory(item.category); setItemPriority(item.priority); setItemVisibility(item.visibility); }

  async function deleteWishlistImage(itemId: string) {
    setBusy(true);
    try { const response = await fetch(`/api/profile/wishlist/image?itemId=${encodeURIComponent(itemId)}`, { method: "DELETE" }); const result = await response.json(); if (!response.ok) throw new Error(result.error || "Не удалось удалить изображение."); await load(); }
    catch (error) { setMessage(error instanceof Error ? error.message : "Не удалось удалить изображение."); }
    finally { setBusy(false); }
  }

  async function toggleSurprise(itemId: string) {
    setBusy(true);
    try {
      const planned = plannedIds.includes(itemId);
      const response = await fetch(planned ? `/api/profile/wishlist/surprises?itemId=${encodeURIComponent(itemId)}` : "/api/profile/wishlist/surprises", { method: planned ? "DELETE" : "POST", headers: planned ? undefined : { "Content-Type": "application/json" }, body: planned ? undefined : JSON.stringify({ itemId }) });
      const result = await response.json(); if (!response.ok) throw new Error(result.error || "Не удалось сохранить сюрприз.");
      await load();
    } catch (error) { setMessage(error instanceof Error ? error.message : "Не удалось сохранить сюрприз."); }
    finally { setBusy(false); }
  }

  async function submitDate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true);
    try {
      const payload = { kind: dateKind, title: dateKind === "custom" ? dateTitle : milestoneLabel(dateKind), date: dateValue, sensitive, showOnHome: showDateOnHome, showInCalendar: showDateInCalendar };
      const response = await fetch("/api/couples/milestones", { method: editingDateId ? "PATCH" : "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(editingDateId ? { id: editingDateId, ...payload } : payload) });
      const result = await response.json(); if (!response.ok) throw new Error(result.error || "Не удалось сохранить дату.");
      resetDateForm(); notifyCalendarDataUpdated(); await load();
    } catch (error) { setMessage(error instanceof Error ? error.message : "Не удалось сохранить дату."); }
    finally { setBusy(false); }
  }

  function resetDateForm() {
    setEditingDateId(null); setDateKind("relationship_start"); setDateTitle(""); setDateValue(""); setSensitive(false); setShowDateInCalendar(true); setShowDateOnHome(true);
  }

  function editDate(date: RelationshipDate) {
    setEditingDateId(date.id); setDateKind(date.kind); setDateTitle(date.title); setDateValue(date.eventDate);
    setSensitive(date.sensitive); setShowDateInCalendar(date.showInCalendar); setShowDateOnHome(date.showOnHome);
  }

  async function submitChild(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true);
    try {
      const payload = { action: "child", name: childName || null, date: childBirthday, showInCalendar: showChildInCalendar };
      const response = await fetch("/api/couples/milestones", { method: editingChildId ? "PATCH" : "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(editingChildId ? { id: editingChildId, ...payload } : payload) });
      const result = await response.json(); if (!response.ok) throw new Error(result.error || "Не удалось сохранить дату.");
      resetChildForm(); notifyCalendarDataUpdated(); await load();
    } catch (error) { setMessage(error instanceof Error ? error.message : "Не удалось сохранить дату."); }
    finally { setBusy(false); }
  }

  function resetChildForm() { setEditingChildId(null); setChildName(""); setChildBirthday(""); setShowChildInCalendar(true); }

  function editChild(child: Child) {
    setEditingChildId(child.id); setChildName(child.display_name ?? ""); setChildBirthday(child.birthday); setShowChildInCalendar(child.show_in_calendar);
  }

  async function deleteItem() {
    if (!confirmDelete) return;
    const request = confirmDelete; setBusy(true);
    try {
      const endpoint = request.kind === "preference" ? `/api/profile/preferences?id=${encodeURIComponent(request.id)}`
        : request.kind === "wishlist" ? `/api/profile/wishlist?id=${encodeURIComponent(request.id)}`
          : `/api/couples/milestones?id=${encodeURIComponent(request.id)}&type=${request.kind === "child" ? "child" : "date"}`;
      const response = await fetch(endpoint, { method: "DELETE" }); const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Не удалось удалить запись.");
      if (request.kind === "date" || request.kind === "child") notifyCalendarDataUpdated();
      setConfirmDelete(null); await load();
    } catch (error) { setMessage(error instanceof Error ? error.message : "Не удалось удалить запись."); }
    finally { setBusy(false); }
  }

  const sectionHeading = tab === "preferences" ? "Предпочтения" : tab === "wishlist" ? "Желания" : "Мы";
  const sectionDescription = tab === "preferences"
    ? "Соберите здесь то, что помогает лучше понимать и радовать друг друга."
    : tab === "wishlist" ? "Ваши желания и идеи подарков, которыми можно поделиться с партнёром."
      : "Важные даты и семейные события, общие для вас двоих.";

  return <section id={panelId} role={panelId ? "tabpanel" : undefined} aria-labelledby={labelId} className="mt-5 rounded-[1.75rem] border border-[var(--line)] bg-[var(--paper)] p-5 shadow-sm sm:p-6">
    <div><p className="text-[10px] font-semibold tracking-[0.2em] text-[var(--gold)]">ПРОФИЛЬ · {sectionHeading.toLocaleUpperCase("ru-RU")}</p><h2 className="mt-2 font-serif text-2xl">{sectionHeading}</h2><p className="mt-2 text-sm leading-6 text-[var(--muted)]">{sectionDescription}</p></div>
    {showTabs && <div role="tablist" aria-label="Разделы профиля" className="mt-5 grid grid-cols-3 gap-1 rounded-xl bg-[var(--ivory)] p-1">
      {[...["preferences", "wishlist", "shared"] as const].map((id) => <button key={id} role="tab" data-button-variant={tab === id ? "primary" : "secondary"} type="button" aria-selected={tab === id} onClick={() => setTab(id)} className={`min-h-11 rounded-lg px-2 text-xs transition sm:text-sm ${tab === id ? "bg-[var(--forest)] text-white" : "text-[var(--muted)] hover:text-[var(--ink)]"}`}>{id === "preferences" ? "Предпочтения" : id === "wishlist" ? "Желания" : "Мы"}</button>)}
    </div>}
    {message && <p role="status" className="mt-4 rounded-lg bg-[var(--ivory)] p-3 text-sm text-[var(--muted)]">{message}</p>}
    {loading ? <p className="mt-5 text-sm text-[var(--muted)]">Загружаем данные…</p> : <>
      {tab === "preferences" && <div className="mt-5 grid gap-5">
        <form onSubmit={submitPreference} className="grid gap-3 rounded-xl bg-[var(--ivory)] p-4">
          <label className="grid gap-1 text-sm">Категория<select value={categoryKey} onChange={(event) => setCategoryKey(event.target.value)} className="rounded-lg border border-[var(--line)] bg-[var(--paper)] px-3 py-3">{availablePreferenceCategories.map(([key, label]) => <option key={key} value={key}>{label}</option>)}<option value="custom">Своя категория</option></select></label>
          {categoryKey === "custom" && <label className="grid gap-1 text-sm">Название категории<input required maxLength={100} value={customCategory} onChange={(event) => setCustomCategory(event.target.value)} className="rounded-lg border border-[var(--line)] bg-[var(--paper)] px-3 py-3" /></label>}
          <label className="grid gap-1 text-sm">Твой ответ<input required maxLength={1000} value={answer} onChange={(event) => setAnswer(event.target.value)} placeholder="Можно добавить несколько ответов" className="rounded-lg border border-[var(--line)] bg-[var(--paper)] px-3 py-3" /></label>
          <label className="grid gap-1 text-sm">Кто увидит ответ<select value={preferenceVisibility} onChange={(event) => setPreferenceVisibility(event.target.value as "private" | "partner")} className="rounded-lg border border-[var(--line)] bg-[var(--paper)] px-3 py-3"><option value="partner">Мой партнёр</option><option value="private">Только я</option></select></label>
          <div className="flex gap-2"><button data-button-variant="primary" disabled={busy} className="flex-1 rounded-xl bg-[var(--forest)] px-4 py-3 text-sm font-medium text-white hover:bg-[var(--forest-light)] disabled:opacity-60">{busy ? "Сохраняем…" : editingPreference ? "Сохранить ответ" : "Добавить ответ"}</button>{editingPreference && <button type="button" disabled={busy} onClick={() => { setEditingPreference(null); setAnswer(""); }} className="rounded-xl border border-[var(--line)] px-4 py-3 text-sm">Отмена</button>}</div>
        </form>
        <div className="grid gap-3">{preferences.map((item) => <article key={item.id} className="rounded-xl border border-[var(--line)] p-4"><div className="flex items-start justify-between gap-3"><div><h3 className="text-sm font-medium">{item.categoryLabel}</h3><p className="mt-1 whitespace-pre-wrap text-sm text-[var(--muted)]">{item.answer}</p><p className="mt-2 text-xs text-[var(--gold)]">{item.isMine ? item.visibility === "partner" ? "Видно партнёру" : "Личный ответ" : "Ответ партнёра"}</p></div>{item.isMine && <div className="flex gap-3"><button type="button" onClick={() => editPreference(item)} className="text-sm text-[var(--forest)]">Изменить</button><button type="button" onClick={() => setConfirmDelete({ kind: "preference", id: item.id, label: item.answer })} className="text-sm text-[var(--color-error)]">Удалить</button></div>}</div>{item.isMine && <div className="mt-3 flex flex-wrap gap-2"><button type="button" disabled={busy || item.visibility === "private"} onClick={() => void updatePreference(item, { visibility: "private" })} className="rounded-full border border-[var(--line)] px-3 py-1.5 text-xs">Скрыть от партнёра</button><button type="button" disabled={busy || item.visibility === "partner"} onClick={() => void updatePreference(item, { visibility: "partner" })} className="rounded-full border border-[var(--line)] px-3 py-1.5 text-xs">Показать партнёру</button></div>}</article>)}{!preferences.length && <p className="text-sm text-[var(--muted)]">Заполни первый ответ — здесь будут собираться твои предпочтения.</p>}</div>
      </div>}

      {tab === "wishlist" && <div className="mt-5 grid gap-5">
        <form onSubmit={saveWishlist} className="grid gap-3 rounded-xl bg-[var(--ivory)] p-4">
          <h3 className="font-serif text-xl">{editingItem ? "Изменить желание" : "Новое желание"}</h3>
          <label className="grid gap-1 text-sm">Название<input required maxLength={180} value={itemTitle} onChange={(event) => setItemTitle(event.target.value)} className="rounded-lg border border-[var(--line)] bg-[var(--paper)] px-3 py-3" /></label>
          <label className="grid gap-1 text-sm">Ссылка<input type="url" maxLength={2048} value={itemUrl} onChange={(event) => setItemUrl(event.target.value)} placeholder="https://…" className="rounded-lg border border-[var(--line)] bg-[var(--paper)] px-3 py-3" /></label>
          <label className="grid gap-1 text-sm">Описание<textarea maxLength={3000} rows={2} value={itemDescription} onChange={(event) => setItemDescription(event.target.value)} className="rounded-lg border border-[var(--line)] bg-[var(--paper)] px-3 py-3" /></label>
          <label className="grid gap-1 text-sm">Фотография желания · JPEG, PNG, WebP, HEIC или HEIF · до 40 МБ<input type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif" onChange={(event) => setWishlistImage(event.target.files?.[0] ?? null)} className="rounded-lg border border-[var(--line)] bg-[var(--paper)] p-3 file:mr-3 file:cursor-pointer file:rounded-full file:border-0 file:bg-[var(--forest)] file:px-4 file:py-2 file:text-sm file:font-medium file:text-white" /></label>
          {wishlistImagePreview && <Image unoptimized src={wishlistImagePreview} alt="Предварительный просмотр фотографии желания" width={320} height={320} className="max-h-48 w-fit rounded-xl object-contain" />}
          {wishlistImageStage && <div role="status" className="rounded-lg bg-[var(--paper)] p-3 text-sm">{wishlistImageStage === "processing" ? "Проверяем и сохраняем фотографию…" : `Загружаем фотографию · ${wishlistImageProgress}%`}<progress aria-label="Прогресс загрузки фото желания" max={100} value={wishlistImageStage === "processing" ? 100 : wishlistImageProgress} className="mt-2 h-2 w-full accent-[var(--forest)]" /></div>}
          <div className="grid grid-cols-2 gap-3"><label className="grid gap-1 text-sm">Цена<input type="number" min="0" step="0.01" value={itemPrice} onChange={(event) => setItemPrice(event.target.value)} className="rounded-lg border border-[var(--line)] bg-[var(--paper)] px-3 py-3" /><select aria-label="Валюта цены" value={itemCurrency} onChange={(event) => setItemCurrency(event.target.value)} className="rounded-lg border border-[var(--line)] bg-[var(--paper)] px-3 py-2"><option value="RUB">RUB · ₽</option><option value="USD">USD · $</option><option value="EUR">EUR · €</option><option value="GBP">GBP · £</option><option value="TRY">TRY · ₺</option><option value="AED">AED · د.إ</option></select></label><label className="grid gap-1 text-sm">Приоритет<select value={itemPriority} onChange={(event) => setItemPriority(Number(event.target.value))} className="rounded-lg border border-[var(--line)] bg-[var(--paper)] px-3 py-3"><option value={1}>Очень хочу</option><option value={2}>Хочу</option><option value={3}>Было бы приятно</option></select></label></div>
          <div className="grid grid-cols-2 gap-3"><label className="grid gap-1 text-sm">Категория<select value={itemCategory} onChange={(event) => setItemCategory(event.target.value)} className="rounded-lg border border-[var(--line)] bg-[var(--paper)] px-3 py-3">{[["clothes", "Одежда"], ["beauty", "Косметика"], ["electronics", "Электроника"], ["jewelry", "Украшения"], ["travel", "Путешествия"], ["experience", "Впечатления"], ["books", "Книги"], ["home", "Для дома"], ["other", "Другое"]].map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label><label className="grid gap-1 text-sm">Доступ<select value={itemVisibility} onChange={(event) => setItemVisibility(event.target.value as "private" | "partner")} className="rounded-lg border border-[var(--line)] bg-[var(--paper)] px-3 py-3"><option value="partner">Партнёру</option><option value="private">Только мне</option></select></label></div>
          <div className="flex gap-2"><button data-button-variant="primary" disabled={busy} className="flex-1 rounded-xl bg-[var(--forest)] px-4 py-3 text-sm font-medium text-white disabled:opacity-60">{busy ? "Сохраняем…" : wishlistImageRetry ? "Повторить загрузку фото" : editingItem ? "Сохранить" : "Добавить желание"}</button>{editingItem && <button type="button" onClick={clearWishlistForm} className="rounded-xl border border-[var(--line)] px-4 py-3 text-sm">Отмена</button>}</div>
        </form>
        <div className="grid grid-cols-2 gap-2"><label className="grid gap-1 text-xs text-[var(--muted)]">Статус<select value={wishlistStatusFilter} onChange={(event) => setWishlistStatusFilter(event.target.value)} className="rounded-lg border border-[var(--line)] bg-[var(--paper)] px-2 py-2"><option value="all">Все</option><option value="want">Хочу</option><option value="received">Получено</option><option value="archived">Не актуально</option></select></label><label className="grid gap-1 text-xs text-[var(--muted)]">Категория<select value={wishlistCategoryFilter} onChange={(event) => setWishlistCategoryFilter(event.target.value)} className="rounded-lg border border-[var(--line)] bg-[var(--paper)] px-2 py-2"><option value="all">Все</option>{[...new Set(items.map((item) => item.category))].map((category) => <option key={category} value={category}>{category}</option>)}</select></label><label className="col-span-2 grid gap-1 text-xs text-[var(--muted)]">Порядок<select value={wishlistSort} onChange={(event) => setWishlistSort(event.target.value as typeof wishlistSort)} className="rounded-lg border border-[var(--line)] bg-[var(--paper)] px-2 py-2"><option value="priority">По приоритету</option><option value="newest">Сначала новые</option></select></label></div>
        <div className="grid gap-3">{visibleWishlistItems.map((item) => <article key={item.id} className="rounded-xl border border-[var(--line)] p-4">{item.imageUrl && <Image src={item.imageUrl} alt={`Фотография: ${item.title}`} width={960} height={640} unoptimized className="mb-3 max-h-64 w-full rounded-lg object-cover" />}<div className="flex items-start justify-between gap-3"><div className="min-w-0"><p className="text-[10px] uppercase tracking-widest text-[var(--gold)]">{item.category} · {item.status === "want" ? "Хочу" : item.status === "received" ? "Получено" : "Не актуально"}</p><h3 className="mt-1 break-words font-medium">{item.title}</h3>{item.visibility==="partner"&&<ShareButton type="wish" id={item.id}/>}{item.description && <p className="mt-1 whitespace-pre-wrap text-sm text-[var(--muted)]">{item.description}</p>}{item.price && <p className="mt-2 text-sm">{formatCurrencyAmount(item.price,item.currency)}</p>}{item.url && <a href={item.url} target="_blank" rel="noreferrer" className="mt-2 inline-block break-all text-sm text-[var(--forest)] underline">Открыть ссылку</a>}</div>{item.isMine ? <div className="flex shrink-0 flex-col gap-2"><button type="button" onClick={() => editWishlist(item)} className="text-sm text-[var(--forest)]">Изменить</button>{item.imageUrl && <button type="button" disabled={busy} onClick={() => void deleteWishlistImage(item.id)} className="text-sm text-[var(--muted)]">Удалить фото</button>}<button type="button" onClick={() => setConfirmDelete({ kind: "wishlist", id: item.id, label: item.title })} className="text-sm text-[var(--color-error)]">Удалить</button></div> : <button type="button" disabled={busy || !hasCouple} onClick={() => void toggleSurprise(item.id)} className="shrink-0 rounded-full border border-[var(--gold)] px-3 py-2 text-xs text-[var(--forest)] disabled:opacity-50">{plannedIds.includes(item.id) ? "Сюрприз запланирован" : "Готовлю сюрприз"}</button>}</div>{item.isMine && <div className="mt-3 flex gap-2"><label className="text-xs text-[var(--muted)]">Статус<select value={item.status} disabled={busy} onChange={async (event) => { setBusy(true); try { const response = await fetch("/api/profile/wishlist", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...item, status: event.target.value }) }); const result = await response.json(); if (!response.ok) throw new Error(result.error || "Не удалось обновить статус."); await load(); } catch (error) { setMessage(error instanceof Error ? error.message : "Не удалось обновить статус."); } finally { setBusy(false); } }} className="ml-2 rounded-lg border border-[var(--line)] bg-[var(--paper)] px-2 py-2"><option value="want">Хочу</option><option value="received">Получено</option><option value="archived">Не актуально</option></select></label></div>}</article>)}{!visibleWishlistItems.length && <p className="text-sm text-[var(--muted)]">В этом фильтре пока нет желаний.</p>}</div>
      </div>}

      {tab === "shared" && <div className="mt-5 grid gap-5">{!hasCouple ? <div className="rounded-xl bg-[var(--ivory)] p-4"><p className="text-sm">Совместные даты появятся после создания пространства TWO или присоединения к паре.</p><a data-button-variant="primary" href="/setup" className="mt-3 inline-block rounded-xl bg-[var(--forest)] px-4 py-3 text-sm font-medium text-white">Создать пространство или присоединиться</a></div> : <>
        <form onSubmit={submitDate} className="grid gap-3 rounded-xl bg-[var(--ivory)] p-4"><h3 className="font-serif text-xl">{editingDateId ? "Изменить важную дату" : "Важная дата"}</h3><label className="grid gap-1 text-sm">Тип<select disabled={Boolean(editingDateId)} value={dateKind} onChange={(event) => { const kind = event.target.value; setDateKind(kind); if (kind === "first_sex") { setSensitive(true); setShowDateOnHome(false); setShowDateInCalendar(false); } else if (!editingDateId) { setSensitive(false); setShowDateOnHome(true); setShowDateInCalendar(true); } }} className="rounded-lg border border-[var(--line)] bg-[var(--paper)] px-3 py-3 disabled:opacity-70">{[["relationship_start", "Начало отношений"], ["first_kiss", "Первый поцелуй"], ["first_sex", "Первая близость"], ["wedding", "Свадьба"], ["custom", "Своя дата"]].map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>{dateKind === "custom" && <label className="grid gap-1 text-sm">Название<input required maxLength={120} value={dateTitle} onChange={(event) => setDateTitle(event.target.value)} className="rounded-lg border border-[var(--line)] bg-[var(--paper)] px-3 py-3" /></label>}<label className="grid gap-1 text-sm">Дата<input type="date" required value={dateValue} onChange={(event) => setDateValue(event.target.value)} className="rounded-lg border border-[var(--line)] bg-[var(--paper)] px-3 py-3" /></label>{["first_sex"].includes(dateKind) && <><label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={sensitive} onChange={(event) => setSensitive(event.target.checked)} />Отметить дату как интимную</label><p className="text-xs leading-5 text-[var(--muted)]">Интимные даты скрыты в календаре и на главной по умолчанию. Отдельно включите нужные места показа.</p></>}<label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={showDateInCalendar} onChange={(event) => setShowDateInCalendar(event.target.checked)} />Показывать в календаре</label><label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={showDateOnHome} onChange={(event) => setShowDateOnHome(event.target.checked)} />Показывать на главной</label><div className="flex gap-2"><button data-button-variant="primary" disabled={busy} className="flex-1 rounded-xl bg-[var(--forest)] px-4 py-3 text-sm font-medium text-white">{busy ? "Сохраняем…" : editingDateId ? "Сохранить дату" : "Добавить дату"}</button>{editingDateId && <button type="button" disabled={busy} onClick={resetDateForm} className="rounded-xl border border-[var(--line)] px-4 py-3 text-sm">Отмена</button>}</div></form>
        <div className="grid gap-2">{dates.map((date) => <article key={date.id} className="flex items-center justify-between gap-3 rounded-xl border border-[var(--line)] p-3"><div><p className="text-sm font-medium">{date.title}</p><p className="text-xs text-[var(--muted)]">{new Date(`${date.eventDate}T00:00:00`).toLocaleDateString("ru-RU")}{date.sensitive ? " · интимная дата" : ""}</p><p className="mt-1 text-xs text-[var(--muted)]">Календарь: {date.showInCalendar ? "показывается" : "скрыта"} · Главная: {date.showOnHome ? "показывается" : "скрыта"}</p></div><div className="flex shrink-0 gap-3"><button type="button" onClick={() => editDate(date)} className="text-sm text-[var(--forest)]">Изменить</button><button type="button" onClick={() => setConfirmDelete({ kind: "date", id: date.id, label: date.title })} className="text-sm text-[var(--color-error)]">Удалить</button></div></article>)}{!dates.length && <p className="text-sm text-[var(--muted)]">Добавьте дату, которая важна для вас двоих.</p>}</div>
        <form onSubmit={submitChild} className="grid gap-3 rounded-xl bg-[var(--ivory)] p-4"><h3 className="font-serif text-xl">{editingChildId ? "Изменить день рождения ребёнка" : "День рождения ребёнка"}</h3><label className="grid gap-1 text-sm">Имя (необязательно)<input maxLength={80} value={childName} onChange={(event) => setChildName(event.target.value)} className="rounded-lg border border-[var(--line)] bg-[var(--paper)] px-3 py-3" /></label><label className="grid gap-1 text-sm">Дата рождения<input type="date" required value={childBirthday} onChange={(event) => setChildBirthday(event.target.value)} className="rounded-lg border border-[var(--line)] bg-[var(--paper)] px-3 py-3" /></label><label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={showChildInCalendar} onChange={(event) => setShowChildInCalendar(event.target.checked)} />Показывать день рождения в календаре</label><div className="flex gap-2"><button data-button-variant="primary" disabled={busy} className="flex-1 rounded-xl bg-[var(--forest)] px-4 py-3 text-sm font-medium text-white">{busy ? "Сохраняем…" : editingChildId ? "Сохранить" : "Добавить дату"}</button>{editingChildId && <button type="button" disabled={busy} onClick={resetChildForm} className="rounded-xl border border-[var(--line)] px-4 py-3 text-sm">Отмена</button>}</div></form>
        {children.map((child) => <article key={child.id} className="flex items-center justify-between gap-3 rounded-xl border border-[var(--line)] p-3"><div><p className="text-sm font-medium">{child.display_name || "День рождения ребёнка"}</p><p className="text-xs text-[var(--muted)]">{new Date(`${child.birthday}T00:00:00`).toLocaleDateString("ru-RU")}{child.show_in_calendar ? " · в календаре" : " · скрыто"}</p></div><div className="flex gap-3"><button type="button" onClick={() => editChild(child)} className="text-sm text-[var(--forest)]">Изменить</button><button type="button" onClick={() => setConfirmDelete({ kind: "child", id: child.id, label: child.display_name || "день рождения" })} className="text-sm text-[var(--color-error)]">Удалить</button></div></article>)}
      </>}</div>}
    </>}
    {confirmDelete && <AppDialog title="Удалить запись?" description={`«${confirmDelete.label}» будет удалена. Это действие нельзя отменить.`} onClose={() => setConfirmDelete(null)} closeDisabled={busy}><div className="grid gap-3"><button type="button" disabled={busy} onClick={() => void deleteItem()} className="rounded-xl bg-[var(--color-error)] px-4 py-3 text-sm font-medium text-white">{busy ? "Удаляем…" : "Удалить"}</button><button type="button" disabled={busy} onClick={() => setConfirmDelete(null)} className="rounded-xl border border-[var(--line)] px-4 py-3 text-sm">Отмена</button></div></AppDialog>}
  </section>;
}

function milestoneLabel(kind: string) {
  const labels: Record<string, string> = { relationship_start: "Начало отношений", first_kiss: "Первый поцелуй", first_sex: "Первая близость", wedding: "Свадьба" };
  return labels[kind] ?? "Важная дата";
}
