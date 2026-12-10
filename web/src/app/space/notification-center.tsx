"use client";

import { useCallback, useEffect, useState } from "react";
import AppDialog from "@/components/app-dialog";

type Settings = {
  eventsEnabled: boolean;
  birthdaysEnabled: boolean;
  anniversariesEnabled: boolean;
  travelEnabled: boolean;
  tasksEnabled: boolean;
};
type Notification = {
  id: string;
  kind: "event" | "birthday" | "anniversary" | "trip" | "task";
  title: string;
  body: string;
  calendar_event_id: string | null;
  entry_id: string | null;
  target_date: string | null;
  created_at: string;
  read_at: string | null;
};

const defaultSettings: Settings = { eventsEnabled: true, birthdaysEnabled: true, anniversariesEnabled: true, travelEnabled: true, tasksEnabled: true };
const settingLabels: Array<[keyof Settings, string]> = [
  ["eventsEnabled", "Ближайшие события"],
  ["birthdaysEnabled", "Дни рождения"],
  ["anniversariesEnabled", "Годовщины и памятные даты"],
  ["travelEnabled", "Путешествия"],
  ["tasksEnabled", "Запланированные дела"],
];

export default function NotificationCenter() {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<Notification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [settings, setSettings] = useState<Settings>(defaultSettings);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch("/api/notifications?limit=40", { cache: "no-store" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Не удалось загрузить уведомления.");
      setItems(result.notifications);
      setUnreadCount(result.unreadCount);
      setSettings(result.settings);
      setMessage("");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Не удалось загрузить уведомления.");
    } finally { setLoading(false); }
  }, []);

  // The fetch synchronizes the unread badge with server state; it is not derived from local props.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void load(); }, [load]);

  async function send(action: string, extra: Record<string, unknown> = {}) {
    const response = await fetch("/api/notifications", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, ...extra }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Не удалось сохранить уведомления.");
    return result;
  }

  async function markRead(id: string) {
    setBusy(true);
    try { await send("read", { id }); await load(); }
    catch (error) { setMessage(error instanceof Error ? error.message : "Не удалось отметить уведомление."); }
    finally { setBusy(false); }
  }

  async function markAllRead() {
    setBusy(true);
    try { await send("read-all"); await load(); }
    catch (error) { setMessage(error instanceof Error ? error.message : "Не удалось отметить уведомления."); }
    finally { setBusy(false); }
  }

  async function updateSetting(key: keyof Settings, value: boolean) {
    const next = { ...settings, [key]: value };
    setBusy(true);
    try {
      const result = await send("settings", { settings: next });
      setSettings(result.settings);
      await load();
    } catch (error) { setMessage(error instanceof Error ? error.message : "Не удалось сохранить настройку."); }
    finally { setBusy(false); }
  }

  function openTarget(item: Notification) {
    setOpen(false);
    if (item.entry_id) window.dispatchEvent(new CustomEvent("two:navigate", { detail: { tab: "collection", entryId: item.entry_id } }));
    else if (item.calendar_event_id || item.target_date) window.dispatchEvent(new CustomEvent("two:navigate", {
      detail: { tab: "calendar", eventId: item.calendar_event_id ?? undefined, eventDate: item.target_date ?? undefined },
    }));
  }

  return <>
    <button type="button" onClick={() => setOpen(true)} aria-label={unreadCount ? `Уведомления, непрочитанных: ${unreadCount}` : "Уведомления"}
      className="relative inline-flex min-h-11 min-w-11 items-center justify-center rounded-full border border-[var(--line)] bg-[var(--paper)] text-xl text-[var(--ink)] shadow-sm transition hover:border-[var(--gold)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--gold)]">
      <svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5 fill-none stroke-current" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M18 9a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9" /><path d="M10 21h4" /></svg>
      {unreadCount > 0 && <span aria-hidden="true" className="absolute -right-1 -top-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-[var(--forest)] px-1 text-[10px] font-semibold text-white">{unreadCount > 99 ? "99+" : unreadCount}</span>}
    </button>
    {open && <AppDialog title="Ваши уведомления" description="Важное о датах, путешествиях и общих делах." onClose={() => setOpen(false)}>
      <div className="grid max-h-[72dvh] gap-5 overflow-y-auto pr-1">
        <section aria-label="Настройки уведомлений" className="rounded-2xl bg-[var(--ivory)] p-4">
          <div className="flex items-center justify-between gap-3"><h3 className="font-serif text-lg">Напоминать о</h3><button type="button" disabled={busy || unreadCount === 0} onClick={() => void markAllRead()} className="text-xs text-[var(--forest)] underline disabled:opacity-50">Прочитать всё</button></div>
          <div className="mt-3 grid gap-2">{settingLabels.map(([key, label]) => <label key={key} className="flex min-h-10 items-center justify-between gap-3 text-sm text-[var(--ink)]"><span>{label}</span><input type="checkbox" checked={settings[key]} disabled={busy} onChange={(event) => void updateSetting(key, event.target.checked)} className="h-5 w-5 accent-[var(--forest)]" /></label>)}</div>
        </section>
        {message && <p role="status" className="text-sm text-[#8b3c30]">{message}</p>}
        {loading ? <p className="py-4 text-sm text-[var(--muted)]">Загружаем…</p> : items.length ? <ul className="grid gap-2" aria-label="Список уведомлений">
          {items.map((item) => <li key={item.id}>
            <article className={`rounded-2xl border p-4 ${item.read_at ? "border-[var(--line)] bg-[var(--paper)]" : "border-[var(--gold)]/50 bg-[var(--ivory)]"}`}>
              <button type="button" onClick={() => { if (!item.read_at) void markRead(item.id); openTarget(item); }} className="block w-full text-left">
                <span className="flex items-start gap-2"><span aria-hidden="true" className={`mt-1 h-2 w-2 shrink-0 rounded-full ${item.read_at ? "bg-transparent" : "bg-[var(--gold)]"}`} /><span className="min-w-0"><span className="block break-words text-sm font-medium text-[var(--ink)]">{item.title}</span><span className="mt-1 block text-xs text-[var(--muted)]">{item.body}{item.target_date ? ` · ${new Date(`${item.target_date}T00:00:00Z`).toLocaleDateString("ru-RU", { day: "numeric", month: "long", timeZone: "UTC" })}` : ""}</span></span></span>
              </button>
            </article>
          </li>)}
        </ul> : <div className="rounded-2xl border border-dashed border-[var(--line)] px-5 py-8 text-center"><p className="font-serif text-lg">Пока всё спокойно</p><p className="mt-2 text-sm text-[var(--muted)]">Ближайшие напоминания появятся здесь.</p></div>}
        <p className="text-xs leading-5 text-[var(--muted)]">Сейчас уведомления доступны внутри TWO. Фоновые push-уведомления пока не отправляются.</p>
      </div>
    </AppDialog>}
  </>;
}
