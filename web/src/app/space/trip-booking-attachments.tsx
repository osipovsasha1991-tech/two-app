"use client";
import {useConfirmation} from "@/components/confirmation";

import { useEffect, useRef, useState } from "react";

import {useOfflineClient,useOfflineFetch,useOfflineState} from "./offline-provider";
import {useOfflineAsset} from "./offline-asset";
import {filesFor} from "@/lib/offline-contract";
import AppDialog from "@/components/app-dialog";
import { useUpdateBlocker } from "../pwa-activity";
import { MAX_TRIP_ATTACHMENT_BYTES as MAX_FILE_BYTES } from "@/lib/trip-attachment-core.mjs";

type Attachment = { id: string; fileName: string; contentType: string; byteSize: string; createdAt: string };
type UploadItem = { key: string; file: File; progress: number; error: string; invalid: boolean };

const noStore = { cache: "no-store" as RequestCache };

function formatBytes(value: string | number) {
  const bytes = Number(value);
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} МБ` : `${Math.max(1, Math.round(bytes / 1024))} КБ`;
}

export default function TripBookingAttachments({ bookingId }: { bookingId: string }) {
  const ask = useConfirmation();
  const client=useOfflineClient();
  const request=useOfflineFetch();
  const offline=useOfflineState();
  const [revision,refresh]=useState(0);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [preview, setPreview] = useState<Attachment | null>(null);
  const document=useOfflineAsset(preview?`/api/couples/trips/attachments/${preview.id}`:undefined);
  const [uploads, setUploads] = useState<UploadItem[]>([]);
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  useUpdateBlocker(busy || uploads.length > 0);
  const picker = useRef<HTMLInputElement>(null);
  const active = useRef<{key:string; xhr:XMLHttpRequest} | null>(null);
  const cancelled = useRef(new Set<string>());
  const busyRef = useRef(false);

  useEffect(() => {
    let live = true;
    const controller = new AbortController();
    request(filesFor(bookingId), { ...noStore, signal:controller.signal })
      .then(async response => {
        if (!response.ok) throw Error();
        const data = await response.json();
        if (live) setAttachments(data.attachments);
      })
      .catch(() => { if (live) setMessage("Не удалось загрузить список файлов."); })
      .finally(() => { if (live) setLoading(false); });
    return () => {
      live = false;
      controller.abort();
    };
  }, [bookingId,request,revision]);

  useEffect(()=>()=>{
    busyRef.current=false;
    active.current?.xhr.abort();
  },[bookingId]);

  function update(key: string, patch: Partial<UploadItem>) {
    setUploads(current => current.map(item => item.key === key ? {...item,...patch} : item));
  }

  async function uploadOne(item: UploadItem) {
    try {
      if(await client?.enqueueFile(filesFor(bookingId),item.file,{},item.key)) {
        setUploads(current=>current.filter(upload=>upload.key!==item.key));
        setMessage("Сохранено на устройстве · "+item.file.name);
        refresh(n=>n+1);
        return;
      }
    } catch(error) {
      update(item.key,{error:error instanceof Error?error.message:"Не удалось сохранить файл."});
      return;
    }
    return new Promise<void>(resolve => {
      const xhr = new XMLHttpRequest();
      active.current = {key:item.key, xhr};
      const form = new FormData();
      form.append("file", item.file, item.file.name);
      xhr.open("POST", `/api/couples/trips/bookings/${bookingId}/attachments`);
      xhr.timeout = 90000;
      xhr.upload.onprogress = event => {
        if (event.lengthComputable) update(item.key, {progress:Math.round(event.loaded / event.total * 100)});
      };
      xhr.onload = () => {
        let body: {error?:string;attachment?:Attachment} = {};
        try { body = JSON.parse(xhr.responseText); } catch { /* proxy error */ }
        const saved = body?.attachment;
        if (xhr.status === 201 && saved?.id) {
          setAttachments(current => [...current.filter(a => a.id !== saved.id),saved]);
          setUploads(current => current.filter(upload => upload.key !== item.key));
          setMessage("Сохранено · " + saved.fileName);
        } else {
          update(item.key,{error:body?.error || "Не удалось загрузить файл.",invalid:[413,415].includes(xhr.status)});
        }
      };
      xhr.onerror = xhr.ontimeout = () => update(item.key,{error:"Соединение прервалось. Проверьте список и повторите загрузку."});
      xhr.onloadend = () => { active.current = null; resolve(); };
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
        if (!busyRef.current || cancelled.current.has(item.key) || item.invalid) continue;
        update(item.key,{error:"",progress:0});
        await uploadOne(item);
      }
    } finally {
      cancelled.current.clear();
      busyRef.current = false;
      setBusy(false);
    }
  }

  function chooseFiles(files: FileList | null) {
    if (!files?.length || busyRef.current) return;
    const selected = Array.from(files, file => {
      const error = !file.size ? "Файл пуст." : file.size > MAX_FILE_BYTES ? "Файл больше 20 МБ." :
        !/\.(pdf|jpe?g|png|webp|heic|heif)$/i.test(file.name) ? "Выберите PDF или изображение." : "";
      return {key:crypto.randomUUID(),file,progress:0,error,invalid:!!error};
    });
    setUploads(current => [...current,...selected]);
    void uploadQueue(selected);
  }

  function cancel(key: string) {
    if (busyRef.current) cancelled.current.add(key);
    if (active.current?.key === key) active.current.xhr.abort();
    setUploads(current => current.filter(item => item.key !== key));
  }

  async function remove(attachment: Attachment) {
    if (!await ask("Удалить файл", `Удалить «${attachment.fileName}»?`)) return;
    try {
      const response = await request(filesFor(bookingId)+"&id="+attachment.id, { method: "DELETE" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Не удалось удалить файл.");
      setAttachments((current) => current.filter((item) => item.id !== attachment.id));
      setMessage(offline?.disconnected?"Файл будет удалён после синхронизации.":"Файл удалён. Очистка хранилища завершится автоматически.");
    } catch (error) { setMessage(error instanceof Error ? error.message : "Не удалось удалить файл."); }
  }

  return <section className="mt-4 border-t border-[var(--line)] pt-3" aria-label="Вложения бронирования">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h4 className="text-sm font-medium">Билеты и документы</h4>
      <button type="button" disabled={busy || loading} onClick={() => picker.current?.click()}
        className="min-h-11 scroll-mb-24 rounded-full border border-[var(--line)] px-3 text-sm text-[var(--forest)] disabled:opacity-60">
        {busy ? "Загрузка…" : "Добавить документ"}
      </button>
      <input ref={picker} hidden type="file" multiple accept=".pdf,.jpg,.jpeg,.png,.webp,.heic,.heif,application/pdf,image/jpeg,image/png,image/webp,image/heic,image/heif"
        onChange={event => { chooseFiles(event.currentTarget.files); event.currentTarget.value = ""; }} />
    </div>
    <p className="mt-1 text-xs text-[var(--muted)]">PDF и изображения, до 20 МБ на файл. Доступны только вам и партнёру.</p>
    {!!uploads.length && <ul className="mt-3 grid min-w-0 gap-2">{uploads.map(upload =>
      <li key={upload.key} className="min-w-0 rounded-xl bg-[var(--ivory)] p-3 text-sm">
        <p className="break-all">{upload.file.name} · {formatBytes(upload.file.size)}</p>
        {upload.error ? <p role="alert" className="text-[var(--color-error)]">{upload.error}</p> :
          <p role="status">{upload.progress === 100 ? "Сохраняем…" : `Загрузка · ${upload.progress}%`}</p>}
        {upload.error && !upload.invalid && <button type="button" disabled={busy} onClick={() => void uploadQueue([upload])}
          className="mr-4 min-h-11 scroll-mb-24 text-[var(--forest)] underline">Повторить</button>}
        <button type="button" disabled={busy&&offline?.filesEnabled} onClick={() => cancel(upload.key)} className="min-h-11 scroll-mb-24 text-[var(--muted)] underline">{upload.error ? "Убрать" : "Отменить"}</button>
      </li>)}</ul>}
    {message && <p role="status" className="mt-2 break-all text-xs text-[var(--muted)]">{message}</p>}
    {loading ? <p className="mt-2 text-xs text-[var(--muted)]">Загружаем файлы…</p> : attachments.length > 0 ?
      <ul className="mt-2 grid min-w-0 gap-2">{attachments.map(attachment =>
        <AttachmentRow key={attachment.id} attachment={attachment} remove={remove} setPreview={setPreview}/>)}</ul> : <p className="mt-2 text-xs text-[var(--muted)]">Пока нет вложений.</p>}
    {preview && <AppDialog title="Документ" description={preview.fileName} stickyHeader fullScreen onClose={() => setPreview(null)}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img className="mx-auto max-h-[60dvh] object-contain" src={document.url} alt={preview.fileName}/>
      <a className="inline-flex min-h-11 items-center underline" href={document.download} download={preview.fileName}>Скачать</a>
    </AppDialog>}
  </section>;
}

function AttachmentRow({attachment,remove,setPreview}:{
  attachment:Attachment;remove:(file:Attachment)=>Promise<void>;setPreview:(file:Attachment)=>void;
}) {
  const disconnected=useOfflineState()?.disconnected;
  const {url,download,loading,pending,retry}=useOfflineAsset(`/api/couples/trips/attachments/${attachment.id}`);
  return (
  <li className="min-w-0 rounded-xl bg-[var(--ivory)] px-3 py-1 text-sm">
    <a href={attachment.contentType==="application/pdf"&&!disconnected&&!pending?`/api/couples/trips/attachments/${attachment.id}`:url} target="_blank" rel="noopener noreferrer"
      onClick={event => {
        if (url && attachment.contentType.startsWith("image/") && !event.ctrlKey && !event.metaKey) {
          event.preventDefault();
          setPreview(attachment);
        }
      }}
      className="flex min-h-11 scroll-mb-24 items-center gap-2 text-[var(--forest)] underline">
      <svg aria-hidden="true" className="shrink-0 text-[var(--gold)]" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
        {attachment.contentType === "application/pdf" ? <path d="M5 2h9l5 5v15H5z M14 2v6h5 M8 12h8 M8 16h6"/> :
          <><rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="9" r="2"/><path d="M4 18l5-5 3 3 4-5 5 6"/></>}
      </svg>
      <span className="min-w-0 break-all">{attachment.fileName}</span>
    </a>
    <div className="flex flex-wrap items-center gap-2">
      <span className="mr-auto text-xs text-[var(--muted)]">{formatBytes(attachment.byteSize)}{pending?" · Ожидает отправки":""}</span>
      {!download&&!loading&&retry?<button type="button" onClick={retry} className="min-h-11 text-[var(--forest)] underline">Повторить</button>:<a href={download} download={attachment.fileName}
        className="inline-flex min-h-11 scroll-mb-24 items-center text-[var(--forest)] underline">{download?"Скачать":loading?"Загрузка…":"Нет копии"}</a>}
      <button type="button" onClick={() => void remove(attachment)} aria-label={`Удалить ${attachment.fileName}`}
        className="size-11 scroll-mb-24 text-xl text-[var(--color-error)]">×</button>
    </div>
  </li>
  );
}
