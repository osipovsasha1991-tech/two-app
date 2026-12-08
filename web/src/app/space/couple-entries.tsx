"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";

type EntryKind = "plan" | "memory" | "collection" | "note" | "goal" | "habit";
type Entry = {
  id: string;
  kind: EntryKind;
  title: string;
  description: string;
  url: string | null;
  startsAt: string | null;
  completedAt: string | null;
};

const labels: Record<EntryKind, string> = {
  plan: "план",
  memory: "воспоминание",
  collection: "идею",
  note: "заметку",
  goal: "цель",
  habit: "привычку",
};

export default function CoupleEntries({ kind, title, compact = false }: { kind: EntryKind; title: string; compact?: boolean }) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [url, setUrl] = useState("");
  const [startsAt, setStartsAt] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const response = await fetch(`/api/couples/entries?kind=${kind}`, { cache: "no-store" });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Не удалось загрузить записи.");
    setEntries(result.entries);
  }, [kind]);

  useEffect(() => {
    let active = true;
    void Promise.resolve().then(load).catch((error: unknown) => {
      if (active) setMessage(error instanceof Error ? error.message : "Не удалось загрузить записи.");
    });
    return () => { active = false; };
  }, [load]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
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
          startsAt: (kind === "plan" || kind === "memory") && startsAt ? new Date(startsAt).toISOString() : undefined,
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Не удалось сохранить запись.");
      setName("");
      setDescription("");
      setUrl("");
      setStartsAt("");
      await load();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Не удалось сохранить запись.");
    } finally {
      setBusy(false);
    }
  }

  async function toggle(entry: Entry) {
    setBusy(true);
    try {
      const response = await fetch("/api/couples/entries", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: entry.id,
          kind,
          title: entry.title,
          description: entry.description,
          url: entry.url,
          startsAt: entry.startsAt,
          completed: !entry.completedAt,
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Не удалось обновить запись.");
      await load();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Не удалось обновить запись.");
    } finally {
      setBusy(false);
    }
  }

  async function remove(entry: Entry) {
    setBusy(true);
    try {
      const response = await fetch(`/api/couples/entries?id=${encodeURIComponent(entry.id)}&kind=${kind}`, { method: "DELETE" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Не удалось удалить запись.");
      await load();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Не удалось удалить запись.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className={`rounded-2xl border border-[#e4dfd4] bg-white/70 p-5 ${compact ? "mt-5" : "mt-8"}`}>
      <p className="eyebrow">ВАШ ОБЩИЙ МИР</p>
      <h2 className="mt-2 text-xl">{title}</h2>
      <form onSubmit={submit} className="mt-4 grid gap-3">
        <label className="grid gap-1 text-sm">
          Название
          <input required maxLength={160} value={name} onChange={(event) => setName(event.target.value)} className="rounded-xl border border-[#d8d2c5] bg-[#fbfaf7] px-3 py-3" />
        </label>
        <label className="grid gap-1 text-sm">
          {kind === "note" ? "Текст заметки" : "Описание"}
          <textarea maxLength={10000} rows={compact ? 2 : 3} value={description} onChange={(event) => setDescription(event.target.value)} className="rounded-xl border border-[#d8d2c5] bg-[#fbfaf7] px-3 py-3" />
        </label>
        {(kind === "plan" || kind === "memory") && <label className="grid gap-1 text-sm">Дата и время<input type="datetime-local" value={startsAt} onChange={(event) => setStartsAt(event.target.value)} className="rounded-xl border border-[#d8d2c5] bg-[#fbfaf7] px-3 py-3" /></label>}
        {kind === "collection" && <label className="grid gap-1 text-sm">Ссылка, если есть<input type="url" maxLength={2048} value={url} onChange={(event) => setUrl(event.target.value)} className="rounded-xl border border-[#d8d2c5] bg-[#fbfaf7] px-3 py-3" /></label>}
        <button disabled={busy} className="rounded-xl bg-[#29483A] px-4 py-3 text-sm font-medium text-white disabled:opacity-60">Добавить {labels[kind]}</button>
      </form>
      {message && <p role="status" className="mt-3 text-sm text-[#8b3c30]">{message}</p>}
      <ul className="mt-5 grid gap-3">
        {entries.map((entry) => (
          <li key={entry.id} className="rounded-xl bg-[#f7f5ef] p-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h3 className={`font-medium text-[#263b32] ${entry.completedAt ? "line-through opacity-60" : ""}`}>{entry.title}</h3>
                {entry.description && <p className="mt-1 whitespace-pre-wrap text-sm text-[#77776f]">{entry.description}</p>}
                {entry.startsAt && <p className="mt-2 text-xs text-[#77776f]">{new Date(entry.startsAt).toLocaleString("ru-RU")}</p>}
                {entry.url && <a href={entry.url} target="_blank" rel="noreferrer" className="mt-2 inline-block break-all text-sm text-[#29483a] underline">Открыть ссылку</a>}
              </div>
              <div className="flex shrink-0 gap-2">
                {(kind === "plan" || kind === "goal" || kind === "habit") && <button type="button" disabled={busy} onClick={() => toggle(entry)} aria-label={entry.completedAt ? "Вернуть в активные" : "Отметить выполненным"} className="rounded-lg border border-[#d8d2c5] px-2 py-1 text-sm">{entry.completedAt ? "↶" : "✓"}</button>}
                <button type="button" disabled={busy} onClick={() => remove(entry)} aria-label="Удалить запись" className="rounded-lg border border-[#d8d2c5] px-2 py-1 text-sm">×</button>
              </div>
            </div>
          </li>
        ))}
        {entries.length === 0 && <li className="py-3 text-sm text-[#77776f]">Пока здесь пусто. Добавьте первую запись вместе.</li>}
      </ul>
    </section>
  );
}
