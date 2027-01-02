"use client";
import {CircleButton} from "./circles";
import ReportButton from "./report-button";
import {useConfirmation} from "@/components/confirmation";
import {useOfflineClient,useOfflineFetch,useOfflineState} from "./offline-provider";
import {useOfflineAsset} from "./offline-asset";
import {calendarPath} from "@/lib/offline-contract";
import type {ComponentProps} from "react";
import {ShareButton} from "./smart-cards";

import g from "./gallery.module.css";
import CoupleEntries from "./couple-entries";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import Image from "next/image";
import Link from "next/link";
import RetryablePhotoImage from "@/components/retryable-photo-image";
import AppDialog from "@/components/app-dialog";
import { useUpdateBlocker } from "../pwa-activity";
import { imageContentType, photoBatches, PHOTO_BATCH_SIZE, uploadPresignedImage } from "@/lib/image-upload-client.mjs";
import { formatTripDate } from "@/lib/trip-date-core.mjs";

type Photo = { id: string; entryId: string | null; albumId: string | null; albumIds: string[]; tripIds: string[]; albumSortOrder?: number; calendarLinks: Array<{ eventId: string; occurrenceStart: string | null }>; sortOrder: number; calendarEventId: string | null; isFavorite: boolean; visibility: "shared" | "private"; isMine: boolean; contentType: string; caption: string; takenAt: string | null; createdAt: string; url: string; thumbnailUrl: string };
type Album = { id: string; title: string; description: string; startsOn: string | null; endsOn: string | null; coverPhotoId: string | null; coverUrl: string | null; photoCount: number; visibility: "shared" | "private"; isMine: boolean; tripId: string | null; tripTitle?: string | null };
type EventOption = { id: string; title: string; startsAt: string; seriesOccurrenceStart?: string; recurrence?: { frequency: string } };
type RecipeOption = { id: string; title: string; category: "recipe" | "place" };
const paths={
  back:"m15 5-7 7 7 7",close:"m5 5 14 14M19 5 5 19",plus:"M12 3v18M3 12h18",
  sort:"M3 5h11m4 0h3M3 12h3m4 0h11M3 19h9m4 0h5M14 5a2 2 0 1 0 4 0 2 2 0 1 0-4 0M6 12a2 2 0 1 0 4 0 2 2 0 1 0-4 0M12 19a2 2 0 1 0 4 0 2 2 0 1 0-4 0",
  heart:"M12 21C10 19 2 14 2 8a5.5 5.5 0 0 1 10-3 5.5 5.5 0 0 1 10 3c0 6-8 11-10 13Z",
  search:"M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6",
  album:"M21 15v4a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h5l2 3h2M2 9h11M19 3v8m-4-4h8",
  photo:"M7 3h10M5 6h14M4 9h16a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2Zm-1 9 5-4 4 3 4-5 6 6",
  lock:"M7 10V7a5 5 0 0 1 10 0v3M5 10h14v11H5Z",
  people:"M9 8a3 3 0 1 1-6 0 3 3 0 1 1 6 0Zm12 0a3 3 0 1 1-6 0 3 3 0 1 1 6 0ZM1 19a5 5 0 0 1 10 0Zm12 0a5 5 0 0 1 10 0Z",
  more:"M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM7 12h.1m4.9 0h.1m4.9 0h.1"
};
function Glyph({name,filled=false}:{name:keyof typeof paths;filled?:boolean}){
  return <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true" fill={filled?"currentColor":"none"} stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]}/></svg>;
}
const MAX_BYTES = 40 * 1024 * 1024;
type UploadProgress = {
  batchIndex: number; fileIndex: number; fileName: string; filePercent: number;
  completedCount: number; totalPercent: number;
  phase: "preparing" | "uploading" | "processing" | "saved";
};
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

function SavedImage(props:ComponentProps<typeof RetryablePhotoImage>) {
  const {url,loading,retry}=useOfflineAsset(props.src);
  if(!url) return <div className={props.containerClassName}>
    <div className="flex h-full items-center justify-center p-2 text-center text-xs text-[var(--muted)]">
      {loading?"Загрузка…":retry&&props.onOpen?
        <button type="button" className="min-h-11 underline" onClick={retry} aria-label={`Повторить загрузку: ${props.alt}`}>Повторить загрузку</button>:
        "Фото не сохранено на устройстве"}
    </div>
  </div>;
  return <RetryablePhotoImage key={url} {...props} src={url}/>;
}

function AlbumCarousel({albums, open, create, searching}:{
  albums: Album[]; open: (album: Album) => void; create: () => void; searching: boolean;
}) {
  const rail = useRef<HTMLDivElement>(null);
  const drag = useRef<{id: number; x: number; left: number} | null>(null);
  const moved = useRef(false);
  const [edges, setEdges] = useState({prev:false, next:false});
  const check = useCallback(() => {
    const el = rail.current;
    const prev = !!el && el.scrollLeft > 1;
    const next = !!el && el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    setEdges(old => old.prev === prev && old.next === next ? old : {prev, next});
  }, []);

  useEffect(() => {
    const el = rail.current;
    if (!el) return;
    const observer = new ResizeObserver(check);
    observer.observe(el);
    // Keep horizontal trackpad gestures native. Let the page scroll at either end.
    function wheel(event: WheelEvent) {
      if (!el || !event.cancelable || event.ctrlKey || event.metaKey || event.shiftKey || event.deltaX || !event.deltaY) return;
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? el.clientWidth : 1;
      const before = el.scrollLeft;
      el.scrollLeft += event.deltaY * unit;
      if (el.scrollLeft !== before) event.preventDefault();
    }
    el.addEventListener("wheel", wheel, {passive:false});
    return () => {
      observer.disconnect();
      el.removeEventListener("wheel", wheel);
    };
  }, [albums.length, check]);

  function shift(direction: number) {
    const el = rail.current;
    if (!el || el.children.length < 2) return;
    const step = el.children[1].getBoundingClientRect().left - el.children[0].getBoundingClientRect().left;
    el.scrollBy({left:direction * step, behavior:matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth"});
  }

  return <>
    <div className={g.row}>
      <h2>Альбомы</h2>
      {albums.length > 1 && (edges.prev || edges.next) && <>
        <button type="button" className={g.prev} aria-label="Предыдущие альбомы" disabled={!edges.prev} onClick={()=>shift(-1)}><Glyph name="back"/></button>
        <button type="button" className={g.next} aria-label="Следующие альбомы" disabled={!edges.next} onClick={()=>shift(1)}><Glyph name="back"/></button>
      </>}
      <button type="button" title="Создать альбом" aria-label="Новый альбом" onClick={create}><Glyph name="album"/></button>
    </div>
    {albums.length ? <div ref={rail} className={g.rail} role="group" aria-label="Альбомы" onScroll={check}
      onDragStart={event=>event.preventDefault()}
      onPointerDown={event=>{
        moved.current = false;
        const el = event.currentTarget;
        if (event.pointerType !== "mouse" || event.button !== 0 || el.scrollWidth <= el.clientWidth) return;
        const card = (event.target as Element).closest("button");
        if (!card) return;
        card.setPointerCapture(event.pointerId);
        drag.current = {id:event.pointerId, x:event.clientX, left:el.scrollLeft};
      }}
      onPointerMove={event=>{
        const start = drag.current;
        if (start?.id !== event.pointerId) return;
        const dx = event.clientX - start.x;
        if (!moved.current && Math.abs(dx) < 5) return;
        moved.current = true;
        event.currentTarget.scrollLeft = start.left - dx;
      }}
      onLostPointerCapture={()=>{drag.current = null}}
      onPointerCancel={()=>{drag.current = null; moved.current = false}}
      onClickCapture={event=>{
        if (moved.current && event.detail > 0) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}>
      {albums.map(album=><button type="button" key={album.id} className={g.album} onClick={()=>open(album)}>
        {album.coverUrl?<SavedImage src={album.coverUrl} alt="" width={440} height={300} containerClassName={g.cover} imageClassName={g.coverImage}/>:<span className={g.cover}><Glyph name="photo"/></span>}
        <strong><Glyph name={album.visibility==="shared"?"people":"lock"}/><span>{album.title}</span></strong>
        <small>Снимков · {album.photoCount??0}</small>
      </button>)}
    </div> : <p className="text-sm text-[var(--muted)]">{searching?"Альбомов по запросу нет":"Здесь появятся ваши альбомы."}</p>}
  </>;
}

export default function CouplePhotos({ focusPhotoId = null, canManageCoupleCover = false, initialAlbumId = null, tripScoped = false }: { focusPhotoId?: string | null; canManageCoupleCover?: boolean; initialAlbumId?: string | null; tripScoped?: boolean }) {
  const ask = useConfirmation();
  const client=useOfflineClient();
  const fetch=useOfflineFetch();
  const offline=useOfflineState();
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [albums, setAlbums] = useState<Album[]>([]);
  const [events, setEvents] = useState<EventOption[]>([]);
  const [recipes, setRecipes] = useState<RecipeOption[]>([]);
  const [files, setFiles] = useState<File[]>([]);
  const uploadIds = useRef(new WeakMap<File, string>());
  const activeXhr = useRef<XMLHttpRequest | null>(null);
  const uploadRun = useRef<AbortController | null>(null);
  const [uploadProgress, setUploadProgress] = useState<UploadProgress | null>(null);
  const [failedPreviews, setFailedPreviews] = useState<Set<File>>(() => new Set());
  const [retrying, setRetrying] = useState(false);
  const [skipped, setSkipped] = useState(0);
  const [failedUploads, setFailedUploads] = useState<Set<File>>(() => new Set());
  const batches = useMemo(() => photoBatches(files), [files]);
  const activeBatch = batches[uploadProgress?.batchIndex ?? 0];
  const previewUrls = useMemo(() => (activeBatch ?? []).map((file) => ({ file, url: URL.createObjectURL(file) })), [activeBatch]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [caption, setCaption] = useState("");
  const [takenAt, setTakenAt] = useState("");
  const [albumKey, setAlbumId] = useState(initialAlbumId ?? "");
  const albumId=client?.resolveId(albumKey)??albumKey;
  const [calendarEventId, setCalendarEventId] = useState("");
  const [occurrenceStart, setOccurrenceStart] = useState("");
  const [visibility, setVisibility] = useState<"private" | "shared">("shared");
  const [recipeEntryId, setRecipeEntryId] = useState("");
  const [sorting,setSorting]=useState(false);
  const [choosing,setChoosing]=useState(false);
  const [albumMenu,setAlbumMenu]=useState(false);
  const [order,setOrder]=useState("original");
  const [filter, setFilter] = useState<"all" | "favorites" | "chronology">("all");
  const [galleryTab, setGalleryTab] = useState<"all" | "shared" | "personal" | "albums" | "trips">("all");
  const [search, setSearch] = useState("");
  const [monthFilter, setMonthFilter] = useState("");
  const [albumVisibility, setAlbumVisibility] = useState<"shared" | "private">("shared");
  const [selectedAlbumKey, setSelectedAlbumId] = useState(initialAlbumId ?? "");
  const selectedAlbumId=client?.resolveId(selectedAlbumKey)??selectedAlbumKey;
  const [showAlbumForm, setShowAlbumForm] = useState(false);
  const [showUploader, setShowUploader] = useState(false);
  const [editingAlbum, setEditingAlbum] = useState<Album | null>(null);
  const [pendingDeleteAlbum, setPendingDeleteAlbum] = useState<Album | null>(null);
  const [albumTitle, setAlbumTitle] = useState("");
  const [albumDescription, setAlbumDescription] = useState("");
  const [albumStartsOn, setAlbumStartsOn] = useState("");
  const [albumEndsOn, setAlbumEndsOn] = useState("");
  const [selectedPhoto, setSelectedPhoto] = useState<Photo | null>(null);
  const original=useOfflineAsset(selectedPhoto?.url);
  const [zoomed, setZoomed] = useState(false);
  const [photoCaption, setPhotoCaption] = useState("");
  const [photoTakenAt, setPhotoTakenAt] = useState("");
  const [photoAlbumId, setPhotoAlbumId] = useState("");
  const [pendingDelete, setPendingDelete] = useState<Photo | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  useUpdateBlocker(busy || showUploader || files.length > 0);
  const touchStartX = useRef<number | null>(null);
  const pinchStartDistance = useRef<number | null>(null);
  const handledFocusPhotoId = useRef<string | null>(null);

  useEffect(() => () => { for (const preview of previewUrls) if (preview.url) URL.revokeObjectURL(preview.url); }, [previewUrls]);

  useEffect(() => {
    const syncAlbumRoute = () => {
      const params = new URLSearchParams(window.location.search);
      const requestedAlbum = params.get("album");
      const routeTab = params.get("albumTab");
      if (routeTab === "shared" || routeTab === "personal" || routeTab === "trips" || routeTab === "all") setGalleryTab(routeTab);
      setSelectedAlbumId(requestedAlbum && UUID_PATTERN.test(requestedAlbum) ? requestedAlbum : initialAlbumId ?? "");
    };
    syncAlbumRoute();
    window.addEventListener("popstate", syncAlbumRoute);
    return () => window.removeEventListener("popstate", syncAlbumRoute);
  }, [initialAlbumId]);

  function openAlbum(album: Album) {
    setChoosing(false);setAlbumMenu(false);setSearch("");
    setSelectedAlbumId(album.id);
    setAlbumId(album.id);
    setVisibility(album.visibility);
    const params = new URLSearchParams(window.location.search);
    params.set("tab", "memories");
    params.set("album", album.id);
    params.set("albumTab", galleryTab);
    window.history.pushState({ ...(window.history.state ?? {}), twoTab: "memories", twoPhotoAlbumId: album.id }, "", `/space?${params.toString()}`);
  }

  function returnToAlbums() {
    setChoosing(false);setAlbumMenu(false);
    const state = window.history.state;
    if (!tripScoped && state && typeof state === "object" && (state as Record<string, unknown>).twoPhotoAlbumId === selectedAlbumId) {
      window.history.back();
      return;
    }
    setSelectedAlbumId(tripScoped ? initialAlbumId ?? "" : "");
    setAlbumId(tripScoped ? initialAlbumId ?? "" : "");
    const params = new URLSearchParams(window.location.search);
    params.delete("album");
    params.delete("albumTab");
    window.history.replaceState({ ...(state ?? {}), twoPhotoAlbumId: null }, "", `/space?${params.toString()}`);
  }

  const load = useCallback(async (cursor?: string, append = false) => {
    const params = new URLSearchParams();
    if (cursor) params.set("cursor", cursor);
    if (selectedAlbumId) params.set("albumId", selectedAlbumId);
    if (!selectedAlbumId&&galleryTab === "shared") params.set("scope", "shared");
    if (!selectedAlbumId&&galleryTab === "personal") params.set("scope", "private");
    if (!selectedAlbumId&&galleryTab === "trips") params.set("tripOnly", "1");
    if (monthFilter) params.set("month", monthFilter);
    if (search.trim()) params.set("q", search.trim());
    if (filter === "favorites") params.set("favorite", "1");
    const [photoResponse, albumResponse, recipeResponse, placeResponse] = await Promise.all([
      fetch(`/api/couples/photos${params.size ? `?${params}` : ""}`, { cache: "no-store" }),
      fetch("/api/couples/albums", { cache: "no-store" }),
      fetch("/api/couples/entries?kind=collection&category=recipe", { cache: "no-store" }),
      fetch("/api/couples/entries?kind=collection&category=place", { cache: "no-store" }),
    ]);
    const [photoBody, albumBody, recipeBody, placeBody] = await Promise.all([photoResponse.json(), albumResponse.json(), recipeResponse.json(), placeResponse.json()]);
    if (!photoResponse.ok) throw new Error(photoBody.error || "Не удалось загрузить фотографии.");
    if (!albumResponse.ok) throw new Error(albumBody.error || "Не удалось загрузить альбомы.");
    if (!recipeResponse.ok) throw new Error(recipeBody.error || "Не удалось загрузить рецепты.");
    if (!placeResponse.ok) throw new Error(placeBody.error || "Не удалось загрузить места.");
    if(!append && focusPhotoId && !handledFocusPhotoId.current && !tripScoped &&
       !photoBody.photos.some((photo:Photo)=>photo.id===focusPhotoId)){
      const response=await fetch("/api/couples/photos?photoId="+encodeURIComponent(focusPhotoId),{cache:"no-store"});
      if(!response.ok)throw new Error("Не удалось открыть фотографию.");
      const focused=(await response.json()).photos.find((photo:Photo)=>photo.id===focusPhotoId);
      if(focused)photoBody.photos.unshift(focused);
      else setMessage("Объект больше недоступен");
    }
    setPhotos((current) => append ? [...current, ...photoBody.photos.filter((p:Photo)=>!current.some(c=>c.id===p.id))] : photoBody.photos);
    setNextCursor(typeof photoBody.nextCursor === "string" ? photoBody.nextCursor : null);
    setAlbums(albumBody.albums);
    setRecipes([
      ...(Array.isArray(recipeBody.entries) ? recipeBody.entries.map((entry: { id: string; title: string }) => ({ id: entry.id, title: entry.title, category: "recipe" as const })) : []),
      ...(Array.isArray(placeBody.entries) ? placeBody.entries.map((entry: { id: string; title: string }) => ({ id: entry.id, title: entry.title, category: "place" as const })) : []),
    ]);
  }, [fetch, filter, galleryTab, monthFilter, search, selectedAlbumId,focusPhotoId,tripScoped]);

  useEffect(() => {
    let active = true;
    void fetch(calendarPath(), { cache: "no-store" }).then((response) => response.json()).then((body) => {
      if (active && Array.isArray(body.events)) setEvents(body.events);
    }).catch(() => undefined);
    return () => { active = false; };
  }, [fetch]);

  useEffect(() => {
    if (!initialAlbumId || !albums.length) return;
    const initialAlbum = albums.find((album) => album.id === initialAlbumId);
    if (initialAlbum) {
      // The initial album arrives asynchronously; align the locked access selector with its scope.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setAlbumId(initialAlbum.id);
      setVisibility(initialAlbum.visibility);
    }
  }, [albums, initialAlbumId]);

  function resetUploaderDefaults() {
    const initialAlbum = initialAlbumId ? albums.find((album) => album.id === initialAlbumId) : null;
    setAlbumId(initialAlbum?.id ?? "");
    setVisibility(initialAlbum?.visibility ?? "shared");
  }

  function openUploader() {
    // Keep an explicitly opened personal-album context private; otherwise every new
    // upload form starts with shared access, regardless of the previous form choice.
    const contextAlbum = initialAlbumId
      ? albums.find((album) => album.id === initialAlbumId)
      : selectedAlbumId ? albums.find((album) => album.id === selectedAlbumId) : null;
    setAlbumId(contextAlbum?.id ?? "");
    setVisibility(contextAlbum?.visibility ?? "shared");
    setShowUploader(true);
  }

  const uploadForm = useRef<HTMLFormElement>(null);
  function startUpload(){
    openUploader();
    if(!selectedAlbumId&&galleryTab==="personal")setVisibility("private");
    requestAnimationFrame(()=>{
      uploadForm.current?.scrollIntoView({block:"start"});
      uploadForm.current?.focus({preventScroll:true});
    });
  }


  function closeUploader() {
    if (busy) return;
    resetUploaderDefaults();
    setShowUploader(false);
  }

  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => load()).catch((error: unknown) => { if (active) setMessage(error instanceof Error ? error.message : "Не удалось загрузить фотографии."); });
    return () => { active = false; };
  }, [load]);

  function previewStatus(file: File, index: number) {
    if (failedUploads.has(file)) return "Нужно повторить";
    if (!uploadProgress || index > uploadProgress.fileIndex) return "В очереди";
    if (index < uploadProgress.fileIndex || uploadProgress.phase === "saved") return "Готово";
    if (uploadProgress.phase === "preparing") return "Подготовка…";
    if (uploadProgress.phase === "processing") return "Обрабатывается…";
    return uploadProgress.filePercent + "% · загружается";
  }

  function cancelUpload() {
    uploadRun.current?.abort();
    activeXhr.current?.abort();
  }

  useEffect(() => cancelUpload, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || uploadRun.current || !files.length) return;
    const targetAlbum = albums.find((album) => album.id === albumId);
    const photoVisibility = targetAlbum?.visibility ?? visibility;
    if (photoVisibility === "shared" && !await ask("Загрузить фото", "Все выбранные фотографии будут видны вашему партнёру. Продолжить?")) return;
    if (uploadRun.current) return;
    const run = new AbortController();
    uploadRun.current = run;
    setBusy(true);
    setMessage("");
    setFailedUploads(new Set());
    const saved = new Set<File>();
    const failed = new Set<File>();
    let queued=false;
    const totalBytes = files.reduce((total, file) => total + file.size, 0);
    let completedBytes = 0;
    let stopReason = "";
    let firstFailure = "";

    async function post(data: Record<string, unknown>, signal?: AbortSignal) {
      return fetch("/api/couples/photos", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data), signal,
      });
    }

    try {
      for (const [batchIndex, batch] of batches.entries()) {
        for (const [fileIndex, currentFile] of batch.entries()) {
          run.signal.throwIfAborted();
          const uploadId = uploadIds.current.get(currentFile) ?? crypto.randomUUID();
          uploadIds.current.set(currentFile, uploadId);
          const progress = (phase: UploadProgress["phase"], filePercent: number) => {
            const bytes = completedBytes + (phase === "saved" ? 0 : currentFile.size * filePercent / 100);
            const totalPercent = saved.size === files.length ? 100 : Math.min(99, Math.floor(bytes / totalBytes * 100));
            setUploadProgress({ batchIndex, fileIndex, fileName: currentFile.name, filePercent, phase,
              completedCount: saved.size, totalPercent });
          };
          progress("preparing", 0);
          if(await client?.enqueueFile("/api/couples/photos",currentFile,{
            visibility:photoVisibility,albumId:albumId||null,calendarEventId:calendarEventId||null,
            occurrenceStart:occurrenceStart||null,entryId:recipeEntryId||null,confirmShare:photoVisibility==="shared",
            caption,takenAt:takenAt?new Date(takenAt+"T12:00:00").toISOString():null
          },uploadId)) {
            queued=true;
            saved.add(currentFile);
            completedBytes+=currentFile.size;
            progress("saved",100);
            continue;
          }
          const start = await post({
            action: "upload", id: uploadId, contentType: imageContentType(currentFile), visibility: photoVisibility,
            albumId: albumId || null, calendarEventId: calendarEventId || null, occurrenceStart: occurrenceStart || null,
            entryId: recipeEntryId || null, confirmShare: photoVisibility === "shared",
          }, run.signal);
          if (start.status === 429) throw new Error("Достигнут часовой лимит. Продолжите позже.");
          const upload = await start.json();
          if (!start.ok) throw new Error(upload.error || "Не удалось начать загрузку.");
          if (!upload.alreadyCompleted) {
            try {
              run.signal.throwIfAborted();
              await uploadPresignedImage(upload.url, upload.fields, currentFile, {
                onXhr: (xhr: XMLHttpRequest) => { activeXhr.current = xhr; },
                onProgress: (percent: number) => progress("uploading", percent),
              });
              run.signal.throwIfAborted();
            } catch (error) {
              await post({ action: "cancel", id: uploadId }).catch(() => undefined);
              throw error;
            } finally { activeXhr.current = null; }
            // Once completion starts the server may have committed the file.
            // Never cancel that ticket. A retry reuses this file's ID.
            progress("processing", 100);
            const completed = await post({ action: "complete", id: uploadId, caption,
              takenAt: takenAt ? new Date(takenAt + "T12:00:00").toISOString() : null }, run.signal);
            if (completed.status === 429) throw new Error("Достигнут часовой лимит. Продолжите позже.");
            const result = await completed.json();
            if (!completed.ok) {
              if (![400, 413, 415, 422].includes(completed.status)) {
                throw new Error(result.error || "Не удалось сохранить фотографию.");
              }
              failed.add(currentFile);
              setFailedUploads(new Set(failed));
              firstFailure ||= currentFile.name + " · " + (result.error || "Не удалось обработать файл.");
              continue;
            }
          }
          saved.add(currentFile);
          completedBytes += currentFile.size;
          progress("saved", 100);
        }
      }
    } catch (error) {
      stopReason = run.signal.aborted ? "Загрузка остановлена." : error instanceof Error ? error.message : "Не удалось загрузить фотографии.";
    } finally {
      uploadRun.current = null;
      setUploadProgress(null);
      setBusy(false);
    }

    const remaining = files.filter((file) => !saved.has(file));
    setFiles(remaining);
    setRetrying(remaining.length > 0);
    setFailedUploads(new Set());
    let summary: string;
    if (remaining.length) {
      summary = ["Сохранено " + saved.size + " из " + files.length + ". Осталось " + remaining.length + ".", stopReason, firstFailure].filter(Boolean).join(" ");
    } else {
      setCaption(""); setTakenAt(""); resetUploaderDefaults(); setCalendarEventId(""); setOccurrenceStart(""); setRecipeEntryId("");
      setShowUploader(false);
      summary = queued ? "Сохранено на устройстве." : saved.size === 1 ? "Воспоминание сохранено." : "Сохранено фотографий: " + saved.size + ".";
      if (skipped) summary += " Пропущено при выборе: " + skipped + ".";
      setSkipped(0);
    }
    const input = uploadForm.current?.querySelector<HTMLInputElement>("#couple-photo-file");
    if (input) input.value = "";
    setMessage(summary);
    if (saved.size) {
      try { await load(); }
      catch { setMessage(summary + " Не удалось обновить галерею."); }
    }
  }

  function chooseFiles(fileList: FileList | null) {
    if (busy) return;
    const selected = Array.from(fileList ?? []);
    const valid = selected.filter((file) => imageContentType(file) && file.size > 0 && file.size <= MAX_BYTES);
    setSkipped(selected.length - valid.length);
    setFiles(valid);
    setRetrying(false);
    setFailedPreviews(new Set());
    setMessage("");
  }

  async function remove() {
    if (!pendingDelete) return;
    setBusy(true);
    try {
      const response = await fetch(`/api/couples/photos?id=${encodeURIComponent(pendingDelete.id)}`, { method: "DELETE" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Не удалось удалить фотографию.");
      setPendingDelete(null);
      if (selectedPhoto?.id === pendingDelete.id) setSelectedPhoto(null);
      await load();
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
    setAlbumVisibility(album?.visibility ?? "shared");
    setAlbumTitle(album?.title ?? "");
    setAlbumDescription(album?.description ?? "");
    setAlbumStartsOn(album?.startsOn?.slice(0, 10) ?? "");
    setAlbumEndsOn(album?.endsOn?.slice(0, 10) ?? "");
    setShowAlbumForm(true);
  }

  async function saveAlbum(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editingAlbum && albumVisibility === "shared" && !await ask("Создать альбом", "Общий альбом и его фотографии будут видны обоим участникам. Создать его?")) return;
    setBusy(true); setMessage("");
    try {
      const response = await fetch("/api/couples/albums", {
        method: editingAlbum ? "PATCH" : "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...(editingAlbum ? { id: editingAlbum.id } : {}), title: albumTitle, description: albumDescription, startsOn: albumStartsOn || null, endsOn: albumEndsOn || null, ...(!editingAlbum ? { visibility: albumVisibility } : {}) }),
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
        id: selectedPhoto.id, caption: photoCaption, takenAt: photoTakenAt ? new Date(`${photoTakenAt}T12:00:00`).toISOString() : null,
      }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Не удалось изменить фотографию.");
      setSelectedPhoto((current) => current ? { ...current, ...result.photo } : current);
      await load(); setMessage("Изменения фотографии сохранены.");
    } catch (error) { setMessage(error instanceof Error ? error.message : "Не удалось изменить фотографию."); }
    finally { setBusy(false); }
  }

  async function setAlbumCover(photo: Photo|null,albumKey?:string) {
    const targetAlbumId = albumKey || photoAlbumId || photo?.albumId;
    const album = albums.find((item) => item.id === targetAlbumId);
    if (!album) return;
    setBusy(true);
    try {
      const response = await fetch("/api/couples/albums", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: album.id, coverPhotoId: photo?.id??null }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Не удалось установить обложку альбома.");
      await load();
      setChoosing(false);setAlbumMenu(false);
      if(photo)setSelectedPhoto((current) => current?.id === photo.id ? { ...current, albumId: album.id } : current);
    } catch (error) { setMessage(error instanceof Error ? error.message : "Не удалось установить обложку."); }
    finally { setBusy(false); }
  }

  async function updatePhotoAlbum(photo: Photo, album: Album | null, operation: "add" | "remove") {
    if (!album) return;
    setBusy(true);
    try {
      const response = await fetch("/api/couples/photos", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "album-link", id: photo.id, albumId: album.id, operation }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Не удалось изменить альбом фотографии.");
      await load();
      setSelectedPhoto((current) => current?.id === photo.id ? { ...current, albumIds: operation === "add" ? [...new Set([...current.albumIds, album.id])] : current.albumIds.filter((id) => id !== album.id) } : current);
      setMessage(operation === "add" ? "Фотография добавлена в альбом. Оригинал сохранён отдельно." : "Фотография убрана из альбома. Оригинал сохранён.");
    } catch (error) { setMessage(error instanceof Error ? error.message : "Не удалось изменить альбом фотографии."); }
    finally { setBusy(false); }
  }

  async function changePhotoVisibility(photo: Photo, next: "shared" | "private") {
    const confirmed = await ask(next === "shared" ? "Открыть доступ" : "Сделать личным", next === "shared"
      ? "Партнёр получит доступ к этому воспоминанию. Личные альбомы и обложки будут отсоединены. Продолжить?"
      : "Воспоминание станет личным и исчезнет из общих альбомов, календаря, путешествий и главной партнёра. Продолжить?");
    if (!confirmed) return;
    setBusy(true);
    try {
      const response = await fetch("/api/couples/photos", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
        action: "visibility", id: photo.id, visibility: next, confirmShare: next === "shared", confirmPrivate: next === "private",
      }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Не удалось изменить доступ к фотографии.");
      setSelectedPhoto(null);
      await load();
      setMessage(offline?.disconnected ? "Доступ изменится после синхронизации." : next === "shared" ? "Воспоминание теперь общее." : "Воспоминание теперь личное.");
    } catch (error) { setMessage(error instanceof Error ? error.message : "Не удалось изменить доступ к фотографии."); }
    finally { setBusy(false); }
  }

  const openPhoto = useCallback((photo: Photo) => {
    setZoomed(false);
    setSelectedPhoto(photo); setPhotoCaption(photo.caption);
    setPhotoTakenAt(photo.takenAt ? new Date(photo.takenAt).toISOString().slice(0, 10) : "");
    setPhotoAlbumId(selectedAlbumId || photo.albumIds[0] || photo.albumId || "");
  }, [selectedAlbumId]);

  async function setCoupleCover(photo: Photo) {
    setBusy(true);
    try {
      const response = await fetch("/api/couples/mine", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "set_cover", photoId: photo.id }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Не удалось изменить общую фотографию.");
      window.dispatchEvent(new CustomEvent("two:couple-cover-updated", { detail: { photoId: photo.id } }));
      setMessage("Общая фотография пары обновлена.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Не удалось изменить общую фотографию.");
    } finally { setBusy(false); }
  }

  useEffect(() => {
    if (!focusPhotoId) {
      handledFocusPhotoId.current = null;
      return;
    }
    if (handledFocusPhotoId.current === focusPhotoId) return;
    const photo = photos.find((item) => item.id === focusPhotoId);
    if (!photo) return;
    let cancelled = false;
    const frame = window.requestAnimationFrame(() => {
      if (cancelled) return;
      handledFocusPhotoId.current = focusPhotoId;
      openPhoto(photo);
    });
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(frame);
    };
  }, [focusPhotoId, openPhoto, photos]);

  async function movePhoto(photo: Photo, direction: "up" | "down") {
    setBusy(true);
    try {
      const response = await fetch("/api/couples/photos", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "move", id: photo.id, albumId: selectedAlbumId || photoAlbumId || photo.albumId, direction }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Не удалось изменить порядок.");
      await load();
    } catch (error) { setMessage(error instanceof Error ? error.message : "Не удалось изменить порядок."); }
    finally { setBusy(false); }
  }

  const visiblePhotos = useMemo(() => photos.filter((photo) => {
    const searchable = `${photo.caption} ${photo.albumIds.map((id) => { const album = albums.find((item) => item.id === id); return `${album?.title ?? ""} ${album?.description ?? ""}`; }).join(" ")}`.toLocaleLowerCase("ru-RU");
    const dated = new Date(photo.takenAt || photo.createdAt);
    const inMonth = !monthFilter || `${dated.getFullYear()}-${String(dated.getMonth() + 1).padStart(2, "0")}` === monthFilter;
    const belongsToTrip = photo.tripIds.length > 0;
    return (!selectedAlbumId || photo.albumIds.includes(selectedAlbumId) || photo.albumId === selectedAlbumId)
      && (selectedAlbumId || galleryTab !== "shared" || photo.visibility === "shared")
      && (selectedAlbumId || galleryTab !== "personal" || (photo.visibility === "private" && photo.isMine))
      && (selectedAlbumId || galleryTab !== "trips" || belongsToTrip)
      && (filter !== "favorites" || photo.isFavorite)
      && (!search.trim() || searchable.includes(search.trim().toLocaleLowerCase("ru-RU")))
      && inMonth;
  }).slice().sort((left, right) => selectedAlbumId&&order==="original"
    ? (left.albumSortOrder ?? left.sortOrder) - (right.albumSortOrder ?? right.sortOrder) || new Date(right.takenAt || right.createdAt).getTime() - new Date(left.takenAt || left.createdAt).getTime()
    : (order==="old"?-1:1)*(new Date(right.takenAt || right.createdAt).getTime() - new Date(left.takenAt || left.createdAt).getTime())), [order,photos, selectedAlbumId, filter, galleryTab, albums, search, monthFilter]);

  const visibleAlbums = useMemo(() => albums.filter((album) => {
    const needle = search.trim().toLocaleLowerCase("ru-RU");
    return !needle || `${album.title} ${album.description} ${album.tripTitle ?? ""}`.toLocaleLowerCase("ru-RU").includes(needle);
  }), [albums, search]);

  const selectedAlbum = albums.find((album) => album.id === selectedAlbumId) ?? null;
  const editablePhotoAlbums = selectedPhoto ? albums.filter((album) => album.visibility === selectedPhoto.visibility && (selectedPhoto.visibility === "shared" || album.isMine)) : [];

  async function sharePhoto(photo: Photo) {
    const url = new URL(photo.url, window.location.origin).toString();
    try {
      if (navigator.share) await navigator.share({ title: photo.caption || "Воспоминание TWO", url });
      else if (navigator.clipboard) { await navigator.clipboard.writeText(url); setMessage("Ссылка скопирована. Для просмотра потребуется доступ к аккаунту TWO."); }
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") return;
      setMessage("Не удалось открыть меню отправки.");
    }
  }

  function switchGalleryTab(tab: typeof galleryTab) {
    setGalleryTab(tab);
    setSelectedAlbumId("");
    setAlbumId("");
    setMonthFilter("");
  }

  function chooseCalendarEvent(value: string) {
    const separator = value.indexOf("|");
    const id = separator >= 0 ? value.slice(0, separator) : value;
    const occurrence = separator >= 0 ? value.slice(separator + 1) : "";
    const event = events.find((item) => item.id === id && (item.seriesOccurrenceStart ?? "") === occurrence);
    setCalendarEventId(event?.id ?? "");
    setOccurrenceStart(event?.seriesOccurrenceStart ?? "");
  }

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

  const tabOptions: Array<{ id: typeof galleryTab; label: string }> = [
    { id: "all", label: "Все фотографии" }, { id: "personal", label: "Личные альбомы" },
    { id: "shared", label: "Общие альбомы" }, { id: "trips", label: "Путешествия" },
  ];
  const selectedPhotoIndex = selectedPhoto ? visiblePhotos.findIndex((photo) => photo.id === selectedPhoto.id) : -1;
  const eventOptions = events.map((event) => ({ ...event, value: event.id + "|" + (event.seriesOccurrenceStart ?? "") }));
  const activeUploadAlbum = albums.find((album) => album.id === albumId);
  const activeVisibility = activeUploadAlbum?.visibility ?? visibility;
  const uploadAlbums = albums.filter((album) => album.visibility === activeVisibility && (activeVisibility === "shared" || album.isMine));

  return <section className="memories-workspace mt-8 overflow-hidden rounded-[1.75rem] border border-[#e4dfd4] bg-white/75 shadow-[0_24px_70px_-52px_rgba(27,52,40,.35)]">
    {tripScoped ? <div className="flex flex-wrap items-end justify-between gap-3 border-b border-[var(--line)] px-4 py-4 sm:px-6"><div><p className="eyebrow">ВОСПОМИНАНИЯ ПОЕЗДКИ</p><h3 className="mt-1 font-serif text-xl text-[var(--ink)]">{selectedAlbum?.title ?? "Фото путешествия"}</h3><p className="mt-1 text-sm text-[var(--muted)]">Снимки сохраняются в общем приватном альбоме этой поездки.</p></div><div className="flex flex-wrap items-center gap-2"><button type="button" data-button-variant="primary" onClick={() => showUploader ? closeUploader() : openUploader()} className="min-h-10 rounded-xl bg-[var(--forest)] px-3 py-2 text-sm font-medium text-white">{showUploader ? "Скрыть загрузку" : "Добавить фото"}</button><Link href="/space?tab=memories" className="min-h-10 rounded-xl border border-[var(--line)] px-3 py-2 text-sm text-[var(--forest)]">Все воспоминания</Link></div></div> : <header className={g.header}>
      <div className={g.row}>
        {selectedAlbumId?<button type="button" onClick={returnToAlbums} aria-label="← Назад к альбомам" className={g.back}><Glyph name="back"/>Альбомы</button>:<h1>Истории</h1>}
        <div className={g.tools}>
          <button type="button" aria-label="Сортировка и месяц" aria-expanded={sorting} aria-pressed={!!monthFilter||order!=="original"} onClick={()=>setSorting(!sorting)}><Glyph name="sort"/></button>
          <button type="button" aria-label={filter==="favorites"?"Все снимки":"Избранное"} aria-pressed={filter==="favorites"} onClick={()=>setFilter(filter==="favorites"?"all":"favorites")}><Glyph name="heart" filled={filter==="favorites"}/></button>
          <button type="button" aria-label={showUploader?"Скрыть загрузку":"Добавить фото"} disabled={busy} onClick={()=>showUploader?closeUploader():startUpload()}><Glyph name={showUploader?"close":"plus"}/></button>
        </div>
      </div>
      {sorting&&<div className={g.options}>
        <label>Порядок загруженных фото<select value={order} onChange={e=>setOrder(e.target.value)}>
          <option value="original">Как в альбоме</option><option value="new">Сначала новые</option><option value="old">Сначала ранние</option>
        </select></label>
        <label>Месяц снимков<input type="month" id="memories-month" value={monthFilter} onChange={e=>setMonthFilter(e.target.value)}/></label>
        <button type="button" onClick={()=>{setOrder("original");setMonthFilter("");setSorting(false)}}>Сбросить</button>
      </div>}
      <label className={g.search}><Glyph name="search"/><input id="memories-search" type="search" aria-label="Поиск по фотографиям и альбомам" value={search} onChange={e=>setSearch(e.target.value)} placeholder="Подписи и альбомы"/></label>
      {!selectedAlbumId&&<>
        <AlbumCarousel albums={visibleAlbums} open={openAlbum} create={()=>beginAlbumEdit()} searching={!!search}/>
        <div className={g.row}><h2>Фотолента</h2><CoupleEntries kind="memory" title="Истории" shortcuts/></div>
        <div role="tablist" aria-label="Разделы воспоминаний" className={g.segment}>
          {tabOptions.map(tab=><button key={tab.id} type="button" role="tab" aria-label={tab.label} aria-selected={galleryTab===tab.id} onClick={()=>switchGalleryTab(tab.id)}>
            {tab.id==="all"?"Все":tab.id==="shared"?"Общие":tab.id==="personal"?"Личные":"Поездки"}
          </button>)}
        </div>
      </>}
    </header>}
    <div className={tripScoped?"p-4 sm:p-7":g.content}>
      {selectedAlbum&&!tripScoped&&<div className={g.selected}>
        <div className={g.row}><h2>{selectedAlbum.title}</h2>
          <button type="button" aria-label="Действия с альбомом" aria-expanded={albumMenu} onClick={()=>setAlbumMenu(!albumMenu)}><Glyph name="more"/></button>
        </div>
        <small>{selectedAlbum.visibility==="shared"?"Общий альбом":"Личный альбом"} · Снимков · {selectedAlbum.photoCount??0}</small>
        {selectedAlbum.description&&<p>{selectedAlbum.description}</p>}
        {selectedAlbum.tripTitle&&<p>{selectedAlbum.tripTitle}</p>}
        {(selectedAlbum.startsOn||selectedAlbum.endsOn)&&<p>{[selectedAlbum.startsOn,selectedAlbum.endsOn].filter(Boolean).map(v=>formatTripDate(v!)).join(" — ")}</p>}
        {albumMenu&&<div className={g.actions}>
          <CircleButton start={{kind:"album",title:selectedAlbum.title,album:selectedAlbum.id}}>Поделиться с друзьями</CircleButton>
          {selectedAlbum.visibility==="shared"&&<ShareButton id={selectedAlbum.id} type="album"/>}
          {(selectedAlbum.visibility==="shared"||selectedAlbum.isMine)&&<>
            <button onClick={()=>beginAlbumEdit(selectedAlbum)}>Изменить альбом</button>
            <button disabled={!visiblePhotos.length} onClick={()=>{setChoosing(true);setAlbumMenu(false)}}>Выбрать обложку</button>
            <button disabled={busy} onClick={()=>void setAlbumCover(null,selectedAlbum.id)}>Случайная обложка</button>
            <button className="text-[var(--color-error)]" onClick={()=>setPendingDeleteAlbum(selectedAlbum)}>Удалить альбом</button>
          </>}
        </div>}
        {choosing&&<div className={g.row}><b>Выберите снимок для обложки</b><button onClick={()=>setChoosing(false)}>Отмена</button></div>}
      </div>}

      {showUploader && <form ref={uploadForm} tabIndex={-1} aria-label="Новая загрузка" onSubmit={submit} className="scroll-mt-20 mb-6 rounded-2xl border border-[var(--line)] bg-[var(--paper)] p-4 sm:p-5">
        <div className="flex items-start justify-between gap-3"><div><p className="eyebrow">ДОБАВИТЬ В ИСТОРИЮ</p><h3 className="mt-1 font-serif text-xl">Новая загрузка</h3></div><button type="button" disabled={busy} onClick={closeUploader} aria-label="Закрыть форму загрузки" className="min-h-10 rounded-full px-3 text-[var(--muted)]">Закрыть</button></div>
        <fieldset disabled={busy} className="mt-4 grid min-w-0 gap-3 sm:grid-cols-2">
          <label className="grid gap-1 text-sm sm:col-span-2">Фотографии · JPEG, PNG, WebP, HEIC или HEIF · до 40 МБ каждый<input id="couple-photo-file" type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif" multiple onChange={(event) => chooseFiles(event.target.files)} className="min-h-12 rounded-xl border border-[var(--line)] bg-white px-3 py-3 file:mr-3 file:cursor-pointer file:rounded-full file:border-0 file:bg-[var(--forest)] file:px-4 file:py-2 file:text-sm file:font-medium file:text-white" /></label>
          {files.length > 0 && <div className="grid grid-cols-2 gap-2 sm:col-span-2 sm:grid-cols-5">{previewUrls.map(({ file, url }, index) => <div key={file.name + file.lastModified + file.size + index} className="overflow-hidden rounded-xl border border-[var(--line)] bg-white"><div className="relative aspect-square bg-[#e9e6dc]">{url && !failedPreviews.has(file) ? <Image src={url} alt={"Предпросмотр: " + file.name} width={320} height={320} unoptimized onError={() => setFailedPreviews((current) => new Set(current).add(file))} className="h-full w-full object-cover" /> : <div className="flex h-full items-center justify-center px-2 text-center text-xs text-[var(--muted)]">{imageContentType(file)?.startsWith("image/he") ? "Предпросмотр будет доступен после обработки" : "Предпросмотр недоступен"}</div>}</div><p className="truncate px-2 pt-2 text-[10px]">{file.name}</p><p className="px-2 pb-2 text-[10px] text-[var(--muted)]">{previewStatus(file, index)}</p></div>)}</div>}
          {skipped > 0 && <p role="status" className="text-sm text-[var(--color-error)] sm:col-span-2">Пропущено при выборе · {skipped}. Проверьте формат и размер файлов.</p>}
          {files.length > 0 && <p className="text-xs text-[var(--muted)] sm:col-span-2">
            {retrying ? "Осталось" : "Выбрано"} · {files.length}. {batches.length > 1 && <>Снимки отправятся автоматически партиями до {PHOTO_BATCH_SIZE} файлов. Показана партия {(uploadProgress?.batchIndex ?? 0) + 1} из {batches.length}. </>}
            Оставьте страницу открытой до завершения.
          </p>}
          <label className="grid gap-1 text-sm">Доступ<select disabled={Boolean(albumId)} value={activeVisibility} onChange={(event) => { const next = event.target.value as "private" | "shared"; setVisibility(next); if (albumId && activeUploadAlbum?.visibility !== next) setAlbumId(""); }} className="min-h-11 rounded-xl border border-[var(--line)] bg-white px-3"><option value="private">Личное · только для меня</option><option value="shared">Общее · видно партнёру</option></select></label>
          <label className="grid gap-1 text-sm">Альбом<select value={albumId} onChange={(event) => { const id = event.target.value; setAlbumId(id); const album = albums.find((item) => item.id === id); if (album) setVisibility(album.visibility); }} className="min-h-11 rounded-xl border border-[var(--line)] bg-white px-3"><option value="">Без альбома</option>{uploadAlbums.map((album) => <option key={album.id} value={album.id}>{album.title}</option>)}</select></label>
          <label className="grid gap-1 text-sm">Подпись<input maxLength={500} value={caption} onChange={(event) => setCaption(event.target.value)} className="min-h-11 rounded-xl border border-[var(--line)] bg-white px-3" /></label>
          <label className="grid gap-1 text-sm">Дата съёмки<input type="date" value={takenAt} onChange={(event) => setTakenAt(event.target.value)} className="min-h-11 rounded-xl border border-[var(--line)] bg-white px-3" /><span className="text-[11px] text-[var(--muted)]">Если оставить пустой, дата возьмётся из EXIF, когда она есть.</span></label>
          <label className="grid gap-1 text-sm sm:col-span-2">Связать с местом или рецептом<select value={recipeEntryId} onChange={(event) => setRecipeEntryId(event.target.value)} className="min-h-11 rounded-xl border border-[var(--line)] bg-white px-3"><option value="">Не связывать</option>{recipes.map((recipe) => <option key={recipe.id} value={recipe.id}>{recipe.category === "place" ? "Место" : "Рецепт"}: {recipe.title}</option>)}</select></label>
          <label className="grid gap-1 text-sm sm:col-span-2">Событие календаря<select value={calendarEventId ? calendarEventId + "|" + occurrenceStart : ""} onChange={(event) => chooseCalendarEvent(event.target.value)} className="min-h-11 rounded-xl border border-[var(--line)] bg-white px-3"><option value="">Не связывать</option>{eventOptions.map((event) => <option key={event.value} value={event.value}>{event.title} · {new Date(event.startsAt).toLocaleDateString("ru-RU")}{event.seriesOccurrenceStart ? " · повторение" : ""}</option>)}</select></label>
        </fieldset>
        {uploadProgress && <div className="mt-4 rounded-xl bg-white p-3">
          <div className="flex justify-between gap-3 text-xs">
            <span role="status">Сохранено {uploadProgress.completedCount} из {files.length}</span>
            <span>{uploadProgress.totalPercent}% всего</span>
          </div>
          <progress aria-label="Общий прогресс загрузки" max={100} value={uploadProgress.totalPercent} className="mt-2 h-2 w-full accent-[var(--forest)]" />
          <p className="truncate text-xs text-[var(--muted)]">{uploadProgress.fileName}</p>
        </div>}
        <div className="mt-4 flex flex-wrap gap-2">
          <button data-button-variant="primary" disabled={busy || !files.length} className="min-h-11 flex-1 rounded-xl bg-[var(--forest)] px-4 py-3 text-sm font-medium text-white disabled:opacity-60">
            {busy ? "Загружаем…" : retrying ? "Повторить загрузку оставшихся" : files.length > 1 ? "Загрузить фотографии" : "Загрузить фотографию"}
          </button>
          {uploadProgress && <button type="button" onClick={cancelUpload} className="min-h-11 rounded-xl border border-[var(--color-error)]/40 px-4 text-sm text-[var(--color-error)]">Отменить текущую загрузку</button>}
        </div>
      </form>}

      {message && <p role="status" className="mb-4 rounded-xl bg-[#f4eee8] px-4 py-3 text-sm text-[var(--forest)]">{message}</p>}
      {visiblePhotos.length?<div className={g.grid}>
        {visiblePhotos.map(photo=><article key={photo.id} aria-label={photo.caption||"Воспоминание"}>
          <SavedImage src={photo.thumbnailUrl} alt={photo.caption||"Воспоминание"} width={640} height={640}
            onOpen={()=>choosing&&selectedAlbum?void setAlbumCover(photo,selectedAlbum.id):openPhoto(photo)}
            containerClassName={g.tile} imageClassName={g.coverImage}/>
          {!choosing && photo.visibility === "private" && <span className={g.privateBadge} role="img" aria-label="Личный снимок"><Glyph name="lock"/></span>}
          {!choosing&&<button type="button" className={g.liked} aria-pressed={photo.isFavorite}
            aria-label={photo.isFavorite?"Убрать из избранного":"Добавить в избранное"} onClick={()=>void toggleFavorite(photo)}>
            <Glyph name="heart" filled={photo.isFavorite}/></button>}
          {offline?.uploads.includes(photo.id)&&<small>Ожидает отправки</small>}
        </article>)}

      </div> : <div className="rounded-2xl bg-[var(--paper)] px-5 py-12 text-center"><p className="font-serif text-2xl">{search || monthFilter || filter === "favorites" ? "Воспоминаний не найдено" : selectedAlbum ? "Этот альбом пока пуст" : galleryTab === "personal" ? "Личных фотографий пока нет" : galleryTab === "shared" ? "Общих фотографий пока нет" : "Ваша история начинается здесь"}</p><p className="mx-auto mt-2 max-w-sm text-sm leading-6 text-[var(--muted)]">{search || monthFilter || filter === "favorites" ? "Измените фильтр или выберите другой месяц." : "Добавьте фотографии — снимки останутся в приватном хранилище, а доступ можно выбрать отдельно."}</p>{!showUploader && <button data-button-variant="primary" type="button" onClick={openUploader} className="mt-4 min-h-11 rounded-xl bg-[var(--forest)] px-4 text-sm font-medium text-white">Добавить первую фотографию</button>}</div>}
      {nextCursor && <button type="button" disabled={loadingMore} onClick={() => { if (!nextCursor) return; setLoadingMore(true); void load(nextCursor, true).catch((error: unknown) => setMessage(error instanceof Error ? error.message : "Не удалось загрузить фотографии.")).finally(() => setLoadingMore(false)); }} className="mt-5 min-h-11 w-full rounded-xl border border-[var(--line)] px-4 py-3 text-sm text-[var(--forest)] disabled:opacity-60">{loadingMore ? "Загружаем…" : "Показать ещё воспоминания"}</button>}
    </div>    {showAlbumForm && <AppDialog title={editingAlbum ? "Изменить альбом" : "Новый альбом"} description="Соберите фотографии и сохраните важные даты вашей истории." onClose={() => setShowAlbumForm(false)} closeDisabled={busy}>
      <form onSubmit={(event) => void saveAlbum(event)} className="grid gap-3">
        <label className="grid gap-1 text-sm">Название<input required maxLength={120} value={albumTitle} onChange={(event) => setAlbumTitle(event.target.value)} className="min-h-11 rounded-xl border border-[var(--line)] bg-[var(--ivory)] px-3" /></label>
        <label className="grid gap-1 text-sm">Описание<textarea maxLength={3000} value={albumDescription} onChange={(event) => setAlbumDescription(event.target.value)} className="min-h-24 rounded-xl border border-[var(--line)] bg-[var(--ivory)] px-3 py-3" /></label>
        {!editingAlbum && <label className="grid gap-1 text-sm">Доступ альбома<select value={albumVisibility} onChange={(event) => setAlbumVisibility(event.target.value as "shared" | "private")} className="min-h-11 rounded-xl border border-[var(--line)] bg-[var(--ivory)] px-3"><option value="private">Личный · только для меня</option><option value="shared">Общий · для нас двоих</option></select></label>}
        <div className="grid grid-cols-2 gap-2"><label className="grid gap-1 text-sm">С даты<input type="date" value={albumStartsOn} onChange={(event) => setAlbumStartsOn(event.target.value)} className="min-h-11 min-w-0 rounded-xl border border-[var(--line)] bg-[var(--ivory)] px-2" /></label><label className="grid gap-1 text-sm">По дату<input type="date" value={albumEndsOn} onChange={(event) => setAlbumEndsOn(event.target.value)} className="min-h-11 min-w-0 rounded-xl border border-[var(--line)] bg-[var(--ivory)] px-2" /></label></div>
        <button data-button-variant="primary" disabled={busy} className="min-h-11 rounded-xl bg-[var(--forest)] px-4 py-3 text-sm font-medium text-white">{busy ? "Сохраняем…" : "Сохранить альбом"}</button>
      </form>
    </AppDialog>}

    {selectedPhoto && <AppDialog fullScreen title="Воспоминание" description={selectedPhoto.visibility === "shared" ? "Общий снимок вашей пары." : "Личное воспоминание. Доступ партнёру можно дать отдельно."} onClose={() => { setSelectedPhoto(null); setZoomed(false); }}>
      <div className="photo-viewer grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1.5fr)_minmax(280px,.8fr)]">
        <div>
          <div className="relative flex min-h-[45dvh] items-center justify-center overflow-hidden rounded-2xl bg-[#111713] sm:min-h-[60dvh]" onTouchStart={(event) => { touchStartX.current = event.touches.length === 1 ? event.touches[0]?.clientX ?? null : null; if (event.touches.length === 2) { const dx = event.touches[0].clientX - event.touches[1].clientX; const dy = event.touches[0].clientY - event.touches[1].clientY; pinchStartDistance.current = Math.hypot(dx, dy); } }} onTouchMove={(event) => { if (event.touches.length === 2 && pinchStartDistance.current !== null) { const dx = event.touches[0].clientX - event.touches[1].clientX; const dy = event.touches[0].clientY - event.touches[1].clientY; const distance = Math.hypot(dx, dy); if (Math.abs(distance - pinchStartDistance.current) > 24) setZoomed(distance > pinchStartDistance.current); } }} onTouchEnd={(event) => { pinchStartDistance.current = null; const startX = touchStartX.current; const endX = event.changedTouches[0]?.clientX; touchStartX.current = null; if (startX !== null && endX !== undefined && Math.abs(endX - startX) > 55) stepPhoto(endX < startX ? 1 : -1); }}>
            {original.url?<RetryablePhotoImage key={original.url} src={original.url} alt={photoCaption || "Фотография"} width={1800} height={1800} onDoubleClick={() => setZoomed((current) => !current)} containerClassName="flex min-h-[45dvh] w-full items-center justify-center sm:min-h-[60dvh]" imageClassName={"max-h-[70dvh] w-full rounded-xl object-contain transition-transform duration-200 " + (zoomed ? "scale-150" : "scale-100")} />:original.loading?<p>Загрузка…</p>:<SavedImage src={selectedPhoto.thumbnailUrl} alt="Миниатюра" width={640} height={640} containerClassName="w-full" imageClassName="w-full object-contain"/>}
          </div>
          <button type="button" className="my-2 min-h-11 rounded-xl bg-[var(--paper)] px-4" aria-pressed={selectedPhoto.isFavorite} onClick={()=>void toggleFavorite(selectedPhoto)}>{selectedPhoto.isFavorite?"♥ Убрать из избранного":"♡ Добавить в избранное"}</button>
          {!original.pending&&!offline?.disconnected&&selectedPhoto.visibility==="shared"&&<ShareButton id={selectedPhoto.id} type="photo"/>}
          <div className="photo-controls mt-3 flex justify-between gap-2"><button type="button" disabled={selectedPhotoIndex <= 0} onClick={() => stepPhoto(-1)} className="min-h-11 rounded-xl border border-[var(--line)] px-3 text-sm disabled:opacity-40">← Предыдущее</button><button type="button" onClick={() => setZoomed((current) => !current)} className="min-h-11 rounded-xl border border-[var(--line)] px-3 text-sm">{zoomed ? "Уменьшить" : "Увеличить"}</button><button type="button" disabled={selectedPhotoIndex < 0 || selectedPhotoIndex >= visiblePhotos.length - 1} onClick={() => stepPhoto(1)} className="min-h-11 rounded-xl border border-[var(--line)] px-3 text-sm disabled:opacity-40">Следующее →</button></div>
          <p className="mt-2 text-center text-xs text-[var(--muted)]">Свайпните для переключения · двойное касание или щипок для увеличения</p>
        </div>
        <div className="grid content-start gap-3">
          <div className="rounded-xl bg-[var(--paper)] p-3"><p className="eyebrow">СВЯЗАНО С</p><p className="mt-2 text-sm">{albums.filter((album) => selectedPhoto.albumIds.includes(album.id)).map((album) => album.title).join(", ") || "Без альбома"}</p>
            {selectedPhoto.calendarLinks.length > 0 && <p className="mt-1 text-xs text-[var(--muted)]">{selectedPhoto.calendarLinks.map((link) => { const event = events.find((item) => item.id === link.eventId && (!link.occurrenceStart || item.seriesOccurrenceStart === link.occurrenceStart)); return event ? event.title + (link.occurrenceStart ? " · " + new Date(link.occurrenceStart).toLocaleDateString("ru-RU") : "") : "Событие календаря"; }).join(" · ")}</p>}
            {selectedPhoto.tripIds.length > 0 && <p className="mt-1 text-xs text-[var(--gold)]">{albums.filter((album) => album.tripId && selectedPhoto.tripIds.includes(album.tripId)).map((album) => album.tripTitle || album.title).join(" · ")}</p>}
            {selectedPhoto.entryId && <p className="mt-1 text-xs text-[var(--muted)]">{recipes.find((entry) => entry.id === selectedPhoto.entryId)?.title || "Связано с записью"}</p>}
          </div>
          <label className="grid gap-1 text-sm">Подпись<input maxLength={500} value={photoCaption} onChange={(event) => setPhotoCaption(event.target.value)} className="min-h-11 rounded-xl border border-[var(--line)] bg-[var(--ivory)] px-3" /></label>
          <label className="grid gap-1 text-sm">Дата съёмки<input type="date" value={photoTakenAt} onChange={(event) => setPhotoTakenAt(event.target.value)} className="min-h-11 rounded-xl border border-[var(--line)] bg-[var(--ivory)] px-3" /></label>
          <button data-button-variant="primary" disabled={busy} type="button" onClick={() => void savePhotoDetails()} className="min-h-11 rounded-xl bg-[var(--forest)] px-4 py-3 text-sm font-medium text-white">Сохранить описание и дату</button>
          {editablePhotoAlbums.length > 0 && <div className="rounded-xl bg-[var(--paper)] p-3">
            <label className="grid gap-1 text-sm">Добавить в альбом<select value={photoAlbumId} onChange={(event) => setPhotoAlbumId(event.target.value)} className="min-h-11 rounded-xl border border-[var(--line)] bg-white px-3"><option value="">Выберите альбом</option>{editablePhotoAlbums.map((album) => <option key={album.id} value={album.id}>{album.title}</option>)}</select></label>
            {photoAlbumId && <div className="mt-2 flex flex-wrap gap-2">
              {!selectedPhoto.albumIds.includes(photoAlbumId) && <button type="button" disabled={busy} onClick={() => void updatePhotoAlbum(selectedPhoto, albums.find((album) => album.id === photoAlbumId) ?? null, "add")} className="min-h-10 rounded-lg border border-[var(--line)] px-3 text-xs text-[var(--forest)]">Добавить снимок</button>}
              {selectedPhoto.albumIds.includes(photoAlbumId) && <><button type="button" disabled={busy} onClick={() => void setAlbumCover(selectedPhoto)} className="min-h-10 rounded-lg border border-[var(--line)] px-3 text-xs text-[var(--forest)]">Сделать обложкой</button><button type="button" disabled={busy} onClick={() => void updatePhotoAlbum(selectedPhoto, albums.find((album) => album.id === photoAlbumId) ?? null, "remove")} className="min-h-10 rounded-lg border border-[var(--line)] px-3 text-xs text-[var(--color-error)]">Убрать из альбома</button></>}
            </div>}
            {photoAlbumId && selectedPhoto.albumIds.includes(photoAlbumId) && <div className="mt-2 flex gap-2"><button type="button" disabled={busy || selectedPhotoIndex <= 0} onClick={() => void movePhoto(selectedPhoto, "up")} className="min-h-10 flex-1 rounded-lg border border-[var(--line)] px-2 text-xs">Выше</button><button type="button" disabled={busy || selectedPhotoIndex >= visiblePhotos.length - 1} onClick={() => void movePhoto(selectedPhoto, "down")} className="min-h-10 flex-1 rounded-lg border border-[var(--line)] px-2 text-xs">Ниже</button></div>}
          </div>}
          {!offline?.disconnected && !original.pending && canManageCoupleCover && selectedPhoto.visibility === "shared" && <button data-button-variant="primary" disabled={busy} type="button" onClick={() => void setCoupleCover(selectedPhoto)} className="min-h-11 rounded-xl border border-[var(--line)] px-4 py-3 text-sm text-[var(--forest)]">Сделать общей фотографией пары</button>}
          {selectedPhoto.isMine && <button type="button" disabled={busy} onClick={() => void changePhotoVisibility(selectedPhoto, selectedPhoto.visibility === "shared" ? "private" : "shared")} className="min-h-11 rounded-xl border border-[var(--gold)]/50 px-4 py-3 text-sm text-[var(--forest)]">{selectedPhoto.visibility === "shared" ? "Сделать личной" : "Поделиться с партнёром"}</button>}
          <div className="grid grid-cols-2 gap-2">{original.download?<a href={original.download} download referrerPolicy="no-referrer" className="flex min-h-11 items-center justify-center rounded-xl border border-[var(--line)] px-3 text-sm text-[var(--forest)]">Скачать</a>:<span className="text-xs text-[var(--muted)]">{original.loading?"Загрузка…":original.retry?<button className="min-h-11 underline" onClick={original.retry}>Повторить загрузку</button>:"Оригинал не сохранён"}</span>}<button disabled={offline?.disconnected||original.pending} type="button" onClick={() => void sharePhoto(selectedPhoto)} className="min-h-11 rounded-xl border border-[var(--line)] px-3 text-sm text-[var(--forest)]">Поделиться</button></div>
          {!selectedPhoto.isMine && selectedPhoto.visibility === "shared" && <ReportButton kind="photo" id={selectedPhoto.id} key={selectedPhoto.id}/>}
          {(selectedPhoto.isMine || selectedPhoto.visibility === "shared") && <button type="button" disabled={busy} onClick={() => setPendingDelete(selectedPhoto)} className="min-h-11 rounded-xl border border-[var(--color-error)]/30 px-4 py-3 text-sm text-[var(--color-error)]">Удалить фотографию</button>}
        </div>
      </div>
    </AppDialog>}

    {pendingDeleteAlbum && <AppDialog title="Удалить альбом?" description="Альбом и его связи будут удалены. Исходные фотографии останутся в архиве и других альбомах." onClose={() => setPendingDeleteAlbum(null)} closeDisabled={busy}><div className="grid gap-3"><button type="button" disabled={busy} onClick={() => void deleteAlbum()} className="min-h-11 rounded-xl bg-[var(--color-error)] px-4 py-3 text-sm font-medium text-white">{busy ? "Удаляем…" : "Удалить альбом"}</button><button type="button" disabled={busy} onClick={() => setPendingDeleteAlbum(null)} className="min-h-11 rounded-xl border border-[var(--line)] px-4 py-3 text-sm">Оставить альбом</button></div></AppDialog>}
    {pendingDelete && <AppDialog title="Удалить фотографию?" description={pendingDelete.visibility === "shared" ? "Общий снимок будет удалён из пространства обоих участников." : "Личный снимок будет удалён только из вашего архива."} onClose={() => setPendingDelete(null)} closeDisabled={busy}><div className="grid gap-3"><button type="button" disabled={busy} onClick={() => void remove()} className="min-h-11 rounded-xl bg-[var(--color-error)] px-4 py-3 text-sm font-medium text-white">{busy ? "Удаляем…" : "Удалить фотографию"}</button><button type="button" disabled={busy} onClick={() => setPendingDelete(null)} className="min-h-11 rounded-xl border border-[var(--line)] px-4 py-3 text-sm">Отмена</button></div></AppDialog>}
  </section>;
}
