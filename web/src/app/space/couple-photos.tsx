"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import Image from "next/image";

type Photo = { id: string; entryId: string | null; contentType: string; caption: string; takenAt: string | null; createdAt: string; url: string };
type Plan = { id: string; title: string; startsAt: string | null };
const MAX_BYTES = 10 * 1024 * 1024;
const ACCEPTED = new Set(["image/jpeg", "image/png", "image/webp"]);

export default function CouplePhotos() {
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [file, setFile] = useState<File | null>(null);
  const [caption, setCaption] = useState("");
  const [takenAt, setTakenAt] = useState("");
  const [entryId, setEntryId] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const response = await fetch("/api/couples/photos", { cache: "no-store" });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || "Не удалось загрузить фотографии.");
    setPhotos(body.photos);
  }, []);

  useEffect(() => {
    let active = true;
    void fetch("/api/couples/entries?kind=plan", { cache: "no-store" }).then((response) => response.json()).then((body) => {
      if (active && Array.isArray(body.entries)) setPlans(body.entries);
    }).catch(() => undefined);
    void Promise.resolve().then(load).catch((error: unknown) => { if (active) setMessage(error instanceof Error ? error.message : "Не удалось загрузить фотографии."); });
    return () => { active = false; };
  }, [load]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file) return;
    setMessage("");
    if (!ACCEPTED.has(file.type)) { setMessage("Выберите изображение JPEG, PNG или WebP."); return; }
    if (file.size < 1 || file.size > MAX_BYTES) { setMessage("Размер файла должен быть не больше 10 МБ."); return; }
    setBusy(true);
    try {
      const start = await fetch("/api/couples/photos", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "upload", contentType: file.type, entryId: entryId || null }) });
      const upload = await start.json();
      if (!start.ok) throw new Error(upload.error || "Не удалось начать загрузку.");
      const form = new FormData();
      for (const [key, value] of Object.entries(upload.fields as Record<string, string>)) form.append(key, value);
      form.append("file", file);
      const stored = await fetch(upload.url as string, { method: "POST", body: form });
      if (!stored.ok) throw new Error("Хранилище не приняло файл. Проверьте CORS bucket.");
      const completed = await fetch("/api/couples/photos", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "complete", id: upload.id, entryId: entryId || null, caption, takenAt: takenAt ? new Date(takenAt).toISOString() : null }) });
      const result = await completed.json();
      if (!completed.ok) throw new Error(result.error || "Не удалось проверить и сохранить фотографию.");
      setFile(null); setCaption(""); setTakenAt(""); setEntryId("");
      const input = document.getElementById("couple-photo-file") as HTMLInputElement | null;
      if (input) input.value = "";
      await load();
      setMessage("Фотография добавлена в общее пространство.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Не удалось загрузить фотографию.");
    } finally { setBusy(false); }
  }

  async function remove(id: string) {
    if (!window.confirm("Удалить эту фотографию для обоих участников?")) return;
    setBusy(true);
    try {
      const response = await fetch(`/api/couples/photos?id=${encodeURIComponent(id)}`, { method: "DELETE" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Не удалось удалить фотографию.");
      await load();
    } catch (error) { setMessage(error instanceof Error ? error.message : "Не удалось удалить фотографию."); }
    finally { setBusy(false); }
  }

  return <section className="mt-8 rounded-2xl border border-[#e4dfd4] bg-white/70 p-5">
    <p className="eyebrow">ВАША ИСТОРИЯ</p><h2 className="mt-2 text-xl">Общие фотографии</h2>
    <form onSubmit={submit} className="mt-4 grid gap-3">
      <label className="grid gap-1 text-sm">Фотография (JPEG, PNG или WebP, до 10 МБ)<input id="couple-photo-file" type="file" accept="image/jpeg,image/png,image/webp" required onChange={(event) => setFile(event.target.files?.[0] ?? null)} className="rounded-xl border border-[#d8d2c5] bg-[#fbfaf7] p-3" /></label>
      <label className="grid gap-1 text-sm">Подпись<input maxLength={500} value={caption} onChange={(event) => setCaption(event.target.value)} className="rounded-xl border border-[#d8d2c5] bg-[#fbfaf7] px-3 py-3" /></label>
      <label className="grid gap-1 text-sm">Дата<input type="date" value={takenAt} onChange={(event) => setTakenAt(event.target.value)} className="rounded-xl border border-[#d8d2c5] bg-[#fbfaf7] px-3 py-3" /></label>
      <label className="grid gap-1 text-sm">Связать с планом или событием<select value={entryId} onChange={(event) => setEntryId(event.target.value)} className="rounded-xl border border-[#d8d2c5] bg-[#fbfaf7] px-3 py-3"><option value="">Не связывать</option>{plans.map((plan) => <option key={plan.id} value={plan.id}>{plan.title}</option>)}</select></label>
      <button disabled={busy || !file} className="rounded-xl bg-[#29483A] px-4 py-3 text-sm font-medium text-white disabled:opacity-60">{busy ? "Обрабатываем..." : "Загрузить фотографию"}</button>
    </form>
    {message && <p role="status" className="mt-3 text-sm text-[#8b3c30]">{message}</p>}
    <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3">{photos.map((photo) => <article key={photo.id} className="overflow-hidden rounded-xl bg-[#f7f5ef]"><a href={photo.url} target="_blank" rel="noreferrer"><Image src={photo.url} alt={photo.caption || "Фотография пары"} width={480} height={480} unoptimized className="aspect-square w-full object-cover" /></a><div className="p-3"><p className="text-sm">{photo.caption || "Без подписи"}</p>{photo.takenAt && <p className="mt-1 text-xs text-[#77776f]">{new Date(photo.takenAt).toLocaleDateString("ru-RU")}</p>}<button disabled={busy} type="button" onClick={() => remove(photo.id)} className="mt-2 text-xs text-[#8b3c30] underline">Удалить</button></div></article>)}</div>
    {photos.length === 0 && <p className="mt-4 text-sm text-[#77776f]">Пока фотографий нет. После подключения приватного хранилища можно добавить первую.</p>}
  </section>;
}
