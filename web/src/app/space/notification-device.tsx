"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useUpdateBlocker } from "../pwa-activity";

const url = "/api/notifications/push-subscription";
// Device preferences are independent of session, account, app release and SW cache.
const dismissedKey = "two.notificationHint.dismissed";
const disabledKey = "two.notifications.disabled";
function preference(key: string) {
  try { return localStorage.getItem(key) === "1"; } catch { return false; }
}
function remember(key: string, value: boolean) {
  try {
    if (value) localStorage.setItem(key, "1");
    else localStorage.removeItem(key);
  } catch { /* Storage may be blocked. Keep the current in-memory choice. */ }
}

function environment() {
  const iphone = /iphone/i.test(navigator.userAgent);
  const ios = iphone || /ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const standalone = matchMedia("(display-mode: standalone)").matches || Boolean((navigator as Navigator & {standalone?:boolean}).standalone);
  const supported = window.isSecureContext && !!navigator.serviceWorker && !!window.PushManager &&
    typeof window.Notification?.requestPermission === "function" && (!ios || standalone);
  return { iphone, ios, standalone, supported, permission: supported ? Notification.permission : null };
}

function keyBytes(key: string) {
  return Uint8Array.from(atob(key.replace(/-/gu,"+").replace(/_/gu,"/")+"=".repeat((4-key.length%4)%4)),c=>c.charCodeAt(0));
}
function sameKey(subscription: PushSubscription, key: string) {
  const raw = subscription.options?.applicationServerKey;
  if (!raw) return null;
  const actual = new Uint8Array(raw), expected = keyBytes(key);
  return actual.length === expected.length && actual.every((v,i)=>v===expected[i]);
}

type Report = {messages:number; accepted:number; stopped:number; state?:string; status?:number};
type Result = {registered?:boolean; queued?:boolean; testId?:string; report?:Report; ok?:boolean};
type Config = {available:boolean; keysMatch:boolean; publicKey:string | null; messagesAvailable:boolean};
type Mode = "check" | "auto" | "enable" | "restore" | "disable";
type Device = ReturnType<typeof environment> & {
  worker:boolean; subscribed:boolean; registered:boolean; key:string; report?:Report; messagesAvailable:boolean;
};
const initial: Device = {
  supported:false, standalone:false, iphone:false, ios:false, permission:null, worker:false,
  subscribed:false, registered:false, key:"Не проверен", messagesAvailable:false,
};
const failed = "Не удалось восстановить уведомления. Попробуйте ещё раз";
const restored = "Подключение уведомлений восстановлено. Отправьте тестовое уведомление, чтобы проверить доставку";

function useDevice(account: string) {
  const [device, setDevice] = useState(initial);
  const [operation, setOperation] = useState<Mode | null>(null);
  useUpdateBlocker(operation !== null);
  const [feedback, setFeedback] = useState("");
  const [dismissed, setDismissed] = useState(()=>preference(dismissedKey));
  const [open, setOpen] = useState(false);
  const disabled = useRef(false);
  const pending = useRef<AbortController | null>(null);
  const refreshAfterSync = useRef<(() => void) | null>(null);
  const configCache = useRef<{until:number; config:Config} | null>(null);
  const lastCheck = useRef(0);

  const request = useCallback(async (body:object, method="POST", signal?:AbortSignal):Promise<Result> => {
    if (!account) throw Error("session");
    const response = await fetch(url, {
      method, headers:{"Content-Type":"application/json","x-two-account":account},
      body:JSON.stringify(body), signal:signal ?? AbortSignal.timeout(10000),
    });
    if (!response.ok) throw Error("device");
    return response.json();
  }, [account]);

  const sync = useCallback(async (mode: Mode, onEnableFailure?:()=>void) => {
    const env = environment();
    const manual = mode==="restore" || mode==="enable" || mode==="disable";
    setDevice(old=>({...old,...env,registered:env.permission==="granted" && old.registered}));
    if (!account || !env.supported) return;
    if (pending.current) {
      if (!manual) return;
      pending.current.abort();
    }
    const controller = new AbortController();
    const signal = controller.signal;
    pending.current = controller;
    const timeout = setTimeout(()=>controller.abort(), 20000);
    setOperation(mode);
    if (manual) setFeedback("");
    let state:Device = {...initial,...env};
    try {
      // Keep the permission prompt on the original user gesture, before any async I/O.
      if ((mode==="restore" || mode==="enable") && env.permission==="default") {
        state.permission = await Notification.requestPermission();
        signal.throwIfAborted();
        setDevice({...state});
      }
      if (state.permission!=="granted" && mode!=="disable" && mode!=="check") {
        if (state.permission==="default") {
          if (manual) setFeedback("Разрешение на уведомления не получено.");
          return;
        }
        if (manual) return;
      }
      if (mode==="auto" && (disabled.current || preference(disabledKey))) return;
      const registration = await navigator.serviceWorker.getRegistration("/");
      signal.throwIfAborted();
      const worker = registration?.active ? registration : mode==="check" ? undefined :
        await Promise.race([navigator.serviceWorker.ready, new Promise<never>((_,reject)=>{
          signal.addEventListener("abort",()=>reject(Error("timeout")),{once:true});
        })]);
      signal.throwIfAborted();
      state.worker = !!worker?.active;
      if (!worker?.active || !worker.pushManager) throw Error("worker");
      let subscription = await worker.pushManager.getSubscription();
      signal.throwIfAborted();
      state.subscribed = !!subscription;
      const remove = async (sub:PushSubscription | null) => {
        if (sub) await request({endpoint:sub.endpoint},"DELETE",signal);
        signal.throwIfAborted();
        if (mode==="disable") {
          disabled.current = true;
          remember(disabledKey,true);
        }
        if (sub && !await sub.unsubscribe() && await worker.pushManager.getSubscription()) throw Error("unsubscribe");
        state.subscribed = false;
      };
      if (mode==="disable" || (state.permission==="denied" && mode==="auto")) {
        await remove(subscription);
        if (mode==="disable") {
          setFeedback("Уведомления отключены на этом устройстве.");
        }
        setDevice({...state});
        return;
      }
      let config = configCache.current;
      if (!config || config.until<Date.now() || manual) {
        const response = await fetch(url,{cache:"no-store",signal});
        if (!response.ok) throw Error("config");
        config = {until:Date.now()+300000,config:await response.json() as Config};
        configCache.current = config;
      }
      const {available,keysMatch,publicKey,messagesAvailable} = config.config;
      state.messagesAvailable = messagesAvailable;
      if (!available || !keysMatch || !publicKey) {
        configCache.current = null;
        state.key = !keysMatch ? "Ошибка ключей сервера" : "Не проверен";
        throw Error("config");
      }
      const matches = subscription && sameKey(subscription, publicKey);
      state.key = matches===null ? "Не проверен" : matches ? "Совпадает" : "Не совпадает";
      const inspect = async (sub:PushSubscription) => {
        const status = await request({action:"status",endpoint:sub.endpoint},"POST",signal);
        state.registered = status.registered===true && state.permission==="granted";
        state.report = status.report;
      };
      if (mode==="check") {
        if (subscription) await inspect(subscription);
        signal.throwIfAborted();
        if (matches===false) state.registered=false;
        if (!state.registered) setFeedback(previous=>previous===restored ? "" : previous);
        setDevice({...state});
        return;
      }
      if (subscription && (matches===false || (subscription.expirationTime!=null && subscription.expirationTime<=Date.now()))) {
        await remove(subscription);
        subscription = null;
      }
      if (subscription && mode==="auto") await inspect(subscription);
      if (!state.registered) {
        signal.throwIfAborted();
        subscription ??= await worker.pushManager.subscribe({userVisibleOnly:true, applicationServerKey:keyBytes(publicKey)});
        signal.throwIfAborted();
        state.subscribed = true;
        const match = sameKey(subscription,publicKey);
        if (match===false) throw Error("key");
        state.key = match ? "Совпадает" : "Не проверен";
        const saved = await request({subscription:subscription.toJSON()},"POST",signal);
        if (!saved.ok) throw Error("save");
        await inspect(subscription);
      }
      if (!state.registered || Notification.permission!=="granted") throw Error("verify");
      signal.throwIfAborted();
      lastCheck.current = Date.now();
      if (manual) {
        disabled.current = false;
        remember(disabledKey,false);
        setFeedback(mode==="restore" && messagesAvailable ? restored : "Уведомления подключены на этом устройстве.");
      } else setFeedback(previous=>previous===failed ? "" : previous);
      setDevice({...state});
    } catch {
      if (pending.current!==controller) return;
      state = {...state,...environment(),registered:false};
      setDevice(state);
      if (manual) setFeedback(mode==="disable" ? "Не удалось отключить уведомления. Попробуйте ещё раз." : failed);
      else setFeedback(previous=>previous===restored ? "" : previous);
      if (mode==="enable" && state.permission==="granted") onEnableFailure?.();
    } finally {
      clearTimeout(timeout);
      if (pending.current===controller) {
        pending.current=null;
        setOperation(null);
        const resume=refreshAfterSync.current;
        refreshAfterSync.current=null;
        resume?.();
      }
    }
  }, [account, request]);

  useEffect(()=>{
    if (!account) return;
    let lastPermission:NotificationPermission | null = null;
    const refresh = (force=false) => {
      if (document.hidden) return;
      if (preference(dismissedKey)) setDismissed(true);
      const env=environment();
      const changed = env.permission!==lastPermission;
      lastPermission=env.permission;
      if (changed && !pending.current) setFeedback("");
      if (pending.current) {
        if (force || changed) refreshAfterSync.current=()=>refresh(true);
        return;
      }
      if (!force && !changed && Date.now()-lastCheck.current<60000) return;
      void sync("auto");
    };
    const resume=()=>refresh();
    const renew=()=>{configCache.current=null;refresh(true);};
    const message=(e:MessageEvent)=>{if(e.data==="TWO_PUSH_REFRESH")renew();};
    const storage=(e:StorageEvent)=>{
      if(e.key===dismissedKey)setDismissed(preference(dismissedKey));
      if(e.key===disabledKey){disabled.current=preference(disabledKey);void sync("check");}
    };
    const timer=setTimeout(renew,0);
    window.addEventListener("focus",resume);
    window.addEventListener("pageshow",resume);
    window.addEventListener("online",resume);
    window.addEventListener("storage",storage);
    document.addEventListener("visibilitychange",resume);
    navigator.serviceWorker?.addEventListener("controllerchange",renew);
    navigator.serviceWorker?.addEventListener("message",message);
    return ()=>{
      clearTimeout(timer);
      pending.current?.abort();
      pending.current=null;
      refreshAfterSync.current=null;
      window.removeEventListener("focus",resume);
      window.removeEventListener("pageshow",resume);
      window.removeEventListener("online",resume);
      window.removeEventListener("storage",storage);
      document.removeEventListener("visibilitychange",resume);
      navigator.serviceWorker?.removeEventListener("controllerchange",renew);
      navigator.serviceWorker?.removeEventListener("message",message);
    };
  },[account,sync]);

  const dismiss = () => {remember(dismissedKey,true);setDismissed(true);};
  return {device, operation, feedback, sync, request, dismissed, dismiss, open, setOpen};
}

const Context = createContext<(ReturnType<typeof useDevice> & { onSettings: () => void }) | null>(null);
export function useNotificationDevice() {
  const value = useContext(Context);
  if (!value) throw Error("Missing device provider");
  return value;
}
export function NotificationDeviceProvider({account,children,onSettings}:{account:string;children:ReactNode;onSettings:()=>void}) {
  const value = useDevice(account);
  return <Context.Provider value={{...value,onSettings}}>{children}</Context.Provider>;
}

export function NotificationHint({purpose}:{purpose:string}) {
  const {device,operation,feedback,sync,dismissed,dismiss,setOpen,onSettings} = useNotificationDevice();
  const mounted = useRef<HTMLElement>(null);
  const [help,setHelp] = useState(false);
  if (!device.supported || dismissed) return null;
  const settings = () => {onSettings();setOpen(true);};
  if (device.permission==="granted") return null;
  const denied=device.permission==="denied";
  return <aside ref={mounted} aria-label="Подсказка об уведомлениях" className="mb-3 rounded-xl border border-[var(--line)] bg-[var(--paper)] text-xs text-[var(--muted)]">
    <div className="flex items-center">
      <button type="button" disabled={operation==="enable"} className="flex min-h-11 min-w-0 flex-1 items-center gap-2 px-3 py-1.5 text-left"
        onClick={()=>denied ? setHelp(true) : void sync("enable",()=>{
          if (!mounted.current?.getClientRects().length) return;
          settings();
        })}>
        <svg aria-hidden="true" className="size-4 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24">
          <path d="M3 3l18 18M6 6a7 7 0 0 0-1 4c0 3-1 5-2 7h14M9 3.8A7 7 0 0 1 19 10c0 1.8.4 3.3 1 4.5M10 21h4"/>
        </svg>
        <span>{purpose} На вашем {device.iphone?"iPhone":"устройстве"} {denied?"отключены":"не включены"} уведомления.{" "}
          <span className="font-medium text-[var(--forest)] underline underline-offset-2">Включить уведомления</span>
        </span>
      </button>
      <button type="button" className="grid size-11 shrink-0 place-items-center" aria-label="Скрыть подсказку об уведомлениях" onClick={dismiss}>
        <svg aria-hidden="true" className="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round"><path d="m6 6 12 12M18 6 6 18"/></svg>
      </button>
    </div>
    {denied && help && <div className="px-3 pb-2">
      <p>{device.ios?"Настройки → Уведомления → TWO → Допуск уведомлений. Затем вернитесь в TWO.":"Разрешите уведомления в настройках сайта в браузере и вернитесь в TWO."}</p>
      <button type="button" onClick={settings} className="min-h-11 text-[var(--forest)] underline">Настройки уведомлений в TWO</button>
    </div>}
    {!denied && feedback && <p role="status" className="px-3 pb-2">{feedback}</p>}
  </aside>;
}
