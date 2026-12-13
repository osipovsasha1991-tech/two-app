"use client";

import { useEffect, useState } from "react";
import CoupleEntries, { type CollectionCategory } from "@/app/space/couple-entries";
import TripsWorkspace from "@/app/space/trips-workspace";
import FinanceWorkspace from "@/app/space/finance-workspace";

type EntryKind = "collection" | "note" | "goal" | "habit" | "trips" | "finance";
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
  { id: "recipe", title: "Рецепты", description: "Вкусы, которые хочется разделить", kind: "collection", category: "recipe", icon: "Р" },
  { id: "shopping", title: "Покупки", description: "Общие списки для повседневных дел", kind: "collection", category: "shopping", icon: "П" },
  { id: "task", title: "Планы и задачи", description: "Договорённости, сроки и маленькие шаги", kind: "collection", category: "task", icon: "З" },
  { id: "trips", title: "Путешествия", description: "Маршруты, брони, общий бюджет и воспоминания", kind: "trips", icon: "ПУ" },
  { id: "finance", title: "Финансы", description: "Расходы, справедливые доли и бюджеты пары", kind: "finance", icon: "₽" },
  { id: "place", title: "Места", description: "Адреса, куда хочется прийти вдвоём", kind: "collection", category: "place", icon: "М" },
  { id: "note", title: "Заметки", description: "Мысли и важные мелочи рядом", kind: "note", icon: "ЗА" },
  { id: "link", title: "Ссылки", description: "Полезное и вдохновляющее в одном месте", kind: "collection", category: "link", icon: "↗" },
  { id: "goal", title: "Цели", description: "Общие планы с видимым прогрессом", kind: "goal", icon: "Ц" },
  { id: "habit", title: "Привычки", description: "Небольшие ритуалы, которые сближают", kind: "habit", icon: "·" },
  { id: "date_idea", title: "Идеи для двоих", description: "Поводы устроить особенный вечер", kind: "collection", category: "date_idea", icon: "♡" },
  { id: "media", title: "Книги и медиа", description: "Что посмотреть, прочитать или послушать", kind: "collection", category: "media", icon: "К" },
];

const kindPlural = (count: number) => count === 1 ? "запись" : count > 1 && count < 5 ? "записи" : "записей";

export default function CollectionWorkspace({
  focusEntryId,
  focusTripId,
  onFocused,
  currentUserId,
  members,
}: {
  focusEntryId?: string | null;
  focusTripId?: string | null;
  onFocused?: () => void;
  currentUserId?: string;
  members: Array<{ user_id: string; display_name: string | null }>;
}) {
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
    return () => window.removeEventListener("popstate", syncModule);
  }, []);

  function navigateToModule(moduleId: string) {
    if (!modules.some((module) => module.id === moduleId)) return;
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
  }, [summaryVersion]);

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
    if (selected.kind === "trips") return <TripsWorkspace focusEntryId={focusEntryId} focusTripId={focusTripId} currentUserId={currentUserId} members={members} onBackToCollection={returnToCollection} />;
    if (selected.kind === "finance") return <section className="collection-workspace mt-8 grid gap-5"><button type="button" onClick={returnToCollection} className="min-h-11 w-fit rounded-full border border-[var(--line)] bg-[var(--paper)] px-4 py-2 text-sm text-[var(--forest)]">← Вся коллекция</button><FinanceWorkspace currentUserId={currentUserId} /></section>;
    const count = summary.filter((entry) => entry.kind === selected.kind && (selected.kind !== "collection" || entry.collectionCategory === selected.category)).length;
    return <section className="collection-workspace mt-8 grid gap-5">
      <button type="button" onClick={returnToCollection} className="min-h-11 w-fit rounded-full border border-[var(--line)] bg-[var(--paper)] px-4 py-2 text-sm text-[var(--forest)]">← Вся коллекция</button>
      <header className="rounded-[1.75rem] border border-[var(--line)] bg-[var(--paper)] p-5 shadow-sm sm:p-7">
        <p className="text-[10px] font-semibold tracking-[0.22em] text-[var(--gold)]">ОБЩИЙ МИР · {count} {kindPlural(count)}</p>
        <h1 className="mt-2 font-serif text-3xl text-[var(--ink)]">{selected.title}</h1>
        <p className="mt-2 max-w-xl text-sm text-[var(--muted)]">{selected.description}</p>
      </header>
      <CoupleEntries key={selected.id} kind={selected.kind} title={selected.title} fixedCategory={selected.category} focusEntryId={focusEntryId} onFocused={handleFocused} currentUserId={currentUserId} members={members} />
    </section>;
  }

  return <section className="collection-workspace mt-8 grid gap-5">
    <header className="rounded-[1.75rem] border border-[var(--line)] bg-[var(--paper)] p-5 shadow-sm sm:p-7">
      <p className="text-[10px] font-semibold tracking-[0.22em] text-[var(--gold)]">ВАШ ОБЩИЙ МИР</p>
      <h1 className="mt-2 font-serif text-3xl text-[var(--ink)]">Коллекция</h1>
      <p className="mt-2 max-w-2xl text-sm text-[var(--muted)]">Идеи, привычки и планы собраны по своим местам — выберите, с чего начнёте сегодня.</p>
      {summaryError && <p role="status" className="mt-3 text-sm text-[var(--muted)]">{summaryError}</p>}
    </header>
    <div className="grid grid-cols-1 gap-3 min-[440px]:grid-cols-2 xl:grid-cols-3">
      {modules.map((module) => {
        const count = module.kind === "trips" || module.kind === "finance" ? null : summary.filter((entry) => entry.kind === module.kind && (module.kind !== "collection" || entry.collectionCategory === module.category)).length;
        return <button key={module.id} type="button" aria-label={count === null ? module.title : `${module.title}, ${count} ${kindPlural(count)}`} onClick={() => navigateToModule(module.id)} className="module-card group min-h-32 rounded-[1.5rem] border border-[var(--line)] bg-[var(--paper)] p-4 text-left shadow-sm transition hover:-translate-y-0.5 hover:border-[var(--gold)] hover:shadow-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--gold)]">
          <div className="flex items-start justify-between gap-4">
            <span aria-hidden="true" className="grid size-11 shrink-0 place-items-center rounded-full bg-[var(--ivory)] font-serif text-lg text-[var(--forest)]">{module.icon}</span>
            <span className="rounded-full bg-[var(--ivory)] px-3 py-1 text-xs text-[var(--muted)]">{count === null ? "открыть" : loadingSummary ? "…" : `${count} ${kindPlural(count)}`}</span>
          </div>
          <h2 className="mt-3 font-serif text-lg text-[var(--ink)]">{module.title}</h2>
          <p className="module-card-description mt-1 text-sm leading-5 text-[var(--muted)]">{module.description}</p>
        </button>;
      })}
    </div>
  </section>;
}
