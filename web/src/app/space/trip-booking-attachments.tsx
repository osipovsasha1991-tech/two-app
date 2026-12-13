"use client";

import { DeviceActionsContext } from "@/components/device-actions";
import { useCallback, useContext, useEffect, useRef, useState } from "react";

type Attachment = { id: string; fileName: string; contentType: string; byteSize: string; createdAt: string };
type UploadItem = { key: string; file: File; progress: number; error: string };
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const noStore = { cache: "no-store" as RequestCache };

function formatBytes(value: string | number) {
  const bytes = Number(value);
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} МБ` : `${Math.max(1, Math.round(bytes / 1024))} КБ`;
}

export default function TripBookingAttachments({ bookingId }: { bookingId: string }) {
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [uploads, setUploads] = useState<UploadItem[]>([]);
  const device = useContext(DeviceActionsContext);
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch(`/api/couples/trips/bookings/${bookingId}/attachments`, noStore);
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Не удалось загрузить список файлов.");
      setAttachments(Array.isArray(result.attachments) ? result.attachments : []);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Не удалось загрузить список файлов.");
    } finally { setLoading(false); }
  }, [bookingId]);

  useEffect(() => { void Promise.resolve().then(load); }, [load]);

  function uploadOne(item: UploadItem) {
    if (device) {
      return device.uploadAttachment(bookingId, item.file).then(() => {
        setUploads((current) => current.filter((upload) => upload.key !== item.key));
      }).catch(() => {
        setUploads((current) => current.map((upload) => upload.key === item.key
          ? { ...upload, error: "Не удалось загрузить файл." } : upload));
      });
    }
    return new Promise<void>((resolve) => {
      const xhr = new XMLHttpRequest();
      const form = new FormData();
      form.append("file", item.file, item.file.name);
      xhr.open("POST", `/api/couples/trips/bookings/${bookingId}/attachments`);
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable) setUploads((current) => current.map((upload) => upload.key === item.key ? { ...upload, progress: Math.round(event.loaded / event.total * 100) } : upload));
      };
      xhr.onload = () => {
        let body: { error?: string } = {};
        try { body = JSON.parse(xhr.responseText) as { error?: string }; } catch { /* use the safe fallback below */ }
        if (xhr.status >= 200 && xhr.status < 300) {
          setUploads((current) => current.filter((upload) => upload.key !== item.key));
          resolve();
          return;
        }
        setUploads((current) => current.map((upload) => upload.key === item.key ? { ...upload, error: body.error || "Не удалось загрузить файл." } : upload));
        resolve();
      };
      xhr.onerror = () => {
        setUploads((current) => current.map((upload) => upload.key === item.key ? { ...upload, error: "Соединение прервалось. Повторите загрузку." } : upload));
        resolve();
      };
      xhr.onabort = () => {
        setUploads((current) => current.map((upload) => upload.key === item.key ? { ...upload, error: "Загрузка отменена." } : upload));
        resolve();
      };
      xhr.send(form);
    });
  }

  async function uploadQueue(items: UploadItem[]) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setMessage("");
    try {
      for (const item of items) {
        if (!uploads.some((upload) => upload.key === item.key)) continue;
        await uploadOne(item);
      }
      await load();
    } finally { busyRef.current = false; setBusy(false); }
  }

  function chooseFiles(files: FileList | null) {
    if (!files?.length) return;
    const accepted = Array.from(files).map((file) => ({ key: `${file.name}:${file.size}:${file.lastModified}`, file, progress: 0, error: file.size > MAX_FILE_BYTES ? "Файл больше 20 МБ." : "" }));
    setUploads((current) => [...current, ...accepted.filter((item) => !current.some((existing) => existing.key === item.key))]);
    setMessage("");
  }

  async function remove(attachment: Attachment) {
    if (!window.confirm(`Удалить «${attachment.fileName}»?`)) return;
    try {
      const response = await fetch(`/api/couples/trips/attachments/${attachment.id}`, { method: "DELETE" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Не удалось удалить файл.");
      setAttachments((current) => current.filter((item) => item.id !== attachment.id));
      setMessage("Файл удалён. Очистка хранилища завершится автоматически.");
    } catch (error) { setMessage(error instanceof Error ? error.message : "Не удалось удалить файл."); }
  }

  return <section className="mt-4 border-t border-[var(--line)] pt-3" aria-label="Вложения бронирования">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h4 className="text-sm font-medium">Билеты и документы</h4>
      <label className="inline-flex min-h-11 cursor-pointer items-center rounded-full border border-[var(--line)] px-3 text-sm text-[var(--forest)]">
        Добавить файлы
        <input type="file" multiple accept=".pdf,.jpg,.jpeg,.png,.webp,.heic,.heif,application/pdf,image/jpeg,image/png,image/webp,image/heic,image/heif" className="sr-only" onChange={(event) => { chooseFiles(event.currentTarget.files); event.currentTarget.value = ""; }} />
      </label>
    </div>
    <p className="mt-1 text-xs text-[var(--muted)]">PDF и изображения, до 20 МБ на файл. Доступны только вам и партнёру.</p>
    {!!uploads.length && <ul className="mt-3 grid gap-2">{uploads.map((upload) => <li key={upload.key} className="rounded-xl bg-[var(--ivory)] p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2"><span className="min-w-0 break-all">{upload.file.name}</span><span className="text-xs text-[var(--muted)]">{formatBytes(upload.file.size)}</span></div>
      {upload.error ? <p role="status" className="mt-2 text-xs text-[var(--color-error)]">{upload.error}</p> : <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white"><div className="h-full bg-[var(--forest)] transition-[width]" style={{ width: `${upload.progress}%` }} /></div>}
      <button type="button" disabled={busy || !upload.error && upload.file.size > MAX_FILE_BYTES} onClick={() => void uploadQueue([upload])} className="mt-2 min-h-11 text-sm text-[var(--forest)] underline">{upload.error ? "Повторить" : "Загрузить"}</button>
      <button type="button" onClick={() => setUploads((current) => current.filter((item) => item.key !== upload.key))} className="ml-4 min-h-11 text-sm text-[var(--muted)] underline">Убрать</button>
    </li>)}</ul>}
    {uploads.some((item) => !item.error) && <button type="button" onClick={() => void uploadQueue(uploads.filter((item) => !item.error))} className="mt-2 min-h-11 text-sm font-medium text-[var(--forest)] underline">Загрузить оставшиеся</button>}
    {message && <p role="status" className="mt-2 text-xs text-[var(--muted)]">{message}</p>}
    {loading ? <p className="mt-2 text-xs text-[var(--muted)]">Загружаем файлы…</p> : attachments.length > 0 ? <ul className="mt-2 grid gap-2">{attachments.map((attachment) => <li key={attachment.id} className="flex min-w-0 items-center gap-2 rounded-xl bg-[var(--ivory)] p-3 text-sm">
      <span aria-hidden="true" className="shrink-0 text-[var(--gold)]">{attachment.contentType === "application/pdf" ? "PDF" : "Фото"}</span>
      <a href={`/api/couples/trips/attachments/${attachment.id}`} target="_blank" rel="noopener noreferrer" className="min-w-0 flex-1 truncate text-[var(--forest)] underline">{attachment.fileName}</a>
      <span className="shrink-0 text-xs text-[var(--muted)]">{formatBytes(attachment.byteSize)}</span>
      <a href={`/api/couples/trips/attachments/${attachment.id}?download=1`} className="min-h-11 shrink-0 px-1 text-xs text-[var(--forest)] underline">Скачать</a>
      <button type="button" onClick={() => void remove(attachment)} aria-label={`Удалить ${attachment.fileName}`} className="min-h-11 shrink-0 px-1 text-sm text-[var(--color-error)]">×</button>
    </li>)}</ul> : <p className="mt-2 text-xs text-[var(--muted)]">Пока нет вложений.</p>}
  </section>;
}
