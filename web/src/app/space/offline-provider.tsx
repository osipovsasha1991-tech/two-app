"use client";

import {createContext,useContext,useEffect,useState,useMemo,type ReactNode} from "react";
import {OfflineClient,type OfflineState} from "./offline-client";
import {chatStorage,selectedShopping,spaceStorage} from "./shopping-storage";

const Context=createContext<{state?:OfflineState;client:OfflineClient;request:OfflineClient["request"]}|null>(null);
export const useOfflineFetch=()=>useContext(Context)?.request??fetch;
export const useOfflineClient=()=>useContext(Context)?.client;
export const useOfflineState=()=>useContext(Context)?.state;

export function OfflineProvider({scope,children}:{scope?:string;children:ReactNode}) {
  const [client]=useState(()=>new OfflineClient(scope));
  const [state,publish]=useState<OfflineState>();
  const [revision,refresh]=useState(0);
  useEffect(()=>client.start(publish,()=>refresh(n=>n+1)),[client]);
  // Re-run the existing loaders after a background replay or a cross-tab edit.
  const request=useMemo(()=>{
    void revision;
    return (path:string,init?:RequestInit)=>client.request(path,init);
  },[client,revision]);
  return <Context.Provider value={{state,client,request}}>
    {state?.locked&&scope?<div className="content"><OfflineStatus/><a href="/space">Открыть TWO</a></div>:children}
  </Context.Provider>;
}

export function OfflineStatus() {
  const context=useContext(Context);
  if(!context?.state) return null;
  const {client,state:{message,pending,disconnected,problem,scope,progress}}=context;
  const chat=context.state.chat?.pending??[];
  if(!pending&&!message&&!disconnected&&!chat.length) return null;
  return <aside data-space-sync="" className="my-3 grid gap-2 rounded-2xl border border-[var(--line)] bg-[var(--paper)] px-4 py-3 text-sm text-[var(--forest)]">
    <div role="status">
      {message || (disconnected ? scope?"Без связи · Видны сохранённые на устройстве данные.":"Для первого открытия нужен интернет.":"Синхронизация")}
      {progress&&<p className="break-all">Отправляем · {progress.name}{progress.percent!==undefined?" · "+progress.percent+"%":""}</p>}
      {pending>0&&<p>Ожидают отправки · {pending}{disconnected?" · Отправим при подключении":""}</p>}
    </div>
    {chat.length>0&&<a href={"/space?tab=chats&conversation="+chat[0].conversation} className="underline">
      {chat.some(p=>p.error)?"Проверить неотправленные сообщения":"Сообщений в очереди · "+chat.length}
    </a>}
    {problem&&<div role="alert">
      <p className="break-words">{problem.label}. {problem.error}</p>
      <div className="flex flex-wrap gap-3">
        {problem.upload&&<button type="button" className="min-h-11 underline" onClick={()=>client.resolve(problem,true)}>Повторить отправку</button>}
        {problem.conflict&&<button type="button" className="min-h-11 underline" onClick={()=>client.resolve(problem,true)}>Применить мою правку</button>}
        <button type="button" className="min-h-11 underline" onClick={()=>client.resolve(problem,false)}>Отменить мою правку</button>
      </div>
    </div>}
  </aside>;
}

export function ResumeSpace() {
  useEffect(()=>{
    const selector=selectedShopping();
    if(!selector||!navigator.locks||!crypto.subtle) return;
    let active=true,stop:(()=>void)|undefined;
    void Promise.all([spaceStorage(selector),chatStorage(selector)]).then(([saved,chat])=>{
      if(!active||!saved||!saved.pending.length&&!chat?.pending.length) return;
      const client=new OfflineClient(undefined,true);
      stop=client.start(state=>{if(state.scope&&!state.pending&&(!chat?.pending.length||state.chat&&!state.chat.pending.length)) window.setTimeout(()=>stop?.(),0);});
    }).catch(()=>{ /* The authenticated workspace reports storage errors. */ });
    return ()=>{active=false;stop?.();};
  },[]);
  return null;
}
