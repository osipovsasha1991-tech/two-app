"use client";

import { useCallback, useEffect, useState } from "react";
import AppDialog from "@/components/app-dialog";
import { formatTripDate } from "@/lib/trip-date-core.mjs";
import { formatNotificationBody } from "@/lib/notification-core.mjs";

type Settings = {
  eventsEnabled: boolean;
  birthdaysEnabled: boolean;
  anniversariesEnabled: boolean;
  travelEnabled: boolean;
  tasksEnabled: boolean;
  timeZone: string;
  quietHoursStart: string | null;
  quietHoursEnd: string | null;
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

const defaultSettings: Settings = { eventsEnabled: true, birthdaysEnabled: true, anniversariesEnabled: true, travelEnabled: true, tasksEnabled: true, timeZone: "UTC", quietHoursStart: null, quietHoursEnd: null };
type SettingToggle = "eventsEnabled" | "birthdaysEnabled" | "anniversariesEnabled" | "travelEnabled" | "tasksEnabled";
const settingLabels: Array<[SettingToggle, string]> = [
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
  const [messages,setMessages]=useState<{enabled:boolean;sounds:boolean}|null>(null);
  const [permission,setPermission]=useState("Не поддерживается");
  const [pushAvailable, setPushAvailable] = useState(false);
  const [pushEnabled, setPushEnabled] = useState(false);
  const [pushPublicKey, setPushPublicKey] = useState<string | null>(null);
  const [relativeNow, setRelativeNow] = useState(() => new Date());

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
      const response = await fetch("/api/notifications?limit=40", { cache: "no-store", headers: { "X-Two-Time-Zone": timeZone } });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Не удалось загрузить уведомления.");
      setItems(result.notifications);
      setUnreadCount(result.unreadCount);
      setSettings(result.settings);
      if(result.messages)setMessages(result.messages);
      setMessage("");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Не удалось загрузить уведомления.");
    } finally { setLoading(false); }
  }, []);

  const loadPushConfig = useCallback(async () => {
    if("Notification" in window)setPermission({granted:"Разрешено",denied:"Запрещено",default:"Не запрошено"}[Notification.permission]);
    try {
      const response = await fetch("/api/notifications/push-subscription", { cache: "no-store" });
      if (!response.ok) return;
      const config = await response.json();
      setPushAvailable(config.available === true);
      setPushPublicKey(typeof config.publicKey === "string" ? config.publicKey : null);
      if (config.available && "serviceWorker" in navigator && "PushManager" in window) {
        const registration = await navigator.serviceWorker.ready;
        setPushEnabled(Boolean(await registration.pushManager.getSubscription()));
      }
    } catch { setPushAvailable(false); }
  }, []);

  // The fetch synchronizes the unread badge with server state; it is not derived from local props.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void load(); void loadPushConfig(); }, [load, loadPushConfig]);

  useEffect(() => {
    const refresh = () => setRelativeNow(new Date());
    const timer = window.setInterval(refresh, 60_000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);

  async function send(action: string, extra: Record<string, unknown> = {}) {
    const response = await fetch("/api/notifications", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, ...extra }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Не удалось сохранить уведомления.");
    return result;
  }

  async function changeMessages(next:{enabled:boolean;sounds:boolean}){
    setBusy(true);
    try{
      await send("messages",next);
      setMessages(next);setMessage("");

    }catch{setMessage("Не удалось сохранить настройки сообщений.");}
    finally{setBusy(false);}
  }
  async function testMessage(){
    setBusy(true);
    try{
      const response=await fetch("/api/notifications/push-subscription",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"test"})});
      setMessage(response.ok&&(await response.json()).queued?"Проверка в очереди. Дождитесь системного уведомления.":"Проверка недоступна. Проверьте подписку или попробуйте позже.");
    }catch{setMessage("Не удалось поставить проверку в очередь.");}
    finally{setBusy(false);}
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

  async function updateSetting(key: SettingToggle, value: boolean) {
    const next = { ...settings, [key]: value };
    setBusy(true);
    try {
      const result = await send("settings", { settings: next });
      setSettings(result.settings);
      if(result.messages)setMessages(result.messages);
      await load();
    } catch (error) { setMessage(error instanceof Error ? error.message : "Не удалось сохранить настройку."); }
    finally { setBusy(false); }
  }

  async function saveQuietHours(enabled: boolean) {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || settings.timeZone;
    const next = { ...settings, timeZone: zone, quietHoursStart: enabled ? settings.quietHoursStart ?? "22:00" : null, quietHoursEnd: enabled ? settings.quietHoursEnd ?? "08:00" : null };
    setBusy(true);
    try {
      const result = await send("settings", { settings: next });
      setSettings(result.settings);
      if(result.messages)setMessages(result.messages);
      setMessage("");
    } catch (error) { setMessage(error instanceof Error ? error.message : "Не удалось сохранить тихие часы."); }
    finally { setBusy(false); }
  }

  async function updateQuietTime(field: "quietHoursStart" | "quietHoursEnd", value: string) {
    const next = { ...settings, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || settings.timeZone, [field]: value };
    if (!next.quietHoursStart || !next.quietHoursEnd || next.quietHoursStart === next.quietHoursEnd) {
      setMessage("Начало и конец тихих часов должны отличаться.");
      return;
    }
    setBusy(true);
    try {
      const result = await send("settings", { settings: next });
      setSettings(result.settings);
      if(result.messages)setMessages(result.messages);
      setMessage("");
    } catch (error) { setMessage(error instanceof Error ? error.message : "Не удалось сохранить тихие часы."); }
    finally { setBusy(false); }
  }

  async function togglePush() {
    if (!pushAvailable || !pushPublicKey) return;
    const isIos = /iphone|ipad|ipod/iu.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    const standalone = window.matchMedia("(display-mode: standalone)").matches || ("standalone" in navigator && Boolean((navigator as Navigator & { standalone?: boolean }).standalone));
    if (isIos && !standalone) {
      setMessage("На iPhone сначала добавьте TWO на экран Домой и откройте установленное приложение.");
      return;
    }
    if (!("Notification" in window) || !("serviceWorker" in navigator) || !("PushManager" in window)) {
      setMessage("Этот браузер не поддерживает системные уведомления TWO.");
      return;
    }
    setBusy(true);
    try {
      if (pushEnabled) {
        const registration = await navigator.serviceWorker.ready;
        const existing = await registration.pushManager.getSubscription();
        if (!existing) { setPushEnabled(false); return; }
        const removed = await fetch("/api/notifications/push-subscription", {
          method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ endpoint: existing.endpoint }),
        });
        if (!removed.ok) throw new Error("Не удалось выключить уведомления на сервере.");
        await existing.unsubscribe();
        setPushEnabled(false);
        setMessage("Системные уведомления отключены для этого устройства.");
        return;
      }
      // This call is made directly from the user's button action, before any permission-related await.
      const permissionRequest = Notification.requestPermission();
      const permission = await permissionRequest;
      setPermission({granted:"Разрешено",denied:"Запрещено",default:"Не запрошено"}[permission]);
      if (permission !== "granted") {
        setMessage("Разрешение на системные уведомления не выдано.");
        return;
      }
      const registration = await navigator.serviceWorker.ready;
      const existing = await registration.pushManager.getSubscription();
      const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
      if (timeZone !== settings.timeZone) {
        const next = { ...settings, timeZone };
        const saved = await send("settings", { settings: next });
        setSettings(saved.settings);
      }
      const applicationServerKey = Uint8Array.from(atob(pushPublicKey.replace(/-/gu, "+").replace(/_/gu, "/") + "=".repeat((4 - pushPublicKey.length % 4) % 4)), (character) => character.charCodeAt(0));
      const subscription = existing ?? await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey });
      const response = await fetch("/api/notifications/push-subscription", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ subscription: subscription.toJSON() }),
      });
      if (!response.ok) {
        await subscription.unsubscribe();
        throw new Error("Не удалось сохранить подписку на этом устройстве.");
      }
      setPushEnabled(true);
      setMessage("Системные уведомления включены на этом устройстве.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Не удалось настроить системные уведомления.");
    } finally { setBusy(false); }
  }

  function openTarget(item: Notification) {
    setOpen(false);
    if (item.entry_id) window.dispatchEvent(new CustomEvent("two:navigate", { detail: { tab: "collection", entryId: item.entry_id } }));
    else if (item.calendar_event_id || item.target_date) window.dispatchEvent(new CustomEvent("two:navigate", {
      detail: { tab: "calendar", eventId: item.calendar_event_id ?? undefined, eventDate: item.target_date ?? undefined },
    }));
  }

  return <>
    <button type="button" onClick={() => { setOpen(true); void load(); }} aria-label={unreadCount ? `Уведомления, непрочитанных: ${unreadCount}` : "Уведомления"}
      className="relative inline-flex min-h-11 min-w-11 items-center justify-center rounded-full border border-[var(--line)] bg-[var(--paper)] text-xl text-[var(--ink)] shadow-sm transition hover:border-[var(--gold)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--gold)]">
      <svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5 fill-none stroke-current" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M18 9a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9" /><path d="M10 21h4" /></svg>
      {unreadCount > 0 && <span aria-hidden="true" className="absolute -right-1 -top-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-[var(--forest)] px-1 text-[10px] font-semibold text-white">{unreadCount > 99 ? "99+" : unreadCount}</span>}
    </button>
    {open && <AppDialog title="Ваши уведомления" description="Важное о датах, путешествиях и общих делах." onClose={() => setOpen(false)} stickyHeader showCloseButton closeButtonLabel="Закрыть уведомления">
      <div className="grid gap-4 pr-1">
        <section aria-label="Настройки уведомлений" className="rounded-2xl bg-[var(--ivory)] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-serif text-lg">Напоминать о</h3><button type="button" disabled={busy || unreadCount === 0} onClick={() => void markAllRead()} className="text-xs text-[var(--forest)] underline disabled:opacity-50">Прочитать всё</button></div>
          <div className="mt-3 grid gap-2">{settingLabels.map(([key, label]) => <label key={key} className="flex min-h-10 items-center justify-between gap-3 text-sm text-[var(--ink)]"><span>{label}</span><input type="checkbox" checked={settings[key]} disabled={busy} onChange={(event) => void updateSetting(key, event.target.checked)} className="h-5 w-5 accent-[var(--forest)]" /></label>)}</div>
          <div className="mt-4 border-t border-[var(--line)] pt-3">
            <label className="flex min-h-10 items-center justify-between gap-3 text-sm text-[var(--ink)]"><span>Тихие часы</span><input type="checkbox" checked={Boolean(settings.quietHoursStart && settings.quietHoursEnd)} disabled={busy} onChange={(event) => void saveQuietHours(event.target.checked)} className="h-5 w-5 accent-[var(--forest)]" /></label>
            {settings.quietHoursStart && settings.quietHoursEnd && <div className="mt-2 grid grid-cols-2 gap-3 text-xs text-[var(--muted)]">
              <label className="grid gap-1">С <input type="time" value={settings.quietHoursStart} disabled={busy} onChange={(event) => void updateQuietTime("quietHoursStart", event.target.value)} className="min-h-10 rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 text-sm text-[var(--ink)]" /></label>
              <label className="grid gap-1">До <input type="time" value={settings.quietHoursEnd} disabled={busy} onChange={(event) => void updateQuietTime("quietHoursEnd", event.target.value)} className="min-h-10 rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 text-sm text-[var(--ink)]" /></label>
            </div>}
            <p className="mt-2 text-[11px] text-[var(--muted)]">Часовой пояс: {settings.timeZone}</p>
          </div>
          <div className="mt-4 border-t border-[var(--line)] pt-3">
            <div className="flex items-center justify-between gap-3"><div><h3 className="font-serif text-base">Системные уведомления</h3><p className="mt-1 text-xs text-[var(--muted)]">Только нейтральное напоминание без подробностей.</p></div>
              <button type="button" data-button-variant="primary" disabled={busy || !pushAvailable} onClick={() => void togglePush()} className="min-h-10 shrink-0 rounded-full bg-[var(--forest)] px-4 text-xs font-medium text-white transition hover:opacity-90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--gold)] disabled:opacity-50">{pushEnabled ? "Отключить" : "Включить"}</button></div>
            {!pushAvailable && <p className="mt-2 text-xs text-[var(--muted)]">Системные уведомления пока не настроены на сервере.</p>}
            {pushEnabled && <p className="mt-2 text-xs text-[var(--muted)]">Подписка активна на этом устройстве.</p>}
          </div>
          {messages&&<div className="mt-4 grid gap-2 border-t border-[var(--line)] pt-3 text-sm">
            <h3 className="font-serif text-lg">Сообщения</h3>
            <label className="flex min-h-11 items-center justify-between">Новые сообщения<input type="checkbox" className="size-5 accent-[var(--forest)]" checked={messages.enabled} disabled={busy} onChange={e=>void changeMessages({...messages,enabled:e.target.checked})}/></label>
            <label className="flex min-h-11 items-center justify-between">Звуки в приложении<input type="checkbox" className="size-5 accent-[var(--forest)]" checked={messages.sounds} disabled={busy} onChange={e=>void changeMessages({...messages,sounds:e.target.checked})}/></label>
            <p className="text-xs text-[var(--muted)]">Системное разрешение · {permission}. На iPhone откройте TWO в Safari, выберите «Поделиться» → «На экран Домой» и включите уведомления в установленном приложении. Тихие часы выше действуют и для сообщений. Звук уведомлений и фокусирование управляются системой.</p>
            <button type="button" data-button-variant="primary" className="min-h-11 rounded-full bg-[var(--forest)] px-4 text-white" disabled={busy||!pushEnabled} onClick={()=>void testMessage()}>Проверить уведомления</button>
          </div>}
        </section>
        {message && <p role="status" className="text-sm text-[var(--color-error)]">{message}</p>}
        <section aria-label="Уведомления" className="grid gap-3 border-t border-[var(--line)] pt-4">
        <h3 className="font-serif text-lg">Последние уведомления</h3>
        {loading ? <p className="py-4 text-sm text-[var(--muted)]">Загружаем…</p> : items.length ? <ul className="grid gap-2" aria-label="Список уведомлений">
          {items.map((item) => <li key={item.id}>
            <article className={`rounded-2xl border p-4 ${item.read_at ? "border-[var(--line)] bg-[var(--paper)]" : "border-[var(--gold)]/50 bg-[var(--ivory)]"}`}>
              <button type="button" onClick={() => { if (!item.read_at) void markRead(item.id); openTarget(item); }} className="block w-full text-left">
                <span className="flex items-start gap-2"><span aria-hidden="true" className={`mt-1 h-2 w-2 shrink-0 rounded-full ${item.read_at ? "bg-transparent" : "bg-[var(--gold)]"}`} /><span className="min-w-0"><span className="block break-words text-sm font-medium text-[var(--ink)]">{item.title}</span><span className="mt-1 block text-xs text-[var(--muted)]">{formatNotificationBody(item.body, item.target_date, settings.timeZone, relativeNow)}{item.target_date ? ` · ${formatTripDate(item.target_date, "short")}` : ""}</span></span></span>
              </button>
            </article>
          </li>)}
        </ul> : <div className="rounded-2xl border border-dashed border-[var(--line)] px-5 py-8 text-center"><p className="font-serif text-lg">Пока всё спокойно</p><p className="mt-2 text-sm text-[var(--muted)]">Ближайшие напоминания появятся здесь.</p></div>}
        </section>
        <p className="text-xs leading-5 text-[var(--muted)]">Системные уведомления отправляются только после вашего согласия и содержат нейтральный текст без личных подробностей. Доступность зависит от настроек сервера и браузера.</p>
      </div>
    </AppDialog>}
  </>;
}
