"use client";
import {useOfflineFetch} from "./offline-provider";

import { russianEntryNoun } from "@/lib/home-summary-core.mjs";

import { useEffect, useState } from "react";
import CoupleEntries, { type CollectionCategory } from "@/app/space/couple-entries";
import TripsWorkspace from "@/app/space/trips-workspace";
import FinanceWorkspace from "@/app/space/finance-workspace";
import { Shopping } from "./shopping";
import VehiclesPanel from "./vehicles-panel";

type EntryKind = "plan" | "memory" | "collection" | "note" | "goal" | "habit" | "trips" | "finance";
type Module = {
  id: string;
  title: string;
  description: string;
  kind: EntryKind;
  category?: CollectionCategory;
  icon: string;
};
type SummaryEntry = { id: string; kind: string; collectionCategory?: string | null };

const modules: Module[] = [
  {id:"plan",title:"В планах",description:"Что хочется сделать вместе",kind:"plan",icon:"M4 4h16v16H4z M8 12l3 3 6-7"},
  {id:"memory",title:"Воспоминания",description:"Истории вашей пары",kind:"memory",icon:"M3 4h18v16H3z M3 16l5-5 4 4 4-6 5 7"},
  {id:"custom",title:"Свои категории",description:"Подборки по вашим темам",kind:"collection",category:"custom",icon:"M4 4h6v6H4z M14 4h6v6h-6z M4 14h6v6H4z M17 14v6 M14 17h6"},
  {id:"other",title:"Разное",description:"Остальные записи",kind:"collection",category:"other",icon:"M3 5h7l2 3h9v12H3Z"},
  {id:"travel",title:"Идеи поездок",description:"Ранние записи о путешествиях",kind:"collection",category:"travel",icon:"M3 5l6-2 6 2 6-2v16l-6 2-6-2-6 2z M9 3v16 M15 5v16"},
  {id:"legacyGoal",title:"Архив целей",description:"Ранние записи о целях",kind:"collection",category:"goal",icon:"M12 2a10 10 0 1 0 0 20 10 10 0 1 0 0-20Z"},
  { id: "recipe", title: "Рецепты", description: "Вкусы, которые хочется разделить", kind: "collection", category: "recipe", icon: "M6 14a5 5 0 0 1 1-10 6 6 0 0 1 10 0 5 5 0 0 1 1 10v7H6z M6 17h12" },
  { id: "shopping", title: "Покупки", description: "Общие списки для повседневных дел", kind: "collection", category: "shopping", icon: "M3 7h18l-2 14H5z M8 10V6a4 4 0 0 1 8 0v4" },
  { id: "task", title: "Планы и задачи", description: "Договорённости, сроки и маленькие шаги", kind: "collection", category: "task", icon: "M5 3h14v18H5z M8 8l2 2 5-4 M8 15h8" },
  { id: "trips", title: "Путешествия", description: "Маршруты, брони, общий бюджет и воспоминания", kind: "trips", icon: "M4 7h16v13H4z M9 7V4h6v3 M8 7v13 M16 7v13" },
  { id: "finance", title: "Финансы", description: "Зарплата, долги, платежи и общий бюджет", kind: "finance", icon: "M20 8V5H5a2 2 0 0 0 0 4h16v11H5a2 2 0 0 1-2-2V7 M21 13h-6v3h6" },
  { id: "place", title: "Места", description: "Адреса, куда хочется прийти вдвоём", kind: "collection", category: "place", icon: "M20 10q0 5-8 12Q4 15 4 10a8 8 0 0 1 16 0 M15 10a3 3 0 1 1-6 0 3 3 0 1 1 6 0" },
  { id: "note", title: "Заметки", description: "Мысли и важные мелочи рядом", kind: "note", icon: "M5 3h14v13l-5 5H5z M14 21v-5h5 M8 8h8 M8 12h5" },
  { id: "link", title: "Ссылки", description: "Полезное и вдохновляющее в одном месте", kind: "collection", category: "link", icon: "M10 14a5 5 0 0 1 0-7l3-3a5 5 0 0 1 7 7l-2 2 M14 10a5 5 0 0 1 0 7l-3 3a5 5 0 0 1-7-7l2-2" },
  { id: "goal", title: "Цели", description: "Общие планы с видимым прогрессом", kind: "goal", icon: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0 M12 12h.1" },
  { id: "habit", title: "Привычки", description: "Небольшие ритуалы, которые сближают", kind: "habit", icon: "M20 8a9 9 0 1 0 1 7 M20 3v5h-5 M8 12l3 3 5-6" },
  { id: "date_idea", title: "Идеи для двоих", description: "Поводы устроить особенный вечер", kind: "collection", category: "date_idea", icon: "M12 21 4 13C-2 6 7 0 12 7c5-7 14-1 8 6z" },
  { id: "media", title: "Книги и медиа", description: "Что посмотреть, прочитать или послушать", kind: "collection", category: "media", icon: "M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14" },
];



const groups = [
  {title:"На каждый день",ids:["recipe","shopping","task","finance"]},
  {title:"Открывать вместе",ids:["trips","place","date_idea","plan","memory"]},
  {title:"Личное и общее",ids:["note","link","goal","habit","media","custom","other"]},
  {title:"Ранние записи",ids:["travel","legacyGoal"]},
];

function readRecent(key: string) {
  try {
    const ids: unknown = JSON.parse(sessionStorage.getItem(key) ?? "[]");
    return Array.isArray(ids) ? ids.filter((id): id is string => modules.some(item => item.id === id)).slice(0, 3) : [];
  } catch { return []; }
}

export default function CollectionWorkspace({
  onWishlist,
  vehicleTarget = null,
  focusEntryId,
  focusTripId,
  onFocused,
  currentUserId,
  members,
}: {
  focusEntryId?: string | null;
  onWishlist?:()=>void;
  vehicleTarget?: string | null;
  focusTripId?: string | null;
  onFocused?: () => void;
  currentUserId?: string;
  members: Array<{ user_id: string; display_name: string | null }>;
}) {
  const [query, setQuery] = useState("");
  const term = query.trim().toLocaleLowerCase("ru");
  const vehiclesMatch = "автомобили авто машина осаго каско техобслуживание то страховка".includes(term);
  const matches = modules.filter(item => (item.title + " " + item.description).toLocaleLowerCase("ru").includes(term));
  const recentKey = "two.collection.recent:" + currentUserId;
  const [recent, setRecent] = useState<string[]>(() => currentUserId ? readRecent(recentKey) : []);
  const fetch=useOfflineFetch();
  const [activeModule, setActiveModule] = useState<string | null>(null);
  const [summary, setSummary] = useState<SummaryEntry[]>([]);
  const [loadingSummary, setLoadingSummary] = useState(true);
  const [summaryError, setSummaryError] = useState("");
  const [summaryVersion, setSummaryVersion] = useState(0);

  useEffect(() => {
    const syncModule = () => {
      const params = new URLSearchParams(window.location.search);
      const moduleId = params.get("module");
      setActiveModule(modules.some((module) => module.id === moduleId) ? moduleId : null);
    };
    syncModule();
    window.addEventListener("popstate", syncModule);
    window.addEventListener("two:collection-link",syncModule);
    return () => {
      window.removeEventListener("popstate",syncModule);
      window.removeEventListener("two:collection-link",syncModule);
    };
  }, []);

  function navigateToModule(moduleId: string) {
    if (!modules.some((module) => module.id === moduleId)) return;
    const next = [moduleId, ...recent.filter(id => id !== moduleId)].slice(0, 3);
    setRecent(next);
    if (currentUserId) {
      try { sessionStorage.setItem(recentKey, JSON.stringify(next)); } catch { /* session storage is optional */ }
    }
    setActiveModule(moduleId);
    const params = new URLSearchParams(window.location.search);
    params.set("tab", "collection");
    params.set("module", moduleId);
    params.delete("entry");
    params.delete("trip");
    window.history.pushState({ ...(window.history.state ?? {}), twoTab: "collection", twoCollectionModule: moduleId }, "", `/space?${params.toString()}`);
  }

  function returnToCollection() {
    const state = window.history.state;
    if (state && typeof state === "object" && (state as Record<string, unknown>).twoCollectionModule === activeModule) {
      window.history.back();
      return;
    }
    onFocused?.();
    setActiveModule(null);
    setSummaryVersion((version) => version + 1);
    const params = new URLSearchParams(window.location.search);
    params.set("tab", "collection");
    params.delete("module");
    params.delete("entry");
    params.delete("trip");
    window.history.replaceState({ ...(state ?? {}), twoTab: "collection", twoCollectionModule: null }, "", `/space?${params.toString()}`);
  }

  useEffect(() => {
    let active = true;
    async function loadSummary() {
      setLoadingSummary(true);
      setSummaryError("");
      try {
        const kinds: EntryKind[] = ["collection", "note", "goal", "habit"];
        const responses = await Promise.all(kinds.map((kind) => fetch(`/api/couples/entries?kind=${kind}`, { cache: "no-store" })));
        const results = await Promise.all(responses.map(async (response) => {
          const result = await response.json();
          if (!response.ok) throw new Error(result.error || "Не удалось загрузить каталог.");
          return result.entries as SummaryEntry[];
        }));
        if (active) setSummary(results.flat());
      } catch (error) {
        if (active) setSummaryError(error instanceof Error ? error.message : "Не удалось загрузить каталог.");
      } finally {
        if (active) setLoadingSummary(false);
      }
    }
    void loadSummary();
    return () => { active = false; };
  }, [summaryVersion, fetch]);

  const focusedEntry = focusEntryId ? summary.find((item) => item.id === focusEntryId) : undefined;
  const focusedModule = focusedEntry
    ? focusedEntry.kind === "collection" && focusedEntry.collectionCategory === "travel"
      ? modules.find((item) => item.id === "trips")
      : modules.find((item) => item.kind === focusedEntry.kind && (item.kind !== "collection" || item.category === (focusedEntry.collectionCategory ?? "date_idea")))
    : focusTripId ? modules.find((item) => item.id === "trips") : undefined;
  const selected = modules.find((item) => item.id === (focusedModule?.id ?? activeModule)) ?? null;
  const handleFocused = () => {
    if (focusedModule) {
      setActiveModule(focusedModule.id);
      const params = new URLSearchParams(window.location.search);
      params.set("tab", "collection");
      params.set("module", focusedModule.id);
      params.delete("entry");
      window.history.replaceState({ ...(window.history.state ?? {}), twoTab: "collection", twoCollectionModule: null }, "", `/space?${params.toString()}`);
    }
    onFocused?.();
  };
  if (selected) {
    if (selected.id === "shopping") return <Shopping onBack={returnToCollection}/>;
    if (selected.kind === "trips") return <TripsWorkspace focusEntryId={focusEntryId} focusTripId={focusTripId} currentUserId={currentUserId} members={members} onBackToCollection={returnToCollection} />;
    if (selected.kind === "finance") return <FinanceWorkspace currentUserId={currentUserId} onBack={returnToCollection}/>;
    const count = summary.filter((entry) => entry.kind === selected.kind && (selected.kind !== "collection" || entry.collectionCategory === selected.category)).length;
    return <section className="collection-workspace two-module">
      <header className="two-bar">
        <button type="button" onClick={returnToCollection} aria-label="← Вся коллекция">‹</button>
        <h1>{selected.id==="task"?"Задачи":selected.title}</h1>
        <span aria-label={count+" "+russianEntryNoun(count)}>{count||""}</span>
      </header>
      <CoupleEntries key={selected.id} kind={selected.kind} title={selected.title} fixedCategory={selected.category} focusEntryId={focusEntryId} onFocused={handleFocused} currentUserId={currentUserId} members={members} />
    </section>;
  }

  return <section className="collection-workspace two-catalog">
    <header>
      <h1 className="mt-2 font-serif text-3xl text-[var(--ink)]">Дела</h1>
        <input type="search" aria-label="Поиск по разделам" placeholder="Поиск по разделам" className="mt-3 min-h-11 w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3" value={query} onChange={event => setQuery(event.target.value)} />
        {!matches.length && !vehiclesMatch && !("желания сюрпризы".includes(term)&&onWishlist) && <p role="status" className="mt-2">Раздел не найден. Попробуйте другое название.</p>}
      {summaryError && <p role="status" className="mt-3 text-sm text-[var(--muted)]">{summaryError}</p>}
    </header>
    {onWishlist&&"желания сюрпризы".includes(term)&&<button type="button" className="two-wishes" onClick={onWishlist}>
      <svg aria-hidden="true" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.55"><path d="M4 12h16v9H4zM2 7h20v5H2zM12 7v14M12 7C1 7 6-4 12 7c11 0 6-11 0 0Z"/></svg>
      <span>Желания<small>Идеи для подарков и личные сюрпризы</small></span><i aria-hidden="true">›</i>
    </button>}
    {!term && recent.length > 0 && <section className="two-recent" aria-label="Недавно открытые разделы">
      <h2 className="font-serif text-xl">Недавно открывали</h2>
      <div className="mt-2 flex flex-wrap gap-2">
        {recent.map(id => <button key={id} type="button" onClick={() => navigateToModule(id)}
          className="min-h-11 rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 text-sm text-[var(--forest)]">
          {modules.find(item => item.id === id)?.title}
        </button>)}
      </div>
    </section>}
    {groups.filter(group => (group === groups[0] && vehiclesMatch) || matches.some(item => group.ids.includes(item.id))).map(group => <section key={group.title} className={group===groups[0]?"two-daily":"two-group"}>
      <h2 className="mb-3 font-serif text-2xl">{group.title}</h2>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
      {matches.filter(item=>group.ids.includes(item.id)).sort((a,b)=>group.ids.indexOf(a.id)-group.ids.indexOf(b.id)).map((module) => {
        const count = module.kind==="memory" || module.kind==="plan" || loadingSummary || summaryError || module.id === "shopping" || module.kind === "trips" || module.kind === "finance" ? null : summary.filter((entry) => entry.kind === module.kind && (module.kind !== "collection" || entry.collectionCategory === module.category)).length;
        return <button key={module.id} type="button" aria-label={count === null ? module.title : `${module.title}, ${count} ${russianEntryNoun(count)}`} onClick={() => navigateToModule(module.id)} className="module-card group min-h-[60px] rounded-2xl border border-[var(--line)] bg-[var(--paper)] p-4 text-left shadow-sm transition hover:-translate-y-0.5 hover:border-[var(--gold)] hover:shadow-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--gold)]">
          <div className="flex items-start justify-between gap-4">
            <span aria-hidden="true" className="grid size-11 shrink-0 place-items-center rounded-full bg-[var(--ivory)] font-serif text-lg text-[var(--forest)]"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d={module.icon} /></svg></span>
            <span className="flex items-center gap-2 text-xs text-[var(--muted)]">
              {count !== null && count>0 && <span>{count}</span>}
              <span aria-hidden="true" className="text-xl">›</span>
            </span>
          </div>
          <h3 className="mt-3 font-serif text-lg text-[var(--ink)]">{module.id==="task"?"Задачи":module.title}</h3>
          <p className="module-card-description mt-1 text-sm leading-5 text-[var(--muted)]">{module.description}</p>
        </button>;
      })}
      </div>
    </section>)}
    {vehiclesMatch&&<VehiclesPanel hasCouple initialOpen={vehicleTarget !== null} focusId={vehicleTarget}/> }
  </section>;
}
