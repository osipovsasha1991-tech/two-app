"use client";
import {useOfflineFetch} from "./offline-provider";
import {useConfirmation} from "@/components/confirmation";
import {ShareButton} from "./smart-cards";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useUpdateBlocker } from "../pwa-activity";
import Image from "./offline-cover";
import ui from "./trip-detail.module.css";
import Link from "next/link";
import CouplePhotos from "@/app/space/couple-photos";
import TripBookingAttachments from "@/app/space/trip-booking-attachments";
import { daysUntilTrip, effectiveTripStatus, formatTripDate, formatTripRange, tripDuration } from "@/lib/trip-date-core.mjs";
import { formatCurrencyAmount } from "@/lib/finance-core.mjs";

type Trip = { id: string; sourceEntryId?: string | null; title: string; country: string; cities: string[]; startsOn: string; endsOn: string; description: string; status: "planned" | "completed" | "archived"; albumId: string | null; coverPhotoId?: string | null; itineraryCount: number; bookingCount: number; packingCount: number; completedTaskCount: number; taskCount: number };
type Itinerary = { id: string; tripId: string; tripDate: string; sortOrder?: number; title: string; startsAt: string | null; location: string; description: string; url: string | null; completed: boolean; placeEntryId: string | null };
type Booking = { id: string; tripId: string; bookingType: string; title: string; startsAt: string | null; endsAt?: string | null; address: string; reference: string; amount: string | null; currency: string; url: string | null; comment: string; departure?: string; arrival?: string; status?: string };
type Packing = { id: string; tripId: string; category: string; title: string; quantity: string; ready: boolean; assigneeId: string | null };
type Place = { id: string; title: string; details?: Record<string, unknown> };
type TripTask = { id: string; title: string; description?: string; tripId: string | null; dueDate: string | null; completedAt: string | null; priority?: string; assignee?: string; reminderDaysBefore?: string | number };
type Payload = { trips?: Trip[]; itinerary?: Itinerary[]; bookings?: Booking[]; packing?: Packing[]; tasks?: TripTask[]; error?: string };
type TripTab = typeof quickTabs[number] | "Обзор";
const quickTabs = ["Список вещей","Задачи","Маршрут","Бронирования","Карта","Бюджет","Воспоминания"] as const;
const captions = ["Багаж","Задачи","По дням","Брони","Карта","Бюджет","Альбом"];
const icons=[
  "M7 7h10q3 0 3 3v7q0 3-3 3H7q-3 0-3-3v-7q0-3 3-3M9 7V4h6v3M8 11v5m8-5v5M7 20v1m10-1v1",
  "M11 6h10M11 12h10M11 18h10M3 5l2 2 3-4M3 12h3M3 18h3",
  "M6 5h12q3 0 3 3v10q0 3-3 3H6q-3 0-3-3V8q0-3 3-3M7 3v4m10-4v4M3 10h18M7 14h1m4 0h1m3 0h1M7 17h1m4 0h1",
  "M3 5h18v5a2 2 0 1 0 0 4v5H3v-5a2 2 0 0 0 0-4zM15 5v2m0 4v2m0 4v2",
  "m3 5 6-2 6 2 6-2v16l-6 2-6-2-6 2zM9 3v16m6-14v16",
  "M3 8V7a3 3 0 0 1 3-3h12v4M3 7l.5 11a2 2 0 0 0 2 2H21V8H6Q3 8 3 6M21 12h-5a2 2 0 0 0 0 4h5",
  "M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2M3 16l5-4 4 3 4-5 5 6M11 9a1.5 1.5 0 1 0-3 0 1.5 1.5 0 1 0 3 0",
];
function TripShortcuts({current,select,counts}:{current:TripTab;select:(tab:TripTab)=>void;counts:string[]}){
  const rail=useRef<HTMLElement>(null);
  const [edges,setEdges]=useState([false,false]);
  const check=useCallback(()=>{
    const r=rail.current;
    if(r)setEdges([r.scrollLeft>2,r.scrollLeft+r.clientWidth<r.scrollWidth-2]);
  },[]);
  useEffect(()=>{
    const r=rail.current;
    if(!r)return;
    const observer=new ResizeObserver(check);
    observer.observe(r);
    return ()=>observer.disconnect();
  },[check]);
  function shift(n:number){
    const r=rail.current;
    if(r)r.scrollBy({left:n*(r.clientWidth-65),behavior:matchMedia("(prefers-reduced-motion: reduce)").matches?"instant":"smooth"});
  }
  return <div className={ui.shortcuts}>
    <div><h3>Под рукой</h3>{edges.some(Boolean)&&<>
      <button type="button" aria-label="В начало" disabled={!edges[0]} onClick={()=>shift(-1)}>‹</button>
      <button type="button" aria-label="Ещё разделы" disabled={!edges[1]} onClick={()=>shift(1)}>›</button>
    </>}</div>
    <nav ref={rail} aria-label="Разделы поездки" onScroll={check}>
      {quickTabs.map((tab,i)=><button type="button" key={tab} data-trip-tab={tab} aria-label={captions[i]} aria-pressed={tab===current} onClick={()=>select(tab)}>
        <span><svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={icons[i]}/></svg>{counts[i]}</span>
        {captions[i]}
      </button>)}
    </nav>
  </div>;
}

function tripAgenda(itinerary:Itinerary[],bookings:Booking[]){
  return [...itinerary,...bookings.filter(b=>b.status!=="cancelled"&&b.startsAt)].map(row=>{
    const stop="tripDate" in row;
    const {date,time}=stop?{date:row.tripDate,time:row.startsAt?.slice(0,5)||""}:dateTimeFields(row.startsAt);
    const start=stop?Date.parse(date+"T"+(time||"00:00")):Date.parse(row.startsAt||"");
    const inTransit=!stop&&["flight","train","bus","transfer","tour"].includes(row.bookingType);
    const finish=inTransit&&row.endsAt?Date.parse(row.endsAt):start;
    return {row,date,time,start,finish,done:stop?row.completed:row.status==="completed",
      place:stop?row.location:row.address||row.departure||"",detail:stop?row.description:row.reference||row.comment};
  }).sort((a,b)=>a.date.localeCompare(b.date)||(a.time||"24:00").localeCompare(b.time||"24:00"));
}

const inputClass = "min-h-11 w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-base text-[var(--ink)]";
const buttonClass = "min-h-11 rounded-xl bg-[var(--forest)] px-4 py-2 text-sm font-medium text-white disabled:opacity-50";
const secondaryClass = "min-h-11 rounded-xl border border-[var(--line)] px-3 py-2 text-sm text-[var(--forest)]";
const localDate = () => { const parts = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date()); const values = Object.fromEntries(parts.map((part) => [part.type, part.value])); return `${values.year}-${values.month}-${values.day}`; };
const bookingLabels: Record<string, string> = { flight: "Самолёт", train: "Поезд", bus: "Автобус", lodging: "Отель", apartment: "Апартаменты", car: "Аренда автомобиля", transfer: "Трансфер", restaurant: "Ресторан", tour: "Экскурсия", other: "Другое" };
function displayTripInstant(value?: string | null) { return value ? new Date(value).toLocaleString("ru-RU", { dateStyle: "medium", timeStyle: "short" }) : "Время не указано"; }
function dateTimeFields(value?: string | null) {
  if (!value) return { date: "", time: "" };
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? { date: `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,"0")}-${String(date.getDate()).padStart(2,"0")}`, time: `${String(date.getHours()).padStart(2,"0")}:${String(date.getMinutes()).padStart(2,"0")}` } : { date: "", time: "" };
}

function TicketPreview({id}:{id:string}) {
  const [open,setOpen] = useState(false);
  return <details onToggle={event=>setOpen(event.currentTarget.open)}>
    <summary className={ui.ticket}>{open?"Скрыть документы":"Открыть билет"}</summary>
    {open && <TripBookingAttachments bookingId={id}/>}
  </details>;
}

export default function TripsWorkspace({ focusEntryId, focusTripId, currentUserId, members, onBackToCollection }: { focusEntryId?: string | null; focusTripId?: string | null; currentUserId?: string; members: Array<{ user_id: string; display_name: string | null }>; onBackToCollection?: () => void }) {
  const ask = useConfirmation();
  const fetch=useOfflineFetch();

  const [data, setData] = useState<Payload>({});
  const [places,setPlaces]=useState<Place[]>([]);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const [dismissedFocusId, setDismissedFocusId] = useState("");
  const [chosenTab, setActiveTab] = useState<TripTab>("Обзор");
  const [statusFilter, setStatusFilter] = useState("upcoming");
  const [creating, setCreating] = useState(false);
  const [editingTripId, setEditingTripId] = useState("");
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState({ title: "", country: "", cities: "", startsOn: localDate(), endsOn: localDate(), description: "" });
  const [itemDraft, setItemDraft] = useState({ title: "", tripDate: localDate(), startsAt: "", location: "", description: "", placeEntryId: "", bookingType: "lodging", reference: "", amount: "", currency: "RUB", category: "Прочее", quantity: "1", assigneeId: "both", startsOn: "", endsOn: "", endsAtTime: "", address: "", url: "", comment: "", departure: "", arrival: "", bookingStatus: "planned" });
  const packingInput = useRef<HTMLInputElement>(null);
  const [packingDetails, setPackingDetails] = useState(false);
  const [taskDraft, setTaskDraft] = useState({ title: "", description: "", dueDate: "", priority: "normal", assignee: "both", reminderDaysBefore: "0" });
  const [editingTaskId, setEditingTaskId] = useState("");
  const [taskToLink, setTaskToLink] = useState("");
  const [editingItem,setEditingItem]=useState<{type:"itinerary"|"booking"|"packing";id:string}|null>(null);
  useUpdateBlocker(busy || creating || !!editingItem || !!editingTripId || !!editingTaskId);
  const [finance, setFinance] = useState<{ expenses?: Array<{ id: string; title: string; amount: string; currency: string; category: string; paidOn: string }>; budgets?: Array<{ id: string; name: string; amount: string; currency: string; usage: { spent: string; remaining: string; percent: number } | null }>; error?: string }>({});
  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    setMessage("");
    try { const [response,placeResponse] = await Promise.all([fetch("/api/couples/trips", { cache: "no-store" }),fetch("/api/couples/entries?kind=collection&category=place",{cache:"no-store"})]); const [body,placeBody]=await Promise.all([response.json() as Promise<Payload>,placeResponse.json()]); if (!response.ok) throw new Error(body.error || "Не удалось загрузить путешествия."); setData(body); setPlaces(Array.isArray(placeBody.entries)?placeBody.entries:[]); }
    catch (error) { setMessage(error instanceof Error ? error.message : "Не удалось загрузить путешествия."); }
    finally { setLoading(false); }
  }, [fetch]);
  useEffect(() => { void Promise.resolve().then(() => load()); }, [load]);
  const trips = useMemo(() => data.trips ?? [], [data.trips]);
  const selected = trips.find((trip) => trip.id === selectedId)
    ?? trips.find((trip) => focusTripId && focusTripId !== dismissedFocusId && trip.id === focusTripId)
    ?? trips.find((trip) => focusEntryId && focusEntryId !== dismissedFocusId && trip.sourceEntryId === focusEntryId)
    ?? null;
  const packing = (data.packing ?? []).filter(row => row.tripId === selected?.id);
  const [now,setNow]=useState(()=>Date.now());
  const [day,setDay]=useState("");
  const [person,setPerson]=useState("both");
  const [remaining,setRemaining]=useState(false);
  useEffect(()=>{
    const update=()=>setNow(Date.now());
    const clock=setInterval(update,15000);
    window.addEventListener("focus",update);
    return ()=>{clearInterval(clock);window.removeEventListener("focus",update)};
  },[]);
  const today=dateTimeFields(new Date(now).toISOString()).date;
  const period=selected?effectiveTripStatus(selected,today):null;
  const active=!!selected&&period==="planned"&&selected.startsOn<=today;
  const upcoming=!!selected&&period==="planned"&&selected.startsOn>today;
  const activeTab=chosenTab==="Обзор"&&!active?(upcoming?"Список вещей":"Маршрут"):chosenTab;
  const tasks=(data.tasks??[]).filter(row=>row.tripId===selected?.id);
  const stops=(data.itinerary??[]).filter(row=>row.tripId===selected?.id);
  const bookings=(data.bookings??[]).filter(row=>row.tripId===selected?.id);
  const agenda=tripAgenda(stops,bookings);
  const tripDay=selected&&day>=selected.startsOn&&day<=selected.endsOn?day:active?today:selected?.startsOn??today;
  const schedule=agenda.filter(row=>row.date===tripDay);
  const pending=agenda.filter(r=>!r.done&&(r.time?r.finish>=now:r.date>=today));
  const next=pending[0];
  const later=pending.slice(1).filter(r=>r.date===today);
  const duration=selected?tripDuration(selected.startsOn,selected.endsOn)?.days??1:1;
  const ownerMatches=(owner?:string|null)=>person==="both"||!owner||owner==="both"||person===owner;
  const visibleBags=packing.filter(r=>ownerMatches(r.assigneeId));
  const visibleTasks=tasks.filter(r=>ownerMatches(r.assignee));
  const outstanding=activeTab==="Задачи"?visibleTasks.filter(r=>!r.completedAt).length:visibleBags.filter(r=>!r.ready).length;
  function selectTab(tab:TripTab){
    if(tab!==activeTab){
      setEditingItem(null);
      setRemaining(false);
      setPackingDetails(false);
      setItemDraft(current=>({...current,title:"",tripDate:tripDay,assigneeId:person,quantity:"1",category:"Прочее",
        startsAt:"",description:"",location:"",placeEntryId:"",reference:"",amount:"",address:"",url:"",comment:"",departure:"",arrival:"",
        startsOn:"",endsOn:"",endsAtTime:"",bookingStatus:"planned"}));
    }
    setActiveTab(tab);
  }
  function changeDay(date:string){
    setDay(date);
    if(!editingItem)setItemDraft(current=>({...current,tripDate:date}));
  }
  const filters=<div className={ui.filters}>
    {[{user_id:"both",display_name:"Все"},...members].map(m=>
      <button type="button" key={m.user_id} aria-pressed={m.user_id===person} disabled={!!editingItem||!!editingTaskId} onClick={()=>{
        setPerson(m.user_id);setItemDraft(d=>({...d,assigneeId:m.user_id}));setTaskDraft(d=>({...d,assignee:m.user_id}));
      }}>{m.user_id===currentUserId?"Мои":m.display_name||"Партнёр"}</button>)}
    <button type="button" onClick={()=>setRemaining(!remaining)} aria-pressed={remaining}>{remaining?"Показать все":"Осталось "+outstanding}</button>
  </div>;
  useEffect(() => {
    const syncTripSelection = () => {
      const params = new URLSearchParams(window.location.search);
      setSelectedId(params.get("trip") || "");
    };
    syncTripSelection();
    window.addEventListener("popstate", syncTripSelection);
    return () => window.removeEventListener("popstate", syncTripSelection);
  }, []);
  useEffect(() => {
    let active = true;
    if (selected && activeTab === "Бюджет") void fetch(`/api/couples/finance?tripId=${encodeURIComponent(selected.id)}&period=all`, { cache: "no-store" }).then((response) => response.json()).then((body) => { if (active) setFinance(body); }).catch(() => { if (active) setFinance({ error: "Не удалось загрузить бюджет." }); });
    return () => { active = false; };
  }, [selected, activeTab, fetch]);
  const filteredTrips = useMemo(() => trips.filter((trip) => {
    const status = effectiveTripStatus(trip, localDate());
    if (statusFilter === "all") return true;
    if (statusFilter === "upcoming") return status === "planned" && trip.startsOn > localDate();
    if (statusFilter === "current") return status === "planned" && trip.startsOn <= localDate() && trip.endsOn >= localDate();
    return status === statusFilter;
  }), [trips, statusFilter]);
  async function send(url: string, method: string, body: unknown) {
    const response = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Не удалось сохранить изменения.");
    return result;
  }
  function navigateToTrip(tripId: string) {
    resetPacking();
    setActiveTab("Обзор");setPerson("both");setDay("");setRemaining(false);
    setTaskDraft({title:"",description:"",dueDate:"",priority:"normal",assignee:"both",reminderDaysBefore:"0"});
    setEditingTaskId("");
    setSelectedId(tripId);
    setDismissedFocusId("");
    const params = new URLSearchParams({ tab: "collection", trip: tripId });
    window.history.pushState({ ...(window.history.state ?? {}), twoTab: "collection", twoTripId: tripId }, "", `/space?${params.toString()}`);
  }
  function returnToTripList() {
    setDismissedFocusId(focusTripId || focusEntryId || "");
    const state = window.history.state;
    if (selected && state && typeof state === "object" && (state as Record<string, unknown>).twoTripId === selected.id) {
      window.history.back();
      return;
    }
    setSelectedId("");
    const params = new URLSearchParams(window.location.search);
    params.set("tab", "collection");
    params.delete("trip");
    params.delete("entry");
    window.history.replaceState({ ...(state ?? {}), twoTab: "collection", twoTripId: null }, "", `/space?${params.toString()}`);
  }
  useEffect(() => {
    const button=document.querySelector<HTMLElement>(`[data-trip-tab="${activeTab}"]`);
    const rail=button?.parentElement;
    if(button&&rail)rail.scrollLeft=Math.max(0,button.offsetLeft-rail.clientWidth/2+button.offsetWidth/2);
  }, [activeTab]);
  async function saveTrip(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setMessage("");
    try { const body={ ...(editingTripId?{id:editingTripId}:{}), ...draft, cities: draft.cities.split(",").map((city) => city.trim()).filter(Boolean) }; const result = await send("/api/couples/trips", editingTripId?"PATCH":"POST", body); await load(); navigateToTrip(result.trip.id); setCreating(false); setEditingTripId(""); setDraft({ title: "", country: "", cities: "", startsOn: localDate(), endsOn: localDate(), description: "" }); }
    catch (error) { setMessage(error instanceof Error ? error.message : "Не удалось создать путешествие."); } finally { setBusy(false); }
  }
  async function submitItem(event: FormEvent<HTMLFormElement>, type: "itinerary" | "booking" | "packing") {
    event.preventDefault(); if (!selected || busy) return; setBusy(true); setMessage("");
    const body = type === "itinerary" ? { type, tripId: selected.id, title: itemDraft.title, tripDate: itemDraft.tripDate, startsAt: itemDraft.startsAt || null, location: itemDraft.location, description: itemDraft.description,placeEntryId:itemDraft.placeEntryId||null }
      : type === "booking" ? { type, tripId: selected.id, title: itemDraft.title, bookingType: itemDraft.bookingType, reference: itemDraft.reference, amount: itemDraft.amount || null, currency: itemDraft.currency, startsAt: itemDraft.startsOn ? new Date(`${itemDraft.startsOn}T${itemDraft.startsAt || "00:00"}:00`).toISOString() : null, endsAt: itemDraft.endsOn ? new Date(`${itemDraft.endsOn}T${itemDraft.endsAtTime || itemDraft.startsAt || "00:00"}:00`).toISOString() : null, address: itemDraft.address, url: itemDraft.url, comment: itemDraft.comment, departure: itemDraft.departure, arrival: itemDraft.arrival, status: itemDraft.bookingStatus }
        : { type, tripId: selected.id, title: itemDraft.title, category: itemDraft.category.trim() || "Прочее", quantity: itemDraft.quantity.trim().replace(",", "."), assigneeId: itemDraft.assigneeId };
    try { const editing=editingItem?.type===type?editingItem:null; await send("/api/couples/trips/items",editing?"PATCH":"POST",{...body,...(editing?{id:editing.id}: {})}); if (type === "packing") {
        resetPacking();
        if (!editing) packingInput.current?.focus({preventScroll:true});
      } else {
        setEditingItem(null);
        setItemDraft(current => ({ ...current, title: "", reference: "", amount: "" }));
      }
      await load(true);
    }
    catch (error) { setMessage(error instanceof Error ? error.message : "Не удалось сохранить запись."); } finally { setBusy(false); }
  }
  async function updateItem(type: string, id: string, values: Record<string, unknown>) {
    if (!selected || busy) return;
    setBusy(true);
    const previous = data.packing?.find(row => row.id === id);
    const setReady = (ready: boolean) => setData(current => ({
      ...current, packing: current.packing?.map(row => row.id === id ? {...row, ready} : row),
    }));
    if (type === "packing" && typeof values.ready === "boolean") setReady(values.ready);
    try { await send("/api/couples/trips/items", "PATCH", { type, tripId: selected.id, id, ...values }); await load(true); }
    catch (error) {
      if (type === "packing" && previous) setReady(previous.ready);
      setMessage(error instanceof Error ? error.message : "Не удалось обновить запись.");
    }
    finally { setBusy(false); }
  }
  async function linkTask() {
    if (!selected || !taskToLink) return;
    try { await send("/api/couples/trips/items", "POST", { type: "task", tripId: selected.id, taskId: taskToLink }); setTaskToLink(""); await load(); }
    catch (error) { setMessage(error instanceof Error ? error.message : "Не удалось связать задачу с поездкой."); }
  }
  async function createTask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected) return;
    setBusy(true); setMessage("");
    try {
      await send("/api/couples/trips/items", editingTaskId ? "PATCH" : "POST", { type: "task", ...(editingTaskId ? { id: editingTaskId } : { mode: "create" }), tripId: selected.id, ...taskDraft, reminderDaysBefore: Number(taskDraft.reminderDaysBefore), dueDate: taskDraft.dueDate || null });
      setTaskDraft({ title: "", description: "", dueDate: "", priority: "normal", assignee: "both", reminderDaysBefore: "0" });
      setEditingTaskId("");
      await load();
    } catch (error) { setMessage(error instanceof Error ? error.message : "Не удалось создать задачу."); }
    finally { setBusy(false); }
  }
  async function createBudgetExpense(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!selected) return; const element=event.currentTarget; const form = new FormData(element); setBusy(true);
    try { await send("/api/couples/finance", "POST", { kind: "expense", title: form.get("title"), amount: form.get("amount"), currency: form.get("currency"), category: form.get("category"), paidBy: currentUserId, paidOn: localDate(), splitMethod: "equal", tripId: selected.id }); const response = await fetch(`/api/couples/finance?tripId=${selected.id}&period=all`, { cache: "no-store" }); setFinance(await response.json()); element.reset(); }
    catch (error) { setMessage(error instanceof Error ? error.message : "Не удалось записать расход."); } finally { setBusy(false); }
  }
  async function createTripBudget(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!selected) return; const element=event.currentTarget; const form=new FormData(element); setBusy(true);
    try { await send("/api/couples/finance","POST",{kind:"budget",name:form.get("budgetName"),amount:form.get("budgetAmount"),currency:form.get("budgetCurrency"),category:form.get("budgetCategory")||null,tripId:selected.id,startsOn:selected.startsOn,endsOn:selected.endsOn}); const response=await fetch(`/api/couples/finance?tripId=${selected.id}&period=all`,{cache:"no-store"});setFinance(await response.json());element.reset(); }
    catch(error){setMessage(error instanceof Error?error.message:"Не удалось сохранить бюджет поездки.");}finally{setBusy(false);}
  }
  async function archiveTrip() {
    if (!selected || !await ask("В архив", "Переместить путешествие в архив? Фотографии и финансовая история останутся на месте.")) return;
    try { await send("/api/couples/trips", "PATCH", { id: selected.id, action: "archive" }); await load(); }
    catch (error) { setMessage(error instanceof Error ? error.message : "Не удалось архивировать путешествие."); }
  }
  async function restoreTrip() {
    if (!selected) return;
    try { await send("/api/couples/trips", "PATCH", { id: selected.id, action: "restore" }); await load(); }
    catch (error) { setMessage(error instanceof Error ? error.message : "Не удалось восстановить путешествие."); }
  }
  async function deleteTrip() {
    if (!selected || !await ask("Удалить путешествие", `Удалить путешествие «${selected.title}»? Маршрут, бронирования и список вещей будут удалены; альбом, фотографии, задачи и финансовые записи сохранятся.`)) return;
    try { const response=await fetch(`/api/couples/trips?id=${encodeURIComponent(selected.id)}`,{method:"DELETE"});const result=await response.json();if(!response.ok)throw new Error(result.error||"Не удалось удалить путешествие.");setSelectedId("");await load();returnToTripList(); }
    catch(error){setMessage(error instanceof Error?error.message:"Не удалось удалить путешествие.");}
  }
  async function removeTripItem(type:"itinerary"|"booking"|"packing"|"task",id:string){
    if(!selected)return;
    const labels={itinerary:"маршрутный пункт",booking:"бронирование (вложения будут удалены из хранилища автоматически)",packing:"вещь из списка",task:"задачу из путешествия"};
    const action=type==="task"?"Отвязать":"Удалить";
    const items = {itinerary:data.itinerary, booking:data.bookings, packing:data.packing, task:data.tasks};
    const title = items[type]?.find(row => row.id === id)?.title;
    if(!await ask(action, labels[type] + (title ? " «" + title + "»" : "") + " исчезнет из поездки у обоих участников."))return;
    try{const response=await fetch(`/api/couples/trips/items?type=${type}&tripId=${encodeURIComponent(selected.id)}&id=${encodeURIComponent(id)}`,{method:"DELETE"});const result=await response.json();if(!response.ok)throw new Error(result.error||"Не удалось выполнить действие.");if(type==="packing")resetPacking();await load(true);}
    catch(error){setMessage(error instanceof Error?error.message:"Не удалось выполнить действие.");}
  }
  async function moveItinerary(item:Itinerary,direction:"up"|"down"){
    if(!selected)return;
    try{await send("/api/couples/trips/items","PATCH",{type:"itinerary",tripId:selected.id,id:item.id,move:direction});await load();}
    catch(error){setMessage(error instanceof Error?error.message:"Не удалось изменить порядок маршрута.");}
  }
  function editItinerary(item:Itinerary){setEditingItem({type:"itinerary",id:item.id});setItemDraft((current)=>({...current,title:item.title,tripDate:item.tripDate,startsAt:item.startsAt?String(item.startsAt).slice(0,5):"",location:item.location,description:item.description,placeEntryId:item.placeEntryId??""}));}
  function editTask(task:TripTask){setEditingTaskId(task.id);setTaskDraft({title:task.title,description:task.description??"",dueDate:task.dueDate??"",priority:task.priority??"normal",assignee:task.assignee??"both",reminderDaysBefore:String(task.reminderDaysBefore??0)});setActiveTab("Задачи");}
  function editBooking(item:Booking){const start=dateTimeFields(item.startsAt);const end=dateTimeFields(item.endsAt);setEditingItem({type:"booking",id:item.id});setItemDraft((current)=>({...current,title:item.title,bookingType:item.bookingType,reference:item.reference,amount:item.amount??"",currency:item.currency,startsOn:start.date,startsAt:start.time,endsOn:end.date,endsAtTime:end.time,address:item.address,url:item.url??"",comment:item.comment,departure:item.departure??"",arrival:item.arrival??"",bookingStatus:item.status??"planned"}));}
  function resetPacking() {
    setEditingItem(null);
    setPackingDetails(false);
    setItemDraft(current => ({...current, title:"", category:"Прочее", quantity:"1", assigneeId:person}));
  }
  function editPacking(item: Packing) {
    setEditingItem({type:"packing",id:item.id});
    setPackingDetails(true);
    setItemDraft(current => ({...current,title:item.title,category:item.category,quantity:String(Number(item.quantity)),assigneeId:item.assigneeId ?? "both"}));
    packingInput.current?.scrollIntoView({block:"center"});
    packingInput.current?.focus({preventScroll:true});
  }

  return <section className="mt-4 grid gap-3">
    {!selected && onBackToCollection && <button type="button" onClick={onBackToCollection} className="min-h-11 w-fit rounded-full border border-[var(--line)] bg-[var(--paper)] px-4 py-2 text-sm text-[var(--forest)]">← Вся коллекция</button>}
    {!selected && <header className="rounded-[1.75rem] border border-[var(--line)] bg-[var(--paper)] p-5 shadow-sm sm:p-7"><p className="text-[10px] font-semibold tracking-[0.22em] text-[var(--gold)]">ВАШИ МАРШРУТЫ · ДЛЯ ДВОИХ</p><div className="mt-2 flex flex-wrap items-end justify-between gap-3"><div><h1 className="font-serif text-3xl text-[var(--ink)]">Путешествия</h1><p className="mt-2 max-w-xl text-sm text-[var(--muted)]">Маршрут, бронирования, общие расходы и воспоминания — в одном месте.</p></div><button data-button-variant="primary" type="button" onClick={() => setCreating(true)} className={buttonClass}>＋ Новая поездка</button></div></header>}
    {message && <p role="status" className="rounded-xl bg-[var(--paper)] p-3 text-sm text-[var(--forest)]">{message}</p>}
    {loading ? <p className="py-8 text-sm text-[var(--muted)]">Загружаем ваши путешествия…</p> : <>
      {!selected && <div className="relative -mx-1 w-full min-w-0 overflow-x-auto px-1 pb-2"><div className="flex min-w-max gap-2">{[["upcoming","Впереди"],["current","Сейчас"],["completed","Завершённые"],["archived","Архив"],["all","Все"]].map(([value,label]) => <button key={value} data-filter={value} data-button-variant={statusFilter===value?"primary":"secondary"} type="button" onClick={() => setStatusFilter(value)} className={`${secondaryClass} shrink-0 ${statusFilter===value ? "border-[var(--forest)] bg-[var(--forest)] text-white" : ""}`}>{label}</button>)}</div><span aria-hidden="true" className="pointer-events-none absolute inset-y-0 right-0 w-7 bg-gradient-to-l from-[var(--paper)] to-transparent sm:hidden" /></div>}
      {!trips.length && <div className="rounded-2xl border border-dashed border-[var(--line)] p-7 text-center"><p className="font-serif text-xl">Следующая глава — уже в планах</p><p className="mt-2 text-sm text-[var(--muted)]">Создайте путешествие, чтобы собрать маршрут и подготовиться вместе.</p><button type="button" onClick={() => setCreating(true)} className={`${buttonClass} mt-4`}>Запланировать поездку</button></div>}
      {!selected && !!trips.length && (filteredTrips.length ? <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{filteredTrips.map((trip) => { const status = effectiveTripStatus(trip, localDate()); const days = daysUntilTrip(trip.startsOn, localDate()); const duration = tripDuration(trip.startsOn, trip.endsOn); return <div key={trip.id} className="grid min-w-0"><button type="button" onClick={() => navigateToTrip(trip.id)} className="min-w-0 overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--paper)] text-left shadow-sm transition hover:border-[var(--forest)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--gold)]">{trip.coverPhotoId&&<Image unoptimized src={`/api/couples/photos/${trip.coverPhotoId}`} alt="Обложка путешествия" width={720} height={300} className="h-32 w-full object-cover"/>}<div className="p-4 sm:p-5"><div className="flex items-start justify-between gap-2"><span className="rounded-full bg-[var(--ivory)] px-3 py-1 text-[10px] uppercase tracking-wider text-[var(--gold)]">{status === "planned" ? "В планах" : status === "completed" ? "Завершено" : "Архив"}</span><span className="text-right text-xs text-[var(--muted)]">{formatTripRange(trip.startsOn, trip.endsOn)}</span></div><h2 className="mt-3 truncate font-serif text-2xl text-[var(--ink)]">{trip.title}</h2><p className="mt-1 truncate text-sm text-[var(--muted)]">{[trip.country, ...trip.cities].filter(Boolean).join(" · ") || "Место пока не выбрано"}</p><p className="mt-3 text-xs text-[var(--muted)]">{duration ? `${duration.days} дн. · ${duration.nights} ноч.` : ""}{status === "planned" && days !== null && days > 0 ? ` · через ${days} дн.` : ""}</p><p className="mt-2 text-xs text-[var(--muted)]">Маршрут {trip.itineraryCount} · Брони {trip.bookingCount} · Вещи {trip.packingCount}</p></div></button><ShareButton type="trip" id={trip.id}/></div>; })}</div> : <p className="rounded-xl bg-[var(--ivory)] p-5 text-sm text-[var(--muted)]">В этом фильтре пока нет путешествий.</p>)}
       {selected && <article className={ui.trip}>
        <header className={ui.heading}>
          <button type="button" aria-label="← Все путешествия" onClick={returnToTripList}>‹</button>
          <div><h2>{selected.title}</h2><small>{formatTripRange(selected.startsOn,selected.endsOn)}</small></div>
          <ShareButton id={selected.id} type="trip" compact/>
        </header>
        <div className={ui.cover}>
          {selected.coverPhotoId&&<Image fill unoptimized alt="" src={"/api/couples/photos/"+selected.coverPhotoId}/>}
          <span>{active?formatTripDate(today):upcoming?"До выезда · "+daysUntilTrip(selected.startsOn,today)+" дн.":"Путешествие"}</span>
          <h3>{active?"День "+tripDuration(selected.startsOn,today)?.days+" из "+duration:upcoming?"Сборы вдвоём":period==="archived"?"В архиве":"Поездка завершена"}</h3>
        </div>
        <TripShortcuts current={activeTab} select={selectTab} counts={[
          packing.filter(p=>p.ready).length+"/"+packing.length,tasks.filter(t=>!!t.completedAt).length+"/"+tasks.length
        ]}/>
        {active&&activeTab!=="Обзор"&&<button type="button" className={ui.return} onClick={()=>selectTab("Обзор")}>‹ К планам на сегодня</button>}
        {activeTab==="Обзор"&&<>
          {next&&<section className={ui.next}>
            <div><b>{next.row.title}</b><small>{next.start>now&&next.start-now<3600000?"Через "+Math.ceil((next.start-now)/60000)+" мин":formatTripDate(next.date,"short")}</small></div>
            <div>
              <span><strong>{next.time||"Весь день"}</strong>{"departure" in next.row?next.row.departure:next.place}</span>
              {"endsAt" in next.row&&next.row.endsAt&&<>
                <span aria-hidden="true">→</span>
                <span><strong>{dateTimeFields(next.row.endsAt).time}</strong>{next.row.arrival}
                  {dateTimeFields(next.row.endsAt).date!==next.date&&<small>{formatTripDate(dateTimeFields(next.row.endsAt).date,"short")}</small>}
                </span>
              </>}
            </div>
            <footer>
              <span>{next.detail||next.place}</span>
              {"bookingType" in next.row?<TicketPreview id={next.row.id}/>:<button className={buttonClass} onClick={()=>{selectTab("Маршрут");changeDay(next.date)}}>Подробнее</button>}
            </footer>
          </section>}
          <div className={ui.later}><h3>{later.length?"Дальше сегодня":next?"Маршрут":"На сегодня планов больше нет"}</h3><button onClick={()=>selectTab("Маршрут")}>Все дни ›</button></div>
          {later.map(({row,time,place,detail})=><button type="button" className={ui.stop} key={row.id} onClick={()=>{selectTab("bookingType" in row?"Бронирования":"Маршрут");changeDay(today)}}>
            <time>{time||"—"}</time><span>{row.title}<small>{place||detail}</small></span>›</button>)}
        </>}
        {(activeTab==="Список вещей"||activeTab==="Задачи")&&filters}
        {(activeTab==="Маршрут"||activeTab==="Карта")&&<>
          <div className={ui.later}><h3>{formatTripDate(tripDay)}</h3>
            <button type="button" onClick={()=>selectTab(activeTab==="Карта"?"Маршрут":"Карта")}>{activeTab==="Карта"?"По дням":"На карте"} ›</button>
          </div>
          {duration>62?<input className={inputClass} aria-label="День поездки" type="date" min={selected.startsOn} max={selected.endsOn} value={tripDay} onChange={event=>changeDay(event.target.value)}/>:
          <div className={ui.days}>{Array.from({length:duration},(_,i)=>{
            const day=new Date(Date.parse(selected.startsOn)+i*86400000);
            const key=day.toISOString().slice(0,10);
            return <button type="button" key={key} aria-label={formatTripDate(key)} aria-pressed={key===tripDay} onClick={()=>changeDay(key)}>
              {day.toLocaleDateString("ru-RU",{weekday:"short",timeZone:"UTC"})}<strong>{day.getUTCDate()}</strong>
            </button>;
          })}</div>}
        </>}
        {activeTab==="Карта"&&<div className={ui.places}>
          {schedule.some(r=>r.place)?<>
            {schedule.filter(r=>r.place).map(({row,place,time},i)=><a key={row.id} className={ui.stop} href={"https://maps.google.com/?q="+encodeURIComponent(place)} target="_blank" rel="noreferrer">
              <b>{i+1}</b><span>{time} {row.title}<small>{place}</small></span>↗</a>)}
            <a className={buttonClass} target="_blank" rel="noreferrer" href={"https://www.google.com/maps/dir/"+schedule.filter(r=>r.place).map(r=>encodeURIComponent(r.place)).join("/")+"/"}>Открыть маршрут на карте ↗</a>
          </>:<p>Для карты добавьте адрес в остановку или бронь на этот день.</p>}
        </div>}
        <div className={ui.body}>
          {activeTab === "Задачи" && <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]"><div className="grid content-start gap-2">{visibleTasks.filter(task=>!remaining||!task.completedAt).map((task)=><article key={task.id} className="flex min-w-0 items-center gap-2 rounded-xl border border-[var(--line)] px-3 py-2"><input aria-label={`Завершить: ${task.title}`} type="checkbox" checked={Boolean(task.completedAt)} onChange={(event)=>void updateItem("task",task.id,{completed:event.target.checked})} className="size-5 shrink-0 accent-[var(--forest)]"/><div className="min-w-0 flex-1"><p className="text-xs text-[var(--gold)]">{task.dueDate ? `Срок · ${formatTripDate(task.dueDate)}` : "Без срока"} · {task.priority === "high" ? "Высокий приоритет" : task.priority === "low" ? "Низкий приоритет" : "Обычный приоритет"}</p><p className={`mt-1 font-medium ${task.completedAt ? "line-through text-[var(--muted)]" : ""}`}>{task.title}</p>{task.description && <p className="mt-1 whitespace-pre-wrap text-sm text-[var(--muted)]">{task.description}</p>}<p className="mt-1 text-xs text-[var(--muted)]">{task.assignee === "both" ? "Для пары" : members.find((member)=>member.user_id===task.assignee)?.display_name || "Участник пары"}</p>{Number(task.reminderDaysBefore)>0&&<p className="mt-1 text-xs text-[var(--muted)]">Напоминание за {task.reminderDaysBefore} дн.</p>}</div><div className="flex shrink-0 flex-col gap-0 sm:flex-row"><button type="button" onClick={()=>editTask(task)} className="min-h-11 px-2 text-xs text-[var(--forest)] underline">Изменить</button><button type="button" onClick={()=>void removeTripItem("task",task.id)} className="min-h-11 px-2 text-xs text-[var(--muted)] underline">Отвязать</button></div></article>)}{!(data.tasks??[]).some((task)=>task.tripId===selected.id) && <div className="rounded-xl bg-[var(--ivory)] p-5 text-sm text-[var(--muted)]">Задач пока нет. Создайте первую или привяжите задачу из общей коллекции.</div>}<div className="rounded-xl border border-[var(--line)] px-3 py-2"><h3 className="font-medium">Задачи из коллекции</h3><div className="mt-2 flex flex-wrap gap-2"><select aria-label="Выбрать существующую задачу" value={taskToLink} onChange={(event)=>setTaskToLink(event.target.value)} className={`${inputClass} min-w-0 flex-1`}><option value="">Выберите задачу…</option>{(data.tasks??[]).filter((task)=>!task.tripId).map((task)=><option key={task.id} value={task.id}>{task.title}</option>)}</select><button type="button" disabled={!taskToLink||busy} onClick={()=>void linkTask()} className={buttonClass}>Привязать</button></div>{!(data.tasks??[]).some((task)=>!task.tripId) && <p className="mt-2 text-xs text-[var(--muted)]">Нет свободных задач. Новую можно создать рядом.</p>}</div></div><form onSubmit={(event)=>void createTask(event)} className="grid content-start gap-3 rounded-2xl bg-[var(--ivory)] p-4"><h3 className="font-serif text-xl">{editingTaskId?"Изменить задачу":"Новая задача"}</h3><input required maxLength={180} placeholder="Например, купить билеты" value={taskDraft.title} onChange={(event)=>setTaskDraft({...taskDraft,title:event.target.value})} className={inputClass}/><textarea maxLength={3000} placeholder="Описание" value={taskDraft.description} onChange={(event)=>setTaskDraft({...taskDraft,description:event.target.value})} className={`${inputClass} min-h-24`}/><label className="grid gap-1 text-sm">Срок<input type="date" value={taskDraft.dueDate} onChange={(event)=>setTaskDraft({...taskDraft,dueDate:event.target.value})} className={inputClass}/></label><label className="grid gap-1 text-sm">Напомнить<select aria-label="Срок напоминания задачи" value={taskDraft.reminderDaysBefore} onChange={(event)=>setTaskDraft({...taskDraft,reminderDaysBefore:event.target.value})} className={inputClass}><option value="0">В день срока</option><option value="1">За 1 день</option><option value="3">За 3 дня</option><option value="7">За 7 дней</option></select><span className="text-xs text-[var(--muted)]">Уведомления учитывают ваш часовой пояс и настройки задач.</span></label><label className="grid gap-1 text-sm">Приоритет<select value={taskDraft.priority} onChange={(event)=>setTaskDraft({...taskDraft,priority:event.target.value})} className={inputClass}><option value="low">Низкий</option><option value="normal">Обычный</option><option value="high">Высокий</option></select></label><label className="grid gap-1 text-sm">Ответственный<select value={taskDraft.assignee} onChange={(event)=>setTaskDraft({...taskDraft,assignee:event.target.value})} className={inputClass}><option value="both">Оба участника</option>{members.map((member)=><option key={member.user_id} value={member.user_id}>{member.user_id===currentUserId?"Я":member.display_name||"Партнёр"}</option>)}</select></label><div className="flex gap-2"><button disabled={busy} className={`${buttonClass} flex-1`}>{busy?"Сохраняем…":editingTaskId?"Сохранить задачу":"Создать задачу"}</button>{editingTaskId&&<button type="button" onClick={()=>{setEditingTaskId("");setTaskDraft({title:"",description:"",dueDate:"",priority:"normal",assignee:"both",reminderDaysBefore:"0"});}} className={secondaryClass}>Отмена</button>}</div></form></div>}
          {activeTab === "Маршрут" && <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]"><div className="grid content-start self-start gap-3">{!schedule.length&&<p className={ui.empty}>На этот день планов пока нет</p>}
          {schedule.map(({row:item,time})=>"bookingType" in item?<button type="button" className={ui.stop} key={item.id} onClick={()=>selectTab("Бронирования")}><time>{time}</time><span>{item.title}<small>{bookingLabels[item.bookingType]}</small></span>›</button>:<article key={item.id} className={ui.point}><input aria-label={`Завершить: ${item.title}`} type="checkbox" checked={item.completed} onChange={(event) => void updateItem("itinerary",item.id,{completed:event.target.checked})} className="mt-1 size-4 accent-[var(--forest)]"/><div className="min-w-0 flex-1"><p className="text-xs text-[var(--gold)]">{formatTripDate(item.tripDate)}{item.startsAt ? ` · ${String(item.startsAt).slice(0,5)}` : " · весь день"}</p><h3 className="font-medium">{item.title}</h3><p className="text-sm text-[var(--muted)]">{item.location || item.description}</p>{item.placeEntryId&&<span className="text-xs text-[var(--gold)]">Сохранённое место</span>}{item.url && <a className="text-xs text-[var(--forest)] underline" href={item.url} target="_blank" rel="noreferrer">Открыть ссылку</a>}</div><button disabled={(data.itinerary??[]).filter((entry)=>entry.tripId===selected.id&&entry.tripDate===item.tripDate).sort((a,b)=>(a.sortOrder??0)-(b.sortOrder??0))[0]?.id===item.id} aria-label={`Поднять ${item.title}`} type="button" onClick={()=>void moveItinerary(item,"up")} className="min-h-11 min-w-11 text-sm text-[var(--forest)] disabled:opacity-40">↑</button><button disabled={(data.itinerary??[]).filter((entry)=>entry.tripId===selected.id&&entry.tripDate===item.tripDate).sort((a,b)=>(a.sortOrder??0)-(b.sortOrder??0)).at(-1)?.id===item.id} aria-label={`Опустить ${item.title}`} type="button" onClick={()=>void moveItinerary(item,"down")} className="min-h-11 min-w-11 text-sm text-[var(--forest)] disabled:opacity-40">↓</button><button type="button" onClick={()=>editItinerary(item)} className="min-h-11 text-xs text-[var(--forest)] underline">Изменить</button><button aria-label={`Удалить ${item.title}`} type="button" onClick={()=>void removeTripItem("itinerary",item.id)} className="text-xs text-[var(--color-error)]">Удалить</button></article>)}</div><form onSubmit={(event) => void submitItem(event,"itinerary")} className="grid content-start gap-3 rounded-2xl bg-[var(--ivory)] p-4"><h3 className="font-serif text-xl">{editingItem?.type==="itinerary"?"Изменить точку маршрута":"Новая точка"}</h3><input required maxLength={180} placeholder="Название" value={itemDraft.title} onChange={(e)=>setItemDraft({...itemDraft,title:e.target.value})} className={inputClass}/><input aria-label="Дата точки маршрута" required type="date" min={selected.startsOn} max={selected.endsOn} value={itemDraft.tripDate} onChange={(e)=>setItemDraft({...itemDraft,tripDate:e.target.value})} className={inputClass}/><input type="time" value={itemDraft.startsAt} onChange={(e)=>setItemDraft({...itemDraft,startsAt:e.target.value})} className={inputClass}/><input maxLength={240} placeholder="Место" value={itemDraft.location} onChange={(e)=>setItemDraft({...itemDraft,location:e.target.value})} className={inputClass}/><select aria-label="Связать с сохранённым местом" value={itemDraft.placeEntryId} onChange={(e)=>setItemDraft({...itemDraft,placeEntryId:e.target.value})} className={inputClass}><option value="">Без сохранённого места</option>{places.map((place)=><option key={place.id} value={place.id}>{place.title}</option>)}</select><textarea maxLength={3000} placeholder="Заметка" value={itemDraft.description} onChange={(e)=>setItemDraft({...itemDraft,description:e.target.value})} className={inputClass}/><button disabled={busy} className={buttonClass}>{editingItem?.type==="itinerary"?"Сохранить маршрут":"Добавить маршрут"}</button></form></div>}
          {activeTab === "Бронирования" && <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]"><div className="grid content-start gap-3">{(data.bookings??[]).filter((item)=>item.tripId===selected.id).map((item)=><article key={item.id} className="min-w-0 rounded-xl border border-[var(--line)] px-3 py-2"><div className="flex min-w-0 flex-wrap items-start justify-between gap-3"><div className="min-w-0"><p className="text-xs uppercase tracking-wider text-[var(--gold)]">{bookingLabels[item.bookingType] ?? "Бронь"} · {item.status === "confirmed" ? "Подтверждено" : item.status === "cancelled" ? "Отменено" : item.status === "completed" ? "Завершено" : "Запланировано"}</p><h3 className="mt-1 break-words font-medium">{item.title}</h3>{item.startsAt && <p className="mt-1 text-sm text-[var(--muted)]">{displayTripInstant(item.startsAt)}{item.endsAt ? ` — ${displayTripInstant(item.endsAt)}` : ""}</p>}{(item.departure || item.arrival) && <p className="mt-1 text-sm text-[var(--muted)]">{item.departure || "Пункт отправления не указан"} → {item.arrival || "Пункт прибытия не указан"}</p>}{item.address && <p className="mt-1 break-words text-sm text-[var(--muted)]">{item.address}</p>}{item.reference && <p className="mt-1 text-xs text-[var(--muted)]">Номер брони · {item.reference}</p>}{item.url && <a href={item.url} target="_blank" rel="noopener noreferrer" className="mt-2 inline-block min-h-11 break-all text-sm text-[var(--forest)] underline">Открыть ссылку</a>}{item.comment && <p className="mt-1 whitespace-pre-wrap text-sm text-[var(--muted)]">{item.comment}</p>}</div>{item.amount && <strong className="shrink-0">{formatCurrencyAmount(item.amount,item.currency)}</strong>}</div><TripBookingAttachments bookingId={item.id}/><div className="mt-2 flex gap-3"><button type="button" onClick={()=>editBooking(item)} className="min-h-11 text-sm text-[var(--forest)] underline">Изменить</button><button type="button" onClick={()=>void removeTripItem("booking",item.id)} className="min-h-11 text-sm text-[var(--color-error)]">Удалить бронь</button></div></article>)}{!(data.bookings??[]).some((item)=>item.tripId===selected.id) && <p className="rounded-xl bg-[var(--ivory)] p-5 text-sm text-[var(--muted)]">Добавьте первую бронь и прикрепите к ней билеты или ваучеры.</p>}</div><form onSubmit={(event)=>void submitItem(event,"booking")} className="grid content-start gap-3 rounded-2xl bg-[var(--ivory)] p-4"><h3 className="font-serif text-xl">{editingItem?.type==="booking"?"Изменить бронь":"Добавить бронь"}</h3><label className="grid gap-1 text-sm">Тип<select value={itemDraft.bookingType} onChange={(event)=>setItemDraft({...itemDraft,bookingType:event.target.value})} className={inputClass}><option value="flight">Самолёт</option><option value="train">Поезд</option><option value="bus">Автобус</option><option value="lodging">Отель</option><option value="apartment">Апартаменты</option><option value="transfer">Трансфер</option><option value="car">Аренда автомобиля</option><option value="restaurant">Ресторан</option><option value="tour">Экскурсия</option><option value="other">Другое</option></select></label><input required maxLength={180} placeholder="Название" value={itemDraft.title} onChange={(event)=>setItemDraft({...itemDraft,title:event.target.value})} className={inputClass}/>{["flight","train","bus"].includes(itemDraft.bookingType) && <div className="grid gap-2"><input maxLength={240} placeholder="Откуда" value={itemDraft.departure} onChange={(event)=>setItemDraft({...itemDraft,departure:event.target.value})} className={inputClass}/><input maxLength={240} placeholder="Куда" value={itemDraft.arrival} onChange={(event)=>setItemDraft({...itemDraft,arrival:event.target.value})} className={inputClass}/></div>}<div className="grid grid-cols-1 gap-2 sm:grid-cols-2"><label className="grid gap-1 text-xs text-[var(--muted)]">{["lodging","apartment"].includes(itemDraft.bookingType)?"Заезд / начало":"Дата"}<input type="date" value={itemDraft.startsOn} onChange={(event)=>setItemDraft({...itemDraft,startsOn:event.target.value})} className={inputClass}/></label><label className="grid gap-1 text-xs text-[var(--muted)]">Время<input type="time" value={itemDraft.startsAt} onChange={(event)=>setItemDraft({...itemDraft,startsAt:event.target.value})} className={inputClass}/></label></div>{["lodging","apartment"].includes(itemDraft.bookingType) && <div className="grid grid-cols-1 gap-2 sm:grid-cols-2"><label className="grid gap-1 text-xs text-[var(--muted)]">Выезд<input type="date" min={itemDraft.startsOn} value={itemDraft.endsOn} onChange={(event)=>setItemDraft({...itemDraft,endsOn:event.target.value})} className={inputClass}/></label><label className="grid gap-1 text-xs text-[var(--muted)]">Время выезда<input type="time" value={itemDraft.endsAtTime} onChange={(event)=>setItemDraft({...itemDraft,endsAtTime:event.target.value})} className={inputClass}/></label></div>}{!["lodging","apartment"].includes(itemDraft.bookingType) && <div className="grid grid-cols-1 gap-2 sm:grid-cols-2"><label className="grid gap-1 text-xs text-[var(--muted)]">Дата окончания<input type="date" min={itemDraft.startsOn} value={itemDraft.endsOn} onChange={(event)=>setItemDraft({...itemDraft,endsOn:event.target.value})} className={inputClass}/></label><label className="grid gap-1 text-xs text-[var(--muted)]">Время окончания<input type="time" value={itemDraft.endsAtTime} onChange={(event)=>setItemDraft({...itemDraft,endsAtTime:event.target.value})} className={inputClass}/></label></div>}<input maxLength={500} placeholder="Адрес или место" value={itemDraft.address} onChange={(event)=>setItemDraft({...itemDraft,address:event.target.value})} className={inputClass}/><input maxLength={120} placeholder="Номер брони" value={itemDraft.reference} onChange={(event)=>setItemDraft({...itemDraft,reference:event.target.value})} className={inputClass}/><div className="grid grid-cols-1 gap-2 sm:grid-cols-2"><input placeholder="Стоимость" inputMode="decimal" value={itemDraft.amount} onChange={(event)=>setItemDraft({...itemDraft,amount:event.target.value})} className={inputClass}/><input aria-label="Валюта" maxLength={3} value={itemDraft.currency} onChange={(event)=>setItemDraft({...itemDraft,currency:event.target.value})} className={`${inputClass} uppercase`}/></div><label className="grid gap-1 text-sm">Статус<select value={itemDraft.bookingStatus} onChange={(event)=>setItemDraft({...itemDraft,bookingStatus:event.target.value})} className={inputClass}><option value="planned">Запланировано</option><option value="confirmed">Подтверждено</option><option value="cancelled">Отменено</option><option value="completed">Завершено</option></select></label><input type="url" maxLength={2048} placeholder="Ссылка на подтверждение" value={itemDraft.url} onChange={(event)=>setItemDraft({...itemDraft,url:event.target.value})} className={inputClass}/><textarea maxLength={3000} placeholder="Комментарий" value={itemDraft.comment} onChange={(event)=>setItemDraft({...itemDraft,comment:event.target.value})} className={`${inputClass} min-h-24`}/><button disabled={busy} className={buttonClass}>{busy?"Сохраняем…":editingItem?.type==="booking"?"Сохранить бронь":"Добавить бронь"}</button></form></div>}
          {activeTab === "Список вещей" && <div className="grid min-w-0 content-start gap-2">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-serif text-xl">{editingItem?.type === "packing" ? "Изменить вещь" : "Что взять с собой"}</h3>
              <span className="text-sm tabular-nums text-[var(--muted)]" aria-live="polite">
                Собрано {packing.filter(row => row.ready).length} из {packing.length}
              </span>
            </div>
            <form onSubmit={event => void submitItem(event, "packing")} className="grid min-w-0 gap-2">
              <div className="flex min-w-0 items-center gap-1">
                <input ref={packingInput} required maxLength={180} placeholder="Добавить вещь"
                  aria-label="Название вещи" enterKeyHint="done" readOnly={busy} value={itemDraft.title}
                  onChange={event => setItemDraft({...itemDraft, title: event.target.value})}
                  className={inputClass + " min-w-0 flex-1 text-base"}/>
                <button type="button" aria-expanded={packingDetails} aria-label="Количество, категория и участник"
                  onClick={() => setPackingDetails(!packingDetails)}
                  className="grid size-11 shrink-0 place-items-center rounded-xl text-[var(--forest)] hover:bg-[var(--ivory)]">
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
                    <path d="M3 7h3m5 0h10M3 17h10m5 0h3"/><circle cx="8.5" cy="7" r="2.5"/><circle cx="15.5" cy="17" r="2.5"/>
                  </svg>
                </button>
                <button disabled={busy || !itemDraft.title.trim()} className={buttonClass + " min-w-11 shrink-0 !px-3"}
                  aria-label={editingItem?.type === "packing" ? "Сохранить вещь" : "Добавить в список"}>
                  <span className="text-xl" aria-hidden="true">{editingItem?.type === "packing" ? "✓" : "+"}</span>
                </button>
              </div>
              {packingDetails && <div className="grid grid-cols-2 gap-2 rounded-xl bg-[var(--ivory)] p-2 text-sm sm:grid-cols-3">
                <label className="min-w-0">Количество
                  <input aria-label="Количество" required inputMode="decimal" value={itemDraft.quantity}
                    onChange={e => setItemDraft({...itemDraft,quantity:e.target.value})} className={inputClass}/>
                </label>
                <label className="min-w-0">Категория
                  <input maxLength={80} placeholder="Категория" value={itemDraft.category}
                    onChange={e => setItemDraft({...itemDraft,category:e.target.value})} className={inputClass}/>
                </label>
                <label className="col-span-2 min-w-0 sm:col-span-1">Кто берёт
                  <select value={itemDraft.assigneeId} onChange={e => setItemDraft({...itemDraft,assigneeId:e.target.value})} className={inputClass}>
                    <option value="both">Для пары</option>
                    {members.map(member => <option key={member.user_id} value={member.user_id}>{member.display_name || "Участник"}</option>)}
                  </select>
                </label>
              </div>}
              {editingItem?.type === "packing" && <div className="flex justify-between">
                <button type="button" className={secondaryClass} onClick={resetPacking}>Отмена</button>
                <button type="button" className="min-h-11 px-3 text-sm text-[var(--color-error)]" disabled={busy}
                  onClick={() => void removeTripItem("packing",editingItem.id)}>Удалить вещь</button>
              </div>}
            </form>
            {!packing.length && <p className="py-2 text-sm text-[var(--muted)]">Список вещей пока пуст. Добавьте то, что пригодится в дороге.</p>}
            <ul className="divide-y divide-[var(--line)]">
              {visibleBags.filter(item=>!remaining||!item.ready).map(item => {
                const quantity = Number(item.quantity);
                const person = members.find(member => member.user_id === item.assigneeId)?.display_name;
                const detail = item.category === "Прочее" ? "" : item.category;
                return <li key={item.id} className="flex min-h-12 items-center gap-1">
                  <label className="flex min-h-11 min-w-0 flex-1 items-center gap-1">
                    <span className="grid size-11 shrink-0 place-items-center">
                      <input type="checkbox" checked={item.ready} disabled={busy}
                        onChange={e => void updateItem("packing",item.id,{ready:e.target.checked})}
                        className="size-5 accent-[var(--forest)]"/>
                    </span>
                    <span className="min-w-0 flex-1 py-1 [overflow-wrap:anywhere]">
                      <span className={item.ready ? "text-[var(--muted)] line-through" : "font-medium"}>{item.title}</span>
                      {detail && <span className="block text-xs text-[var(--muted)]">{detail}</span>}
                    </span>
                    {quantity !== 1 && <span className="text-sm tabular-nums text-[var(--muted)]">× {quantity.toLocaleString("ru-RU")}</span>}
                  </label>
                  <button type="button" disabled={busy} onClick={() => editPacking(item)}
                    className="grid size-11 shrink-0 place-items-center rounded-xl text-[var(--forest)] hover:bg-[var(--ivory)]"
                    aria-label={"Изменить · " + item.title}>
                    <span className={ui.avatar}>{!item.assigneeId?"Оба":item.assigneeId===currentUserId?"Я":person?.slice(0,1)||"•"}</span>
                  </button>
                </li>;
              })}
            </ul>
          </div>}
          {activeTab === "Бюджет" && <div className="grid gap-4">{finance.error && <p role="alert" className="rounded-xl bg-[var(--ivory)] p-4 text-sm text-[var(--color-error)]">{finance.error}</p>}<form onSubmit={(event)=>void createBudgetExpense(event)} className="grid gap-2 rounded-2xl bg-[var(--ivory)] p-4 sm:grid-cols-2 lg:grid-cols-5"><input name="title" required maxLength={180} placeholder="Расход" className={inputClass}/><input name="amount" required inputMode="decimal" placeholder="Сумма" className={inputClass}/><input name="currency" required maxLength={3} defaultValue="RUB" className={inputClass}/><input name="category" required maxLength={80} placeholder="Категория" className={inputClass}/><button disabled={busy} className={buttonClass}>Добавить расход</button></form><form onSubmit={(event)=>void createTripBudget(event)} className="grid gap-2 rounded-2xl border border-[var(--line)] p-4 sm:grid-cols-2 lg:grid-cols-4"><input name="budgetName" required maxLength={120} placeholder="Название бюджета поездки" className={inputClass}/><input name="budgetAmount" required inputMode="decimal" placeholder="Плановая сумма" className={inputClass}/><input name="budgetCurrency" required maxLength={3} defaultValue="RUB" className={inputClass}/><input name="budgetCategory" maxLength={80} placeholder="Категория — необязательно" className={inputClass}/><button disabled={busy} className={buttonClass}>Добавить бюджет</button></form><div className="grid gap-3 md:grid-cols-2">{(finance.expenses??[]).map((expense)=><article key={expense.id} className="flex justify-between gap-3 rounded-xl border border-[var(--line)] px-3 py-2"><div><h3 className="font-medium">{expense.title}</h3><p className="text-xs text-[var(--muted)]">{expense.category} · {formatTripDate(expense.paidOn)}</p></div><strong className="whitespace-nowrap">{formatCurrencyAmount(expense.amount,expense.currency)}</strong></article>)}</div>{!(finance.expenses??[]).length && <p className="rounded-xl bg-[var(--ivory)] p-4 text-sm text-[var(--muted)]">Пока нет расходов по этой поездке.</p>}<div className="grid gap-3 md:grid-cols-2">{(finance.budgets??[]).map((budget)=><article key={budget.id} className="rounded-xl bg-[var(--forest)] p-4 text-white"><p className="text-xs text-[var(--color-accent-on-primary)]">ПЛАН БЮДЖЕТА</p><h3 className="mt-1 font-serif text-xl">{budget.name}</h3><p className="mt-2 text-sm">{formatCurrencyAmount(budget.usage?.spent ?? "0",budget.currency)} из {formatCurrencyAmount(budget.amount,budget.currency)}</p></article>)}</div>{!(finance.budgets??[]).length && <p className="rounded-xl bg-[var(--ivory)] p-4 text-sm text-[var(--muted)]">Бюджет поездки пока не задан.</p>}<p className="text-xs text-[var(--muted)]">Все суммы поездки ведутся в общем финансовом журнале и сохраняют собственную валюту.</p></div>}
          {activeTab === "Воспоминания" && <div className="grid gap-3"><p className="text-sm text-[var(--muted)]">Фото загружаются в существующее приватное хранилище и привязываются к альбому этой поездки.</p>{selected.albumId ? <CouplePhotos key={selected.albumId} initialAlbumId={selected.albumId} tripScoped/> : <p className="rounded-xl bg-[var(--ivory)] p-5 text-sm text-[var(--muted)]">Альбом создастся автоматически вместе с поездкой.</p>}</div>}
        </div>
        {selected.description&&<p className="whitespace-pre-wrap">{selected.description}</p>}
        <p className="text-sm text-[var(--muted)]">{[selected.country,...selected.cities].filter(Boolean).join(" · ")}</p>
        <details className={ui.manage}>
          <summary>Управление поездкой</summary>
          <div>
            <Link href="/space?tab=calendar">Перейти в календарь</Link>
            <button type="button" onClick={()=>{setEditingTripId(selected.id);setDraft({title:selected.title,country:selected.country,cities:selected.cities.join(", "),startsOn:selected.startsOn,endsOn:selected.endsOn,description:selected.description});setCreating(true)}}>Изменить поездку</button>
            {selected.status==="archived"?<button type="button" onClick={()=>void restoreTrip()}>Восстановить</button>:<button type="button" onClick={()=>void archiveTrip()}>В архив</button>}
            <button type="button" onClick={()=>void deleteTrip()} className="text-[var(--color-error)]">Удалить поездку</button>
          </div>
        </details>
      </article>}
    </>}
    {creating && <div role="dialog" aria-modal="true" aria-labelledby="trip-create-title" className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4"><form onSubmit={(event)=>void saveTrip(event)} className="max-h-[90dvh] w-full max-w-xl overflow-y-auto rounded-3xl bg-[var(--paper)] p-5 shadow-2xl"><div className="flex items-start justify-between"><div><p className="text-[10px] tracking-[0.2em] text-[var(--gold)]">{editingTripId?"ИЗМЕНЕНИЕ ПЛАНА":"НОВАЯ ГЛАВА"}</p><h2 id="trip-create-title" className="mt-2 font-serif text-2xl">{editingTripId?"Изменить путешествие":"Запланировать путешествие"}</h2></div><button type="button" onClick={()=>setCreating(false)} aria-label="Закрыть" className={secondaryClass}>×</button></div><div className="mt-4 grid gap-3 sm:grid-cols-2"><input required maxLength={160} placeholder="Название поездки" value={draft.title} onChange={(e)=>setDraft({...draft,title:e.target.value})} className={`${inputClass} sm:col-span-2`}/><input maxLength={100} placeholder="Страна" value={draft.country} onChange={(e)=>setDraft({...draft,country:e.target.value})} className={inputClass}/><input placeholder="Города через запятую" value={draft.cities} onChange={(e)=>setDraft({...draft,cities:e.target.value})} className={inputClass}/><label className="grid gap-1 text-xs text-[var(--muted)]">С<input type="date" required value={draft.startsOn} onChange={(e)=>setDraft({...draft,startsOn:e.target.value})} className={inputClass}/></label><label className="grid gap-1 text-xs text-[var(--muted)]">По<input type="date" required value={draft.endsOn} onChange={(e)=>setDraft({...draft,endsOn:e.target.value})} className={inputClass}/></label><textarea maxLength={5000} placeholder="Заметка о поездке" value={draft.description} onChange={(e)=>setDraft({...draft,description:e.target.value})} className={`${inputClass} min-h-24 sm:col-span-2`}/></div><button disabled={busy} data-button-variant="primary" className={`${buttonClass} mt-4 w-full`}>{busy?"Сохраняем…":editingTripId?"Сохранить путешествие":"Создать путешествие"}</button></form></div>}
  </section>;
}
