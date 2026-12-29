"use client";

import {createContext, useContext, useEffect, useState, type ReactNode} from "react";
import {isItem, parseChange, projected, reconcile, same, target, type Change, type Pending, type Resolution, type Row, type Snapshot} from "@/lib/shopping-sync";
import {requireSelected, selectedShopping, selectorFor, shoppingStorage} from "./shopping-storage";

type Conflict = {entry:Pending; current:Row|null; error:string; resolution?:Resolution};
type Reply = {rows?:Row[]; error?:string; resolution?:Resolution};
type View = {
  account?:string;
  rows?:Row[];
  pending:number;
  offline:boolean;
  volatile:boolean;
  error?:string;
  conflict?:Conflict;
  save:(change:Change)=>Promise<void>;
  resolve:(entry:Pending, replacement?:Change)=>Promise<void>;
  retry?:()=>void;
};
const Context = createContext<View|null>(null);
export const useShopping = () => useContext(Context);
const endpoint = "/api/couples/shopping-lists";

export function ShoppingProvider({scope, children}:{scope?:string; children:ReactNode}) {
  const [view,setView] = useState<View|null>(null);
  useEffect(() => scope === "" ? undefined : start(scope,setView),[scope]);
  return <Context.Provider value={view?.account===scope ? view : null}>{children}</Context.Provider>;
}

// The manifest starts at /. Resume pending work there without rendering
// private data on the public landing page or polling an idle account.
export function ResumeShopping() {
  useEffect(()=>{
    const selector=selectedShopping();
    if (!selector || !navigator.locks || !crypto.subtle) return;
    let active=true;
    let stop:(()=>void)|undefined;
    void shoppingStorage(selector).then(saved=>{
      if (!active || !saved?.pending.length) return;
      stop=start(undefined,view=>{
        if (view.rows && !view.pending) window.setTimeout(()=>stop?.(),0);
      });
    }).catch(()=>{ /* The space will report unavailable local storage. */ });
    return ()=>{ active=false; stop?.(); };
  },[]);
  return null;
}

// One queue for the entire space, including when the user has left the
// shopping tab. The offline shell mounts this same controller and editor.
function start(account:string|undefined, publish:(view:View)=>void) {
  const events = new AbortController();
  const options = {signal:events.signal};
  const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel("two-shopping") : null;
  let selector = selectedShopping();
  let scope = account;
  let snapshot:Snapshot|undefined;
  let offline = !navigator.onLine;
  let volatile = !navigator.locks || !crypto.subtle || !("indexedDB" in window);
  let error:string|undefined;
  let conflict:Conflict|undefined;
  let running:Promise<void>|undefined;
  let again=false;
  let timer:number;
  let delay=2000;
  let stopped=false;

  function render(locked=false) {
    if (!stopped) publish({account, rows:snapshot && projected(snapshot), pending:snapshot?.pending.length ?? 0,
      offline,volatile,error,conflict,save,resolve,retry:locked ? undefined : wake});
  }
  function stop() {
    stopped=true;
    events.abort();
    channel?.close();
    window.clearTimeout(timer);
  }
  function lock() {
    if (stopped) return;
    snapshot=undefined;
    conflict=undefined;
    error="Покупки закрыты. Откройте TWO и войдите в свой аккаунт.";
    render(true);
    stop();
  }

  async function persist(edit: (old?:Snapshot)=>Snapshot) {
    if (stopped) return;
    if (volatile) snapshot=edit(snapshot);
    else snapshot=await shoppingStorage(selector!,edit);
    render();
  }

  async function exchange(change?: Change): Promise<Reply|undefined> {
    if (selector && snapshot && !volatile) requireSelected(selector);
    const response = await fetch(endpoint,{
      method:change?"POST":"GET", cache:"no-store", redirect:"error",
      headers:{"X-Two-Shopping":scope!, ...(change?{"Content-Type":"application/json"}:{})},
      body:change?JSON.stringify(change):undefined,
      signal:AbortSignal.any([events.signal,AbortSignal.timeout(10000)])
    });
    if (response.status===401 || response.status===403) {
      if (selector && selector===selectedShopping()) document.cookie="two_shopping=; Max-Age=0; Path=/";
      lock();
      return;
    }
    if (response.status===429) delay=60000;
    if (!response.ok && response.status!==409 && response.status!==400) throw Error("Сервер временно недоступен.");
    const body = await response.json();
    if (stopped) return;
    if (!response.ok && !body.rows) {
      if (!change) throw Error("Не удалось загрузить покупки.");
      return {error:String(body.error || "Проверьте данные.")};
    }
    if (body.scope!==scope || !Array.isArray(body.rows)) throw Error("Обновите приложение для синхронизации покупок.");
    offline=false;
    error=undefined;
    delay=2000;
    return body as Reply;
  }

  async function sync() {
    if (stopped) return;
    if (!scope) {
      if (!selector || volatile) return lock();
      snapshot=await shoppingStorage(selector);
      if (!snapshot) return lock();
      scope=snapshot.scope;
      render();
    }
    if (!volatile && !snapshot && selector && selector===await selectorFor(scope)) {
      try { snapshot=await shoppingStorage(selector); }
      catch { volatile=true; }
      render();
    }
    const result=await exchange();
    if (!result?.rows || stopped) return;
    if (!volatile) {
      selector=await selectorFor(scope);
      if (selectedShopping()!==selector) return lock();
    }
    const update=(old?:Snapshot) => ({scope:scope!,rows:result.rows!,pending:old?.pending ?? []});
    try { await persist(update); }
    catch {
      if (snapshot || selector!==selectedShopping()) throw Error("Не удалось записать покупки на устройство.");
      volatile=true;
      await persist(update);
    }
    if (volatile || !snapshot) return;
    // A conflict must not block unrelated products or lists. Keep dependent
    // writes behind the conflicting one until the user chooses a version.
    const blocked=new Set<string>();
    conflict=undefined;
    while (!stopped) {
      const entry:Pending|undefined=snapshot.pending.find(c=>{
        const row=target(c);
        return !blocked.has(row.id) && !(isItem(row) && blocked.has(row.listId));
      });
      if (!entry) break;
      const row=target(entry);
      const local=reconcile(snapshot.rows,entry);
      const reply:Reply|undefined=local.change ? await exchange(entry) : local;
      if (!reply || stopped) return;
      if (reply.error) {
        blocked.add(row.id);
        const current=(reply.rows ?? snapshot.rows).find(r=>r.id===row.id) ?? null;
        conflict ??= {entry,current,error:reply.error,resolution:reply.resolution};
      }
      await persist(old=>{
        if (!old) throw Error("Покупки недоступны.");
        return {...old,rows:reply.rows ?? old.rows,
          pending:reply.error ? old.pending : old.pending.filter(p=>p.key!==entry.key)};
      });
      if (!stopped) channel?.postMessage("refresh");
    }
    render();
  }

  function run():Promise<void> {
    if (stopped) return Promise.resolve();
    if (running) { again=true; return running; }
    window.clearTimeout(timer);
    const task = volatile ? sync() : navigator.locks.request("two-shopping:sync",sync).then(()=>{});
    running=task.catch(reason=>{
      if (stopped) return;
      if (snapshot && !volatile && selectedShopping()!==selector) return lock();
      offline=reason instanceof TypeError || reason?.name==="TimeoutError" || !navigator.onLine;
      error=offline ? (snapshot ? undefined : "Нет сети. Откройте покупки один раз с интернетом.") :
        "Не удалось синхронизировать покупки. Повторим автоматически.";
      render();
    }).finally(()=>{
      running=undefined;
      if (stopped || document.hidden) return;
      const failed=offline || !!error;
      const interval=document.querySelector('[data-shopping-panel]:not([hidden] *)') ? 15000 : 30000;
      timer=window.setTimeout(wake,again ? 100 : failed ? delay : interval);
      again=false;
      if (failed) delay=Math.min(delay*2,60000);
    });
    return running;
  }
  function wake() {
    if (!document.hidden) void run();
  }

  async function save(input:Change) {
    if (!snapshot || stopped) throw Error("Обновите покупки.");
    const change=parseChange(input);
    if (volatile) {
      const result=await exchange(change);
      if (!result?.rows || result.error) throw Error(result?.error || "Изменения не сохранены. Проверьте сеть.");
      await persist(()=>({scope:scope!,rows:result.rows!,pending:[]}));
      return;
    }
    await persist(old=>{
      if (!old) throw Error("Обновите покупки.");
      const rows=projected(old);
      const plan=reconcile(rows,change);
      if (plan.error) throw Error(plan.error);
      if (!plan.change) return old;
      return {...old,pending:[...old.pending,{...plan.change,key:crypto.randomUUID()}]};
    });
    if (!stopped) channel?.postMessage("refresh");
    // The local transaction has committed. A stalled connection must not keep
    // the editor open for the entire network timeout.
    if (offline) wake();
    else await Promise.race([run(),new Promise(resolve=>window.setTimeout(resolve,1200))]);
  }

  async function resolve(entry:Pending, replacement?:Change) {
    await persist(old=>{
      if (!old) throw Error("Обновите покупки.");
      const previous=old.rows.find(r=>r.id===target(entry).id) ?? null;
      if (replacement && !same(previous,replacement.before)) throw Error("Запись изменилась. Повторите выбор.");
      const pending=old.pending.flatMap(p=>p.key!==entry.key ? [p] :
        replacement ? [{...parseChange(replacement),key:crypto.randomUUID()}] : []);
      return {...old,pending};
    });
    conflict=undefined;
    render();
    if (!stopped) channel?.postMessage("refresh");
    wake();
  }

  channel?.addEventListener("message",async event=>{
    if (event.data==="exit" || (snapshot && selector!==selectedShopping())) return lock();
    if (!volatile && selector && snapshot) {
      try {
        snapshot=await shoppingStorage(selector);
        if (!snapshot) return lock();
        if (conflict && !snapshot.pending.some(p=>p.key===conflict?.entry.key)) conflict=undefined;
        render();
      } catch { lock(); }
    }
  });
  window.addEventListener("two:shopping-exit",lock,options);
  window.addEventListener("two:shopping-refresh",wake,options);
  for (const name of ["online","focus","pageshow"]) window.addEventListener(name,wake,options);
  document.addEventListener("visibilitychange",wake,options);
  window.addEventListener("offline",()=>{offline=true;render();},options);
  void run();
  return stop;
}
