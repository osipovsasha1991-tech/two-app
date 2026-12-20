"use client";

import { useCallback, useEffect, useState } from "react";
import AppDialog from "@/components/app-dialog";
import { formatTripDate } from "@/lib/trip-date-core.mjs";
import { formatNotificationBody } from "@/lib/notification-core.mjs";
import { CALENDAR_DATA_UPDATED_EVENT } from "@/lib/calendar-refresh.mjs";
import { useNotificationDevice } from "./notification-device";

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
  vehicle_event_id?: string | null;
  entry_id: string | null;
  shopping_list_id?: string | null;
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
  const {open,setOpen,device,request,operation,sync,feedback} = useNotificationDevice();
  const permission=device.permission
    ? {granted:"Разрешено",denied:"Запрещено",default:"Не запрошено"}[device.permission]
    : "Не поддерживается";
  const connecting=operation==="restore"||operation==="enable"||operation==="disable";
  const [items, setItems] = useState<Notification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [settings, setSettings] = useState<Settings>(defaultSettings);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [details,setDetails]=useState(false);
  const [messages,setMessages]=useState<{enabled:boolean;sounds:boolean}|null>(null);
  const [testCode, setTestCode] = useState<number>();
  const [testResult,resultText]=useState("");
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
      setDetails(result.partnerDetails===true);
      if(result.messages)setMessages(result.messages);
      setMessage("");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Не удалось загрузить уведомления.");
    } finally { setLoading(false); }
  }, []);

  useEffect(()=>{
    if (!open) return;
    const timer=setTimeout(()=>void sync("check"),0);
    return ()=>clearTimeout(timer);
  },[open,sync]);

  // The fetch synchronizes the unread badge with server state; it is not derived from local props.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    const refresh = () => void load();
    window.addEventListener(CALENDAR_DATA_UPDATED_EVENT, refresh);
    return () => window.removeEventListener(CALENDAR_DATA_UPDATED_EVENT, refresh);
  }, [load]);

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
    resultText("Проверяем подключение…");
    setTestCode(undefined);
    try{
      const sub=await (await navigator.serviceWorker.getRegistration("/"))?.pushManager.getSubscription();
      if(!sub)return resultText("Нет подключения. Восстановите уведомления.");
      const test=await request({endpoint:sub.endpoint,action:"test"});
      if(!test.queued || !test.testId)return resultText("Не удалось поставить уведомление в очередь.");
      resultText("Уведомление в очереди.");
      for(let i=0;i<8;i++){
        await new Promise(resolve=>setTimeout(resolve,2500));
        const {report,registered}=await request({endpoint:sub.endpoint,action:"status",testId:test.testId});
        if(!registered)return resultText("Устройство отключено. Восстановите уведомления.");
        setTestCode(report?.status);
        if(report?.state==="accepted")return resultText("Служба уведомлений приняла запрос. Показ на устройстве не подтверждён.");
        if(report?.state==="failed")return resultText("Отправка остановлена.");
        if(report?.state==="retry")return resultText("Ошибка отправки. Запланирована повторная попытка.");
      }
      resultText("Уведомление в очереди. Ответ службы ещё не получен.");
    }catch{resultText("Не удалось подтвердить результат. Проверьте подключение и повторите позже.");}
    finally{setBusy(false);void sync("check");}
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

  function changeDevice(mode:"restore"|"enable"|"disable") {
    resultText("");
    setTestCode(undefined);
    void sync(mode);
  }

  function openTarget(item: Notification) {
    setOpen(false);
    if (item.shopping_list_id) {
      const state = { ...window.history.state, twoTab: "collection", twoScrollY: 0, twoProfileSettings: false };
      window.history.pushState(state, "", "/space?tab=collection&module=shopping&shopping=" + encodeURIComponent(item.shopping_list_id));
      window.dispatchEvent(new PopStateEvent("popstate", { state }));
      return;
    }
    if (item.entry_id) window.dispatchEvent(new CustomEvent("two:navigate", { detail: { tab: "collection", entryId: item.entry_id } }));
    else if (item.calendar_event_id || item.target_date) window.dispatchEvent(new CustomEvent("two:navigate", {
      detail: { tab: "calendar", eventId: item.calendar_event_id ?? item.vehicle_event_id ?? undefined, eventDate: item.target_date ?? undefined },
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
          <div className="mb-4 border-b border-[var(--line)] pb-3">
            <h3 className="font-serif text-base">Системные уведомления</h3>
            <section aria-label="Диагностика устройства" className="mt-2 grid min-w-0 gap-2 rounded-xl bg-[var(--paper)] p-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-1">
                <h4 className="font-serif text-lg">Это устройство</h4>
                {device.supported && device.permission!=="denied" &&
                  <button type="button" className="min-h-11 text-[var(--forest)] underline underline-offset-2"
                    disabled={busy || connecting} onClick={()=>changeDevice(device.subscribed?"disable":"enable")}>
                    {device.subscribed?"Отключить":"Включить уведомления"}
                  </button>}
              </div>
              {!device.supported ? <p>{device.ios&&!device.standalone
                ? "Добавьте TWO на экран «Домой» через меню «Поделиться» в Safari и откройте приложение оттуда."
                : "Этот браузер не поддерживает системные уведомления TWO."}</p>
                : device.permission==="denied" ? <p role="status">{device.iphone
                  ? "Разрешите уведомления для TWO в настройках iPhone"
                  : "Разрешите уведомления для TWO в настройках устройства или браузера."}</p>
                : <p className="text-[var(--muted)]">{device.registered ? "Устройство подключено. В уведомлениях нет личных подробностей."
                  : device.permission==="default" ? "Разрешение на уведомления ещё не запрошено."
                  : operation ? "Проверяем подключение…" : "Подключение не подтверждено."}</p>}
                {device.permission!=="denied" && device.supported && <button data-button-variant={device.registered ? "secondary" : "primary"} type="button" disabled={busy||connecting}
                  className={"inline-flex min-h-11 items-center justify-center gap-2 rounded-full px-3 "+(device.registered ? "border border-[var(--forest)] text-[var(--forest)]" : "bg-[var(--forest)] text-white")}
                onClick={()=>changeDevice("restore")}>
                <svg aria-hidden="true" className="size-4 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24">
                  <path d="M3 11a9 9 0 0 1 15-6l3 3m0-6v6h-6M21 13a9 9 0 0 1-15 6l-3-3m0 6v-6h6"/>
                </svg>
                {operation==="restore"?"Восстанавливаем уведомления…":"Восстановить уведомления"}
                </button>}
              {feedback && device.permission!=="denied" && !testResult && <p role="status">{feedback}</p>}
              {messages&&<>
                <button data-button-variant="primary" type="button" className="min-h-11 rounded-full bg-[var(--forest)] px-3 text-white disabled:opacity-60"
                  disabled={busy||connecting||!device.registered} onClick={()=>void testMessage()}>Отправить тестовое уведомление</button>
                <p className="text-[11px] text-[var(--muted)]">Проверка обходит тихие часы только на этом устройстве.</p>
              </>}
              {testResult&&<p role="status">{testResult}</p>}
              <details className="border-t border-[var(--line)]">
                <summary className="cursor-pointer py-3.5 text-[var(--forest)]">Расширенная диагностика</summary>
                <dl className="grid gap-1">
                  {Object.entries({
                    "Web Push":device.supported?"Поддерживается":"Недоступен",
                    "Запуск с экрана Домой":device.standalone?"Да":"Нет",
                    "Разрешение":permission,
                    "Service Worker":device.worker?"Активен":"Не активен",
                    "Подписка браузера":device.subscribed?"Есть":"Нет",
                    "Подписка сессии":device.registered?"Подтверждена":"Не подтверждена",
                    "Ключ VAPID":device.key,
                    "Сообщения":messages?.enabled?"Включены":"Выключены",
                  }).map(([name,value])=>
                    <div key={name} className="flex flex-wrap justify-between gap-1"><dt className="text-[var(--muted)]">{name}</dt><dd>{value}</dd></div>)}
                </dl>
                {device.report&&<p className="mt-2">За сутки · задач чата: {device.report.messages}, принято: {device.report.accepted}, остановлено: {device.report.stopped}</p>}
                {testCode&&<p>Ответ службы · HTTP {testCode}</p>}
              </details>
            </section>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-serif text-lg">Напоминать о</h3><button type="button" disabled={busy || unreadCount === 0} onClick={() => void markAllRead()} className="text-xs text-[var(--forest)] underline disabled:opacity-50">Прочитать всё</button></div>
          <label className="mt-3 flex min-h-11 items-center justify-between gap-3 text-sm">
            <span>Подробности напоминаний партнёра<small className="mt-1 block text-[var(--muted)]">Показывать название или имя и дату на экране блокировки всех моих устройств</small></span>
            <input type="checkbox" className="size-5 shrink-0" checked={details} disabled={busy || loading}
              onChange={async event=>{
                const enabled=event.target.checked;
                setBusy(true);
                try {await send("partner-details",{enabled});setDetails(enabled);setMessage("");}
                catch {setMessage("Не удалось сохранить настройку.");} finally {setBusy(false);}
              }}/>
          </label>
          <div className="mt-3 grid gap-2">{settingLabels.map(([key, label]) => <label key={key} className="flex min-h-10 items-center justify-between gap-3 text-sm text-[var(--ink)]"><span>{label}</span><input type="checkbox" checked={settings[key]} disabled={busy} onChange={(event) => void updateSetting(key, event.target.checked)} className="h-5 w-5 accent-[var(--forest)]" /></label>)}</div>
          <div className="mt-4 border-t border-[var(--line)] pt-3">
            <label className="flex min-h-10 items-center justify-between gap-3 text-sm text-[var(--ink)]"><span>Тихие часы</span><input type="checkbox" checked={Boolean(settings.quietHoursStart && settings.quietHoursEnd)} disabled={busy} onChange={(event) => void saveQuietHours(event.target.checked)} className="h-5 w-5 accent-[var(--forest)]" /></label>
            {settings.quietHoursStart && settings.quietHoursEnd && <div className="mt-2 grid grid-cols-2 gap-3 text-xs text-[var(--muted)]">
              <label className="grid gap-1">С <input type="time" value={settings.quietHoursStart} disabled={busy} onChange={(event) => void updateQuietTime("quietHoursStart", event.target.value)} className="min-h-10 rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 text-sm text-[var(--ink)]" /></label>
              <label className="grid gap-1">До <input type="time" value={settings.quietHoursEnd} disabled={busy} onChange={(event) => void updateQuietTime("quietHoursEnd", event.target.value)} className="min-h-10 rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 text-sm text-[var(--ink)]" /></label>
            </div>}
            <p className="mt-2 text-[11px] text-[var(--muted)]">Часовой пояс: {settings.timeZone}</p>
          </div>

          {messages&&<div className="mt-4 grid gap-2 border-t border-[var(--line)] pt-3 text-sm">
            <h3 className="font-serif text-lg">Сообщения</h3>
            <label className="flex min-h-11 items-center justify-between">Новые сообщения<input type="checkbox" className="size-5 accent-[var(--forest)]" checked={messages.enabled} disabled={busy} onChange={e=>void changeMessages({...messages,enabled:e.target.checked})}/></label>
            <label className="flex min-h-11 items-center justify-between">Звуки в приложении<input type="checkbox" className="size-5 accent-[var(--forest)]" checked={messages.sounds} disabled={busy} onChange={e=>void changeMessages({...messages,sounds:e.target.checked})}/></label>
            <p className="text-xs text-[var(--muted)]">Тихие часы действуют и для сообщений. Звук уведомлений и фокусирование управляются системой.</p>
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
