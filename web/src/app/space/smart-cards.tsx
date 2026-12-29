"use client";

import {notifyCalendarDataUpdated} from "@/lib/calendar-refresh.mjs";
import {ChatPhoto} from "./chat-photo";
import {createContext,useContext,useEffect,useRef,useState,type ReactNode} from "react";
import AppDialog from "@/components/app-dialog";
import {useOfflineClient,useOfflineState} from "./offline-provider";
import {chatApi,MessagingFailure} from "@/lib/messaging/transport";
import {labels,reference} from "@/lib/messaging/cards.mjs";

type Kind=keyof typeof labels;
export type CardRef={v:number;type:string;id:string;anchor?:string};
type Card={ref:CardRef;title:string;info:string;done:boolean;date?:string;image?:string;url?:string};
type Item=Card|null;
type ResponseData={items:Item[]};
type Options={ref?:CardRef;chat?:string;replyId?:string;sent?:()=>void};
const Share=createContext<((o:Options)=>void)|null>(null);
export const useShare=()=>useContext(Share);
const key=(r:CardRef)=>[r.type,r.id,r.anchor].join("/");
const icons:Record<Kind,string>={
 event:"M3 5h18v16H3z M3 10h18 M8 3v4 M16 3v4",task:"M3 4h18v16H3z M7 12l4 4 6-8",
 wish:"M12 21 4 13C-2 6 7 0 12 7c5-7 14-1 8 6z",trip:"M3 8h18v12H3z M8 8V4h8v4 M7 8v12 M17 8v12",
 photo:"M3 4h18v16H3z M4 17l6-6 4 4 3-3 4 4 M16 8h1",album:"M3 8h14v13H3z M7 4h14v13",
 place:"M12 22S4 14 4 9a8 8 0 1 1 16 0c0 5-8 13-8 13 M15 9a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
 recipe:"M6 14a5 5 0 0 1 1-10 6 6 0 0 1 10 0 5 5 0 1 1 1 10v7H6z M6 17h12",
 shopping:"M4 7h16l1 14H3z M8 9V6a4 4 0 0 1 8 0v3",expense:"M20 6H5a2 2 0 0 1 0-4h13v4 M3 4v16h17V6 M20 11h-6v4h6",
 goal:"M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0",
 habit:"M20 8a9 9 0 1 0 1 7 M20 3v5h-5 M8 12l3 3 5-6",note:"M5 3h14v13l-5 5H5z M14 21v-5h5 M8 8h8 M8 12h5",
 link:"M10 14a5 5 0 0 1 0-7l3-3a5 5 0 0 1 7 7l-2 2 M14 10a5 5 0 0 1 0 7l-3 3a5 5 0 0 1-7-7l2-2",
 media:"M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14",collection:"M3 4h18v16H3z M12 4v16 M3 12h18"
};

export function ShareButton({type,id,anchor,compact=false}:{type:string;id:string;anchor?:string;compact?:boolean}){
 const show=useShare();
 const ref=reference({v:1,type,id,anchor});
 if(!show||!ref)return null;
 if(compact)return <button type="button" className="calendar-action" aria-label="Поделиться в чате" title="Поделиться в чате" onClick={()=>show({ref})}>
   <svg aria-hidden="true" width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round">
     <path d="M6 14H5a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3v1M6 14v4l3-3"/>
     <path d="M12 9h7a3 3 0 0 1 3 3v4a3 3 0 0 1-3 3h-1v3l-4-3h-2a3 3 0 0 1-3-3v-4a3 3 0 0 1 3-3Z"/>
   </svg>
 </button>;
 return <button type="button" className="two-share" onClick={()=>show({ref})}>Поделиться в чате</button>;
}

function cardInfo(item:Card) {
  if (item.ref.type !== "event") return item.info;
  const [when, city, offset] = item.info.split(" · ");
  if (city === "Весь день") return when + " · Весь день";
  if (!item.date || !offset?.startsWith("UTC")) return item.info;
  const minutes = -new Date(item.date).getTimezoneOffset();
  const local = "UTC" + (minutes < 0 ? "-" : "+") + String(Math.floor(Math.abs(minutes)/60)).padStart(2,"0") + ":" + String(Math.abs(minutes)%60).padStart(2,"0");
  return offset.replace("−","-") === local ? when : [when,city,offset].join(" · ");
}

function Summary({item}:{item:Card}){
 const kind=item.ref.type as Kind;
 return <span className="two-card-body">
   <span className="two-card-kind"><svg aria-hidden width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round"><path d={icons[kind]}/></svg>{labels[kind]}</span>
   {item.image&&<ChatPhoto src={item.image} alt="" width={100} height={100} className="float-right ml-2 size-14 rounded-xl object-cover"/>}
   <strong>{item.title}</strong><span>{cardInfo(item)}</span>
 </span>;
}

function target({ref:{type,id,anchor},date}:Card){
 const p=new URLSearchParams({tab:"collection"});
 if(type==="event"){p.set("tab","calendar");p.set("event",id);if(date)p.set("eventDate",date);if(anchor)p.set("instance",anchor);}
 else if(type==="wish"){p.set("tab","profile");p.set("wish",id);}
 else if(type==="photo"||type==="album"){p.set("tab","memories");p.set(type,id);}
 else if(type==="trip")p.set("trip",id);
 else if(type==="expense"||type==="shopping"){p.set("module",type==="expense"?"finance":type);p.set(type,id);}
 else {p.set("entry",id);if(type!=="collection")p.set("module",type);}
 return "/space?"+p;
}

export function ShareProvider({account,children}:{account:string;children:ReactNode}){
 const [options,set]=useState<Options>();
 return <Share.Provider value={account?set:null}>{children}
 {options&&account&&<Picker key={account} options={options} account={account} close={()=>set(undefined)}/>}
 </Share.Provider>;
}

function Picker({account,options,close}:{account:string;options:Options;close:()=>void}){
 const offline=useOfflineClient();
 const state=useOfflineState();
 const [chat,setChat]=useState(options.chat);
 const [ref,choose]=useState(options.ref);
 const [category,filter]=useState("");
 const [q,search]=useState("");
 const [data,load]=useState<Item[]>();
 const [comment,write]=useState("");
 const [error,warn]=useState("");
 const [retry,reload]=useState(0);
 const [busy,block]=useState(false);
 const [sent,finish]=useState(false);
 const [clientMessageId]=useState(()=>crypto.randomUUID());
 const submitted=useRef<{clientMessageId:string;card:CardRef;text:string;replyId?:string}|null>(null);
 const outgoing=state?.chat?.pending.find(item=>item.clientMessageId===clientMessageId);
 useEffect(()=>{
   const req=new AbortController();
   const timer=setTimeout(async()=>{
     try{
       if(!chat){
         const result=await chatApi<{id:string}>(account,"conversations/couple",{},req.signal);
         setChat(result.id);return;
       }
       const result=await chatApi<ResponseData>(account,"conversations/"+chat+"/cards",ref?{refs:[ref]}:{q,category},req.signal);
       if(!req.signal.aborted){load(result.items);warn("");}
     }catch{if(!req.signal.aborted)warn(chat?"Не удалось загрузить карточки":"Для отправки нужен активный чат пары");}
   },q&&!ref?250:0);
   return ()=>{clearTimeout(timer);req.abort();};
 },[account,chat,ref,category,q,retry]);
 async function send(){
   if(!chat||!data?.[0]||busy)return;
   block(true);warn("");
   submitted.current??={clientMessageId,card:data[0].ref,text:comment.trim(),replyId:options.replyId};
   try{
     const sender=await offline?.chatFor(account);
     if(sender)await sender.enqueue({...submitted.current,conversation:chat});
     else await chatApi(account,"conversations/"+chat+"/messages",submitted.current);
     options.sent?.();finish(true);
   }catch(e){warn(e instanceof MessagingFailure&&[404,409].includes(e.status)?"Объект или чат больше недоступен":"Не удалось подтвердить отправку. Повторите попытку.");}
   finally{block(false);}
 }
 return <div className="smart-dialog"><AppDialog title={sent?(outgoing?.error?"Не удалось отправить карточку":outgoing?"Карточка в очереди":"Карточка отправлена"):ref?"Поделиться в чате":"Из TWO"} onClose={close} closeDisabled={busy}>
 <div className="grid min-w-0 gap-3">
 {sent?<>{!options.chat&&<a className="smart-primary" href={"/space?tab=chats&conversation="+chat}>Открыть переписку</a>}<button onClick={close}>Готово</button></>:<>
 {!ref&&<>
 <select aria-label="Категория карточек" value={category} onChange={e=>{load(undefined);filter(e.target.value);}}><option value="">Недавние объекты</option>{Object.entries(labels).map(([k,l])=><option key={k} value={k}>{l}</option>)}</select>
 <input type="search" maxLength={100} placeholder="Поиск по названию" value={q} onChange={e=>{load(undefined);search(e.target.value);}}/>
 </>}
 {error&&<div role="alert">{error} {!data&&<button onClick={()=>{warn("");reload(n=>n+1);}}>Повторить</button>}</div>}
 {!data&&!error&&<p role="status">Загружаем…</p>}
 {data&&(!ref?data.length?data.map(item=>item&&<button className="two-card" key={key(item.ref)} onClick={()=>{load(undefined);choose(item.ref);}}><Summary item={item}/></button>):<p>Нет доступных объектов</p>:data[0]?<>
 <p className="text-sm">Партнёр увидит карточку и актуальные данные.</p>
 <div className="two-card"><Summary item={data[0]}/></div>
 <textarea disabled={busy||!!error} placeholder="Комментарий (необязательно)" value={comment} onChange={e=>write(e.target.value)} maxLength={2000}/>
 <button className="smart-primary" disabled={busy} onClick={send}>{busy?"Отправляем…":error?"Повторить отправку":"Отправить в чат"}</button>
 </>:<p>Объект больше недоступен</p>)}
 {ref&&!options.ref&&!busy&&!error&&<button onClick={()=>{choose(undefined);load(undefined);}}>К выбору</button>}
 </>}
 </div></AppDialog></div>;
}

type Live={data:Record<string,Item|undefined>;error:boolean;refresh:()=>void;complete:(r:CardRef)=>Promise<void>};
const Cards=createContext<Live|null>(null);

// Only visible messages participate in refresh. No out-of-view metadata cache.
export function CardFeed({account,chat,children}:{account:string;chat:string;children:ReactNode}){
 const [visible,set]=useState<Record<string,CardRef>>({});
 const [data,save]=useState<Live["data"]>({});
 const [error,warn]=useState(false);
 const [version,update]=useState(0);
 const refresh=()=>update(v=>v+1);
 useEffect(()=>{
   if(!chat)return;
   const root=document.querySelector(".chat-history");
   if(!root)return;
   const observer=new IntersectionObserver(entries=>set(prev=>{
     const copy={...prev};
     for(const e of entries){
       const el=e.target as HTMLElement;
       if(e.isIntersecting&&el.isConnected&&el.dataset.card)copy[el.id]=JSON.parse(el.dataset.card);
       else delete copy[el.id];
     }
     return copy;
   }),{root,rootMargin:"480px 0px"});
   const watch=(el:Element,add:boolean)=>(el instanceof HTMLElement && el.matches("[data-card]") ? [el] : Array.from(el.querySelectorAll<HTMLElement>("[data-card]"))).forEach(node=>{
     if(add)observer.observe(node);
     else{observer.unobserve(node);set(prev=>{const next={...prev};delete next[node.id];return next;});}
   });
   watch(root,true);
   const changes=new MutationObserver(records=>records.forEach(r=>{
     r.addedNodes.forEach(n=>{if(n instanceof Element)watch(n,true);});
     r.removedNodes.forEach(n=>{if(n instanceof Element)watch(n,false);});
   }));
   changes.observe(root,{childList:true,subtree:true});
   return ()=>{observer.disconnect();changes.disconnect();};
 },[chat]);
 useEffect(()=>{
   const refs=Array.from(new Map(Object.values(visible).map(ref=>[key(ref),ref])).values());
   if(!chat||!refs.length)return;
   let req:AbortController|undefined;
   const reload=async()=>{
     if(document.hidden||req)return;
     req=new AbortController();
     try{
       const next: Live["data"]={};
       for(let start=0;start<refs.length;start+=40){
         const batch=refs.slice(start,start+40);
         const result=await chatApi<ResponseData>(account,"conversations/"+chat+"/cards",{refs:batch},req.signal);
         if(req.signal.aborted)return;
         batch.forEach((ref,i)=>{next[key(ref)]=result.items[i];});
       }
       if(!req.signal.aborted){save(next);warn(false);}
     }catch{if(!req.signal.aborted){save({});warn(true);}}
     finally{req=undefined;}
   };
   const timer=setTimeout(reload,60);
   const interval=setInterval(reload,10000);
   document.addEventListener("visibilitychange",reload);
   return ()=>{req?.abort();clearTimeout(timer);clearInterval(interval);document.removeEventListener("visibilitychange",reload);};
 },[visible,account,chat,version]);
 async function complete(ref:CardRef){
   await chatApi(account,"conversations/"+chat+"/cards",{complete:ref});
   window.dispatchEvent(new Event("two:tasks-updated"));notifyCalendarDataUpdated();refresh();
 }
 return <Cards.Provider value={chat?{data,error,refresh,complete}:null}>{children}</Cards.Provider>;
}

export function SmartCard({card,id}:{card:CardRef;id:string}){
 const live=useContext(Cards);
 const item=live?.data[key(card)];
 const [pending,set]=useState(false);
 const [failed,warn]=useState(false);
 const type=card.type;
 return <div className={"two-card"+(!live||item===null?" unavailable":"")} data-card={JSON.stringify(card)} id={"card-"+id}>
 {!live||item===null?<span>Объект больше недоступен</span>:live.error?<button onClick={live.refresh}>Повторить загрузку</button>:!item?"Обновляем…":<>
 <div className="smart-summary"><Summary item={item}/></div>
 <div className="flex flex-wrap items-center gap-x-3 text-xs">
 <a href={target(item)}>{type==="event"?"Открыть в календаре":type==="trip"?"Открыть путешествие":type==="task"?"Открыть задачу":"Открыть"}</a>
 {item.url&&<a href={item.url} target="_blank" rel="noopener noreferrer">Перейти по ссылке</a>}
 {type==="task"&&!item.done&&<button className="smart-primary" disabled={pending} onClick={async()=>{set(true);try{await live.complete(card);warn(false);}catch{warn(true);}finally{set(false);}}}>{failed?"Повторить":"Выполнить"}</button>}
 </div></>}
 </div>;
}
