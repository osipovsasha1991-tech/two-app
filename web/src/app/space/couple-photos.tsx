"use client";

import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import Image from "next/image";
import AppDialog from "@/components/app-dialog";

type Photo = { id: string; entryId: string | null; albumId: string | null; sortOrder: number; calendarEventId: string | null; isFavorite: boolean; contentType: string; caption: string; takenAt: string | null; createdAt: string; url: string };
type Album = { id: string; title: string; description: string; startsOn: string | null; endsOn: string | null; coverPhotoId: string | null; photoCount: number };
type EventOption = { id: string; title: string; startsAt: string; recurrence?: { frequency: string } };
type RecipeOption = { id: string; title: string };
const MAX_BYTES = 10 * 1024 * 1024;
const ACCEPTED = new Set(["image/jpeg", "image/png", "image/webp"]);

export default function CouplePhotos() {
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [albums, setAlbums] = useState<Album[]>([]);
  const [events, setEvents] = useState<EventOption[]>([]);
  const [recipes, setRecipes] = useState<RecipeOption[]>([]);
  const [files, setFiles] = useState<File[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [caption, setCaption] = useState("");
  const [takenAt, setTakenAt] = useState("");
  const [albumId, setAlbumId] = useState("");
  const [calendarEventId, setCalendarEventId] = useState("");
  const [recipeEntryId, setRecipeEntryId] = useState("");
  const [filter, setFilter] = useState<"all" | "favorites" | "chronology">("all");
  const [selectedAlbumId, setSelectedAlbumId] = useState("");
  const [showAlbumForm, setShowAlbumForm] = useState(false);
  const [editingAlbum, setEditingAlbum] = useState<Album | null>(null);
  const [pendingDeleteAlbum, setPendingDeleteAlbum] = useState<Album | null>(null);
  const [albumTitle, setAlbumTitle] = useState("");
  const [albumDescription, setAlbumDescription] = useState("");
  const [albumStartsOn, setAlbumStartsOn] = useState("");
  const [albumEndsOn, setAlbumEndsOn] = useState("");
  const [selectedPhoto, setSelectedPhoto] = useState<Photo | null>(null);
  const [zoomed, setZoomed] = useState(false);
  const [photoCaption, setPhotoCaption] = useState("");
  const [photoTakenAt, setPhotoTakenAt] = useState("");
  const [photoAlbumId, setPhotoAlbumId] = useState("");
  const [pendingDelete, setPendingDelete] = useState<Photo | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const touchStartX = useRef<number | null>(null);

  const load = useCallback(async (cursor?: string, append = false) => {
    const [photoResponse, albumResponse, recipeResponse] = await Promise.all([
      fetch(`/api/couples/photos${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`, { cache: "no-store" }),
      fetch("/api/couples/albums", { cache: "no-store" }),
      fetch("/api/couples/entries?kind=collection&category=recipe", { cache: "no-store" }),
    ]);
    const [photoBody, albumBody, recipeBody] = await Promise.all([photoResponse.json(), albumResponse.json(), recipeResponse.json()]);
    if (!photoResponse.ok) throw new Error(photoBody.error || "Не удалось загрузить фотографии.");
    if (!albumResponse.ok) throw new Error(albumBody.error || "Не удалось загрузить альбомы.");
    if (!recipeResponse.ok) throw new Error(recipeBody.error || "Не удалось загрузить рецепты.");
    setPhotos((current) => append ? [...current, ...photoBody.photos] : photoBody.photos);
    setNextCursor(typeof photoBody.nextCursor === "string" ? photoBody.nextCursor : null);
    setAlbums(albumBody.albums);
    setRecipes(Array.isArray(recipeBody.entries) ? recipeBody.entries.map((entry: { id: string; title: string }) => ({ id: entry.id, title: entry.title })) : []);
  }, []);

  useEffect(() => {
    let active = true;
    const now = new Date();
    const from = new Date(now.getFullYear() - 1, now.getMonth(), now.getDate()).toISOString();
    const to = new Date(now.getFullYear() + 1, now.getMonth(), now.getDate()).toISOString();
    void fetch(`/api/calendar/events?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`, { cache: "no-store" }).then((response) => response.json()).then((body) => {
      if (active && Array.isArray(body.events)) setEvents(body.events);
    }).catch(() => undefined);
    void Promise.resolve().then(() => load()).catch((error: unknown) => { if (active) setMessage(error instanceof Error ? error.message : "Не удалось загрузить фотографии."); });
    return () => { active = false; };
  }, [load]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!files.length) return;
    setMessage("");
    const heic = files.some((candidate) => /\.(?:heic|heif)$/iu.test(candidate.name) || /image\/(?:heic|heif)/iu.test(candidate.type));
    if (heic) { setMessage("Формат HEIC/HEIF пока не поддерживается. На iPhone выберите JPEG в настройках камеры или экспортируйте фото как JPEG."); return; }
    if (files.length > 5) { setMessage("За один раз можно загрузить не больше пяти фотографий."); return; }
    if (files.some((candidate) => !ACCEPTED.has(candidate.type))) { setMessage("Поддерживаются только фотографии JPEG, PNG и WebP."); return; }
    if (files.some((candidate) => candidate.size < 1 || candidate.size > MAX_BYTES)) { setMessage("Размер каждой фотографии должен быть не больше 10 МБ."); return; }
    setBusy(true);
    let completedCount = 0;
    try {
      for (const currentFile of files) {
        const start = await fetch("/api/couples/photos", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "upload", contentType: currentFile.type, albumId: albumId || null, calendarEventId: calendarEventId || null, entryId: recipeEntryId || null }) });
        const upload = await start.json();
        if (!start.ok) throw new Error(upload.error || "Не удалось начать загрузку.");
        const form = new FormData();
        for (const [key, value] of Object.entries(upload.fields as Record<string, string>)) form.append(key, value);
        form.append("file", currentFile);
        const stored = await fetch(upload.url as string, { method: "POST", body: form });
        if (!stored.ok) throw new Error("Хранилище не приняло файл. Проверьте CORS bucket.");
        const completed = await fetch("/api/couples/photos", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "complete", id: upload.id, albumId: albumId || null, calendarEventId: calendarEventId || null, entryId: recipeEntryId || null, caption, takenAt: takenAt ? new Date(takenAt).toISOString() : null }) });
        const result = await completed.json();
        if (!completed.ok) throw new Error(result.error || "Не удалось проверить и сохранить фотографию.");
        completedCount += 1;
      }
      setFiles([]); setCaption(""); setTakenAt(""); setAlbumId(""); setCalendarEventId(""); setRecipeEntryId("");
      const input = document.getElementById("couple-photo-file") as HTMLInputElement | null;
      if (input) input.value = "";
      await load();
      setMessage(completedCount === 1 ? "Фотография добавлена в общее пространство." : `Добавлено фотографий: ${completedCount}.`);
    } catch (error) {
      setFiles(files.slice(completedCount));
      const detail = error instanceof Error ? error.message : "Не удалось загрузить фотографии.";
      setMessage(completedCount ? `Успешно сохранено ${completedCount} из ${files.length}. Выберите оставшиеся фотографии отдельно. ${detail}` : detail);
      if (completedCount) await load();
    } finally { setBusy(false); }
  }

  function chooseFiles(fileList: FileList | null) {
    const selected = Array.from(fileList ?? []);
    if (selected.some((candidate) => /\.(?:heic|heif)$/iu.test(candidate.name) || /image\/(?:heic|heif)/iu.test(candidate.type))) {
      setFiles([]);
      setMessage("Формат HEIC/HEIF пока не поддерживается. На iPhone выберите JPEG в настройках камеры или экспортируйте фото как JPEG.");
      return;
    }
    if (selected.length > 5) { setFiles([]); setMessage("За один раз можно загрузить не больше пяти фотографий."); return; }
    setFiles(selected);
    setMessage("");
  }

  async function remove() {
    if (!pendingDelete) return;
    setBusy(true);
    try {
      const response = await fetch(`/api/couples/photos?id=${encodeURIComponent(pendingDelete.id)}`, { method: "DELETE" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Не удалось удалить фотографию.");
      setPendingDelete(null); await load();
    } catch (error) { setMessage(error instanceof Error ? error.message : "Не удалось удалить фотографию."); }
    finally { setBusy(false); }
  }

  async function toggleFavorite(photo: Photo) {
    try {
      const response = await fetch("/api/couples/photos", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: photo.id, isFavorite: !photo.isFavorite }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Не удалось обновить избранное.");
      setPhotos((current) => current.map((item) => item.id === photo.id ? { ...item, isFavorite: result.photo.isFavorite } : item));
      setSelectedPhoto((current) => current?.id === photo.id ? { ...current, isFavorite: result.photo.isFavorite } : current);
    } catch (error) { setMessage(error instanceof Error ? error.message : "Не удалось обновить избранное."); }
  }

  function beginAlbumEdit(album: Album | null = null) {
    setEditingAlbum(album);
    setAlbumTitle(album?.title ?? "");
    setAlbumDescription(album?.description ?? "");
    setAlbumStartsOn(album?.startsOn?.slice(0, 10) ?? "");
    setAlbumEndsOn(album?.endsOn?.slice(0, 10) ?? "");
    setShowAlbumForm(true);
  }

  async function saveAlbum(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true); setMessage("");
    try {
      const response = await fetch("/api/couples/albums", {
        method: editingAlbum ? "PATCH" : "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...(editingAlbum ? { id: editingAlbum.id } : {}), title: albumTitle, description: albumDescription, startsOn: albumStartsOn || null, endsOn: albumEndsOn || null }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Не удалось сохранить альбом.");
      setShowAlbumForm(false); setEditingAlbum(null); await load();
      if (result.album?.id) setSelectedAlbumId(result.album.id);
      setMessage("Альбом сохранён.");
    } catch (error) { setMessage(error instanceof Error ? error.message : "Не удалось сохранить альбом."); }
    finally { setBusy(false); }
  }

  async function deleteAlbum() {
    if (!pendingDeleteAlbum) return;
    setBusy(true);
    try {
      const response = await fetch(`/api/couples/albums?id=${encodeURIComponent(pendingDeleteAlbum.id)}`, { method: "DELETE" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Не удалось удалить альбом.");
      if (selectedAlbumId === pendingDeleteAlbum.id) setSelectedAlbumId("");
      setPendingDeleteAlbum(null); await load();
    } catch (error) { setMessage(error instanceof Error ? error.message : "Не удалось удалить альбом."); }
    finally { setBusy(false); }
  }

  async function savePhotoDetails() {
    if (!selectedPhoto) return;
    setBusy(true);
    try {
      const response = await fetch("/api/couples/photos", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
        id: selectedPhoto.id, caption: photoCaption, takenAt: photoTakenAt ? new Date(`${photoTakenAt}T12:00:00`).toISOString() : null, albumId: photoAlbumId || null,
      }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Не удалось изменить фотографию.");
      setSelectedPhoto((current) => current ? { ...current, ...result.photo } : current);
      await load(); setMessage("Изменения фотографии сохранены.");
    } catch (error) { setMessage(error instanceof Error ? error.message : "Не удалось изменить фотографию."); }
    finally { setBusy(false); }
  }

  async function setAlbumCover(photo: Photo) {
    const targetAlbumId = photoAlbumId || photo.albumId;
    const album = albums.find((item) => item.id === targetAlbumId);
    if (!album) return;
    setBusy(true);
    try {
      const response = await fetch("/api/couples/albums", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: album.id, coverPhotoId: photo.id }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Не удалось установить обложку альбома.");
      await load();
      setSelectedPhoto((current) => current?.id === photo.id ? { ...current, albumId: targetAlbumId } : current);
    } catch (error) { setMessage(error instanceof Error ? error.message : "Не удалось установить обложку."); }
    finally { setBusy(false); }
  }

  const openPhoto = useCallback((photo: Photo) => {
    setZoomed(false);
    setSelectedPhoto(photo); setPhotoCaption(photo.caption);
    setPhotoTakenAt(photo.takenAt ? new Date(photo.takenAt).toISOString().slice(0, 10) : "");
    setPhotoAlbumId(photo.albumId ?? "");
  }, []);

  async function movePhoto(photo: Photo, direction: "up" | "down") {
    setBusy(true);
    try {
      const response = await fetch("/api/couples/photos", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "move", id: photo.id, direction }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Не удалось изменить порядок.");
      await load();
    } catch (error) { setMessage(error instanceof Error ? error.message : "Не удалось изменить порядок."); }
    finally { setBusy(false); }
  }

  const visiblePhotos = useMemo(() => photos.filter((photo) => (!selectedAlbumId || photo.albumId === selectedAlbumId) && (filter !== "favorites" || photo.isFavorite)).slice().sort((left, right) => filter === "chronology"
    ? new Date(left.takenAt || left.createdAt).getTime() - new Date(right.takenAt || right.createdAt).getTime()
    : selectedAlbumId ? left.sortOrder - right.sortOrder || new Date(left.createdAt).getTime() - new Date(right.createdAt).getTime() : new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime()), [photos, selectedAlbumId, filter]);

  const stepPhoto = useCallback((direction: -1 | 1) => {
    if (!selectedPhoto) return;
    const index = visiblePhotos.findIndex((photo) => photo.id === selectedPhoto.id);
    const next = visiblePhotos[index + direction];
    if (next) openPhoto(next);
  }, [openPhoto, selectedPhoto, visiblePhotos]);

  useEffect(() => {
    if (!selectedPhoto) return;
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "ArrowLeft") stepPhoto(-1);
      if (event.key === "ArrowRight") stepPhoto(1);
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [selectedPhoto, stepPhoto]);

  return <section className="mt-8 rounded-2xl border border-[#e4dfd4] bg-white/70 p-5">
    <p className="eyebrow">ВАША ИСТОРИЯ</p><h2 className="mt-2 text-xl">Общие фотографии</h2>
    <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
      <p className="text-sm text-[var(--muted)]">Альбомы сохраняют фотографии и даты вместе. Удаление альбома не удаляет сами фотографии.</p>
      <button type="button" onClick={() => beginAlbumEdit()} className="min-h-11 rounded-xl border border-[var(--line)] px-4 py-2 text-sm text-[var(--forest)]">Создать альбом</button>
    </div>
    <div className="mt-4 flex gap-2 overflow-x-auto pb-2">
      <button type="button" aria-pressed={!selectedAlbumId} onClick={() => setSelectedAlbumId("")} className={`min-h-10 shrink-0 rounded-full px-4 text-sm ${!selectedAlbumId ? "bg-[var(--forest)] text-white" : "border border-[var(--line)]"}`}>Все фотографии</button>
      {albums.map((album) => <button key={album.id} type="button" aria-pressed={selectedAlbumId === album.id} onClick={() => setSelectedAlbumId(album.id)} className={`min-h-10 shrink-0 rounded-full px-4 text-sm ${selectedAlbumId === album.id ? "bg-[var(--forest)] text-white" : "border border-[var(--line)]"}`}>{album.title} · {album.photoCount}</button>)}
    </div>
    {selectedAlbumId && albums.find((album) => album.id === selectedAlbumId) && <div className="mt-2 flex flex-wrap gap-2">
      <button type="button" onClick={() => beginAlbumEdit(albums.find((album) => album.id === selectedAlbumId) ?? null)} className="min-h-10 rounded-lg px-3 text-sm text-[var(--forest)] underline">Изменить альбом</button>
      <button type="button" onClick={() => setPendingDeleteAlbum(albums.find((album) => album.id === selectedAlbumId) ?? null)} className="min-h-10 rounded-lg px-3 text-sm text-[#8b3c30] underline">Удалить альбом</button>
    </div>}
      <form onSubmit={submit} className="mt-4 grid gap-3">
      <label className="grid gap-1 text-sm">Фотографии (до 5 файлов, JPEG, PNG или WebP, до 10 МБ каждый)<input id="couple-photo-file" type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif" multiple required onChange={(event) => chooseFiles(event.target.files)} className="rounded-xl border border-[#d8d2c5] bg-[#fbfaf7] p-3" /></label>
      {files.length > 0 && <p className="text-xs text-[var(--muted)]">Выбрано фотографий: {files.length}. Подпись и дата применятся к каждой.</p>}
      <label className="grid gap-1 text-sm">Подпись<input maxLength={500} value={caption} onChange={(event) => setCaption(event.target.value)} className="rounded-xl border border-[#d8d2c5] bg-[#fbfaf7] px-3 py-3" /></label>
      <label className="grid gap-1 text-sm">Дата<input type="date" value={takenAt} onChange={(event) => setTakenAt(event.target.value)} className="rounded-xl border border-[#d8d2c5] bg-[#fbfaf7] px-3 py-3" /></label>
      <label className="grid gap-1 text-sm">Альбом<select value={albumId} onChange={(event) => setAlbumId(event.target.value)} className="rounded-xl border border-[#d8d2c5] bg-[#fbfaf7] px-3 py-3"><option value="">Без альбома</option>{albums.map((album) => <option key={album.id} value={album.id}>{album.title}</option>)}</select></label>
    <label className="grid gap-1 text-sm">Прикрепить к рецепту<select value={recipeEntryId} onChange={(event) => setRecipeEntryId(event.target.value)} className="rounded-xl border border-[#d8d2c5] bg-[#fbfaf7] px-3 py-3"><option value="">Не прикреплять</option>{recipes.map((recipe) => <option key={recipe.id} value={recipe.id}>{recipe.title}</option>)}</select></label>
      <label className="grid gap-1 text-sm">Событие календаря (необязательно)<select value={calendarEventId} onChange={(event) => setCalendarEventId(event.target.value)} className="rounded-xl border border-[#d8d2c5] bg-[#fbfaf7] px-3 py-3"><option value="">Не связывать</option>{events.map((event) => <option key={event.id} value={event.id}>{event.title} · {new Date(event.startsAt).toLocaleDateString("ru-RU")}</option>)}</select></label>
      <button disabled={busy || !files.length} className="rounded-xl bg-[#29483A] px-4 py-3 text-sm font-medium text-white disabled:opacity-60">{busy ? "Обрабатываем..." : files.length > 1 ? `Загрузить ${files.length} фотографии` : "Загрузить фотографию"}</button>
    </form>
    {message && <p role="status" className="mt-3 text-sm text-[#8b3c30]">{message}</p>}
    <div role="tablist" aria-label="Виды воспоминаний" className="mt-5 grid grid-cols-3 gap-1 rounded-xl bg-[#f4f1e9] p-1">{[["all", "Все"], ["chronology", "Хронология"], ["favorites", "Избранное"]].map(([value, label]) => <button key={value} type="button" role="tab" aria-selected={filter === value} onClick={() => setFilter(value as typeof filter)} className={`min-h-11 rounded-lg px-2 text-xs ${filter === value ? "bg-[#29483A] text-white" : "text-[#77776f]"}`}>{label}</button>)}</div>
    <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3">{visiblePhotos.map((photo, index) => {
      const album = albums.find((item) => item.id === photo.albumId);
      const dated = new Date(photo.takenAt || photo.createdAt);
      const month = `${dated.getFullYear()}-${String(dated.getMonth() + 1).padStart(2, "0")}`;
      const previous = index > 0 ? visiblePhotos[index - 1] : null;
      const previousDate = previous ? new Date(previous.takenAt || previous.createdAt) : null;
      const previousMonth = previousDate ? `${previousDate.getFullYear()}-${String(previousDate.getMonth() + 1).padStart(2, "0")}` : null;
      return <Fragment key={photo.id}>{filter === "chronology" && month !== previousMonth && <h3 className="col-span-full mt-3 font-serif text-lg capitalize">{dated.toLocaleDateString("ru-RU", { year: "numeric", month: "long" })}</h3>}<article className="overflow-hidden rounded-xl bg-[#f7f5ef]"><button type="button" onClick={() => openPhoto(photo)} aria-label="Открыть фотографию" className="block w-full"><Image src={photo.url} alt={photo.caption || "Фотография пары"} width={480} height={480} loading="lazy" unoptimized className="aspect-square w-full object-cover" /></button><div className="p-3">{album && <p className="text-[10px] uppercase tracking-wider text-[var(--gold)]">{album.title}{album.coverPhotoId === photo.id ? " · обложка" : ""}</p>}<p className="text-sm">{photo.caption || "Без подписи"}</p>{photo.takenAt && <p className="mt-1 text-xs text-[#77776f]">{new Date(photo.takenAt).toLocaleDateString("ru-RU")}</p>}<div className="mt-2 flex justify-between gap-2"><button disabled={busy} type="button" onClick={() => void toggleFavorite(photo)} className="text-xs text-[#29483A]">{photo.isFavorite ? "Убрать из избранного" : "В избранное"}</button><button disabled={busy} type="button" onClick={() => setPendingDelete(photo)} className="text-xs text-[#8b3c30] underline">Удалить</button></div></div></article></Fragment>;
    })}</div>
    {nextCursor && <button type="button" disabled={loadingMore} onClick={() => { if (!nextCursor) return; setLoadingMore(true); void load(nextCursor, true).catch((error: unknown) => setMessage(error instanceof Error ? error.message : "Не удалось загрузить фотографии.")).finally(() => setLoadingMore(false)); }} className="mt-5 min-h-11 w-full rounded-xl border border-[var(--line)] px-4 py-3 text-sm text-[var(--forest)] disabled:opacity-60">{loadingMore ? "Загружаем…" : "Загрузить ещё"}</button>}
    {!visiblePhotos.length && <p className="mt-4 text-sm text-[#77776f]">{photos.length ? "В этом разделе пока нет фотографий." : "Пока фотографий нет. Загрузите первую — она останется в приватном хранилище TWO."}</p>}
    {showAlbumForm && <AppDialog title={editingAlbum ? "Изменить альбом" : "Новый альбом"} description="Добавляйте фотографии в альбом и связывайте его с датами вашей истории." onClose={() => setShowAlbumForm(false)} closeDisabled={busy}><form onSubmit={(event) => void saveAlbum(event)} className="grid gap-3"><label className="grid gap-1 text-sm">Название<input required maxLength={120} value={albumTitle} onChange={(event) => setAlbumTitle(event.target.value)} className="rounded-xl border border-[var(--line)] bg-[var(--ivory)] px-3 py-3" /></label><label className="grid gap-1 text-sm">Описание<textarea maxLength={3000} value={albumDescription} onChange={(event) => setAlbumDescription(event.target.value)} className="min-h-24 rounded-xl border border-[var(--line)] bg-[var(--ivory)] px-3 py-3" /></label><div className="grid grid-cols-2 gap-2"><label className="grid gap-1 text-sm">С даты<input type="date" value={albumStartsOn} onChange={(event) => setAlbumStartsOn(event.target.value)} className="min-w-0 rounded-xl border border-[var(--line)] bg-[var(--ivory)] px-2 py-3" /></label><label className="grid gap-1 text-sm">По дату<input type="date" value={albumEndsOn} onChange={(event) => setAlbumEndsOn(event.target.value)} className="min-w-0 rounded-xl border border-[var(--line)] bg-[var(--ivory)] px-2 py-3" /></label></div><button disabled={busy} className="rounded-xl bg-[var(--forest)] px-4 py-3 text-sm font-medium text-white">{busy ? "Сохраняем…" : "Сохранить альбом"}</button></form></AppDialog>}
    {selectedPhoto && <AppDialog title="Фотография" description={selectedPhoto.calendarEventId ? "Фотография связана с событием календаря." : "Приватное воспоминание вашей пары."} onClose={() => { setSelectedPhoto(null); setZoomed(false); }}><div className="grid gap-3"><div className="relative overflow-auto rounded-xl bg-black/5" onTouchStart={(event) => { touchStartX.current = event.touches[0]?.clientX ?? null; }} onTouchEnd={(event) => { const startX = touchStartX.current; const endX = event.changedTouches[0]?.clientX; touchStartX.current = null; if (startX !== null && endX !== undefined && Math.abs(endX - startX) > 55) stepPhoto(endX < startX ? 1 : -1); }}><Image src={selectedPhoto.url} alt={photoCaption || "Фотография пары"} width={1200} height={1200} unoptimized onDoubleClick={() => setZoomed((current) => !current)} className={`max-h-[55dvh] w-full rounded-xl object-contain transition-transform duration-200 ${zoomed ? "scale-150" : "scale-100"}`} /></div><div className="flex justify-between gap-2"><button type="button" disabled={visiblePhotos.findIndex((photo) => photo.id === selectedPhoto.id) <= 0} onClick={() => stepPhoto(-1)} className="min-h-11 rounded-xl border border-[var(--line)] px-3 text-sm disabled:opacity-40">← Предыдущая</button><button type="button" onClick={() => setZoomed((current) => !current)} className="min-h-11 rounded-xl border border-[var(--line)] px-3 text-sm">{zoomed ? "Уменьшить" : "Увеличить"}</button><button type="button" disabled={visiblePhotos.findIndex((photo) => photo.id === selectedPhoto.id) >= visiblePhotos.length - 1} onClick={() => stepPhoto(1)} className="min-h-11 rounded-xl border border-[var(--line)] px-3 text-sm disabled:opacity-40">Следующая →</button></div><p className="text-center text-xs text-[var(--muted)]">Свайпните для переключения · дважды коснитесь снимка для увеличения</p><label className="grid gap-1 text-sm">Подпись<input maxLength={500} value={photoCaption} onChange={(event) => setPhotoCaption(event.target.value)} className="rounded-xl border border-[var(--line)] bg-[var(--ivory)] px-3 py-3" /></label><label className="grid gap-1 text-sm">Дата<input type="date" value={photoTakenAt} onChange={(event) => setPhotoTakenAt(event.target.value)} className="rounded-xl border border-[var(--line)] bg-[var(--ivory)] px-3 py-3" /></label><label className="grid gap-1 text-sm">Альбом<select value={photoAlbumId} onChange={(event) => setPhotoAlbumId(event.target.value)} className="rounded-xl border border-[var(--line)] bg-[var(--ivory)] px-3 py-3"><option value="">Без альбома</option>{albums.map((album) => <option key={album.id} value={album.id}>{album.title}</option>)}</select></label><button disabled={busy} type="button" onClick={() => void savePhotoDetails()} className="rounded-xl bg-[var(--forest)] px-4 py-3 text-sm font-medium text-white">Сохранить изменения</button>{photoAlbumId && selectedPhoto.albumId === photoAlbumId && <button disabled={busy} type="button" onClick={() => void setAlbumCover(selectedPhoto)} className="rounded-xl border border-[var(--line)] px-4 py-3 text-sm">Сделать обложкой альбома</button>}<button type="button" onClick={() => void toggleFavorite(selectedPhoto)} className="rounded-xl border border-[var(--line)] px-4 py-3 text-sm">{selectedPhoto.isFavorite ? "Убрать из избранного" : "Добавить в избранное"}</button>{selectedPhoto.albumId && <div className="flex gap-2"><button type="button" disabled={busy || visiblePhotos.findIndex((photo) => photo.id === selectedPhoto.id) <= 0} onClick={() => void movePhoto(selectedPhoto, "up")} className="min-h-11 flex-1 rounded-xl border border-[var(--line)] px-3 text-sm disabled:opacity-40">Переместить выше</button><button type="button" disabled={busy || visiblePhotos.findIndex((photo) => photo.id === selectedPhoto.id) >= visiblePhotos.length - 1} onClick={() => void movePhoto(selectedPhoto, "down")} className="min-h-11 flex-1 rounded-xl border border-[var(--line)] px-3 text-sm disabled:opacity-40">Переместить ниже</button></div>}</div></AppDialog>}
    {pendingDeleteAlbum && <AppDialog title="Удалить альбом?" description="Фотографии останутся в общем архиве, но больше не будут сгруппированы в этот альбом." onClose={() => setPendingDeleteAlbum(null)} closeDisabled={busy}><div className="grid gap-3"><button type="button" disabled={busy} onClick={() => void deleteAlbum()} className="rounded-xl bg-[#8b3c30] px-4 py-3 text-sm font-medium text-white">{busy ? "Удаляем…" : "Удалить альбом"}</button><button type="button" disabled={busy} onClick={() => setPendingDeleteAlbum(null)} className="rounded-xl border border-[var(--line)] px-4 py-3 text-sm">Отмена</button></div></AppDialog>}
    {pendingDelete && <AppDialog title="Удалить фотографию?" description="Фотография будет удалена из общего пространства для обоих участников." onClose={() => setPendingDelete(null)} closeDisabled={busy}><div className="grid gap-3"><button type="button" disabled={busy} onClick={() => void remove()} className="rounded-xl bg-[#8b3c30] px-4 py-3 text-sm font-medium text-white">{busy ? "Удаляем…" : "Удалить фотографию"}</button><button type="button" disabled={busy} onClick={() => setPendingDelete(null)} className="rounded-xl border border-[var(--line)] px-4 py-3 text-sm">Отмена</button></div></AppDialog>}
  </section>;
}
