"use client";

import {useEffect,useLayoutEffect,useRef,useState,Fragment} from "react";
import Image from "next/image";
import AppDialog from "@/components/app-dialog";
import {chatApi, MessagingFailure, pollChat} from "@/lib/messaging/transport";

type Props={account:string;active:boolean;badge:(n:number)=>void;invite:()=>void};
type Chat={id:string;partner:string|null;avatar:string|null;archived:boolean;closedAt:string;muted:boolean;unread:number;time:string;preview:string};
type List={items:Chat[];state:string;nextBefore:string|null};
type Msg={id:string;seq:string;mine:boolean;createdAt:string;text:string;clientMessageId?:string};
type Batch=Chat & {messages:Msg[];last:string;cursor:string;more:boolean;seen:string;peerDelivered:string;peerSeen:string;typing:boolean};
type Draft={text:string;clientMessageId:string;failed:boolean};
const time=(d:string)=>new Date(d).toLocaleTimeString("ru-RU",{hour:"2-digit",minute:"2-digit"});
function day(d:string){
  const date=new Date(d), now=new Date();
  if(date.toDateString()===now.toDateString()) return "Сегодня";
  now.setDate(now.getDate()-1);
  return date.toDateString()===now.toDateString()?"Вчера":date.toLocaleDateString("ru-RU",{dateStyle:"long"});
}
function title(c:Chat){return c.archived?"Архив · "+new Date(c.closedAt).toLocaleDateString("ru-RU"):c.partner||"Партнёр";}
function Portrait({chat}:{chat:Chat}){
  return chat.avatar && !chat.archived ? <Image unoptimized width={40} height={40} className="size-10 rounded-full object-cover" alt="" src={"/api/profile/avatar?userId="+chat.avatar}/>:
    <span aria-hidden className="grid size-10 shrink-0 place-items-center rounded-full bg-[var(--forest)] font-serif text-white">{title(chat)[0]}</span>;
}

export default function Messenger({account,active,badge,invite}:Props){
  const [selected,select]=useState("");
  const id=active?selected:"";
  const [list,setList]=useState<List>();
  const [chat,setChat]=useState<Batch>();
  const [rows,setRows]=useState<Msg[]>([]);
  const [drafts,setDrafts]=useState<Record<string,string>>({});
  const [queue,setQueue]=useState<Record<string,Draft[]>>({});
  const [error,setError]=useState("");
  const [offline,setOffline]=useState(false);
  const [menu,setMenu]=useState(false);
  const [more,setMore]=useState(false);
  const [away,setAway]=useState(false);
  const scroller=useRef<HTMLDivElement>(null);
  const transport=useRef<ReturnType<typeof pollChat>|null>(null);
  const activity=useRef(0);
  const typing=useRef(0);
  const returnAfterDialog=useRef(false);
  const bottom=useRef(true);
  const anchor=useRef(0);
  const startUnread=useRef(false);
  const [initialRead,setInitialRead]=useState("0");
  const delivered=useRef(BigInt(0));
  const seen=useRef(BigInt(0));
  const viewed=useRef(new Set<string>());
  const paging=useRef(false);
  const [refresh,reset]=useState(0);
  const [archivePages,setPages]=useState(1);
  const route="conversations/"+id;
  const draft=drafts[id]??"";
  const pending=queue[id]??[];
  const archived=chat?.archived;

  useEffect(()=>{
    function navigate(){
      const p=new URLSearchParams(location.search);
      const target=p.get("conversation")??"";
      if(returnAfterDialog.current){
        returnAfterDialog.current=false;
        if(target && p.get("tab")==="chats"){
          history.replaceState({...history.state,twoChat:null},"","/space?tab=chats");
          select("");
          return;
        }
      }
      select(p.get("tab")==="chats" && /^[0-9a-f-]{36}$/.test(target)?target:"");
      setMenu(false);
    }
    function connection(e:Event){setOffline(e.type==="offline");}
    function clear(){
      setList(undefined);setChat(undefined);setRows([]);setQueue({});setDrafts({});badge(0);
      transport.current?.stop();
      location.reload();
    }
    const channel=typeof BroadcastChannel==="function"?new BroadcastChannel("two-session"):null;
    if(channel) channel.onmessage=clear;
    function resume(e:PageTransitionEvent){if(e.persisted) clear();}
    window.addEventListener("pageshow",resume);
    window.addEventListener("popstate",navigate);
    window.addEventListener("online",connection);
    window.addEventListener("offline",connection);
    queueMicrotask(navigate);
    return ()=>{
      channel?.close();
      window.removeEventListener("pageshow",resume);
      window.removeEventListener("popstate",navigate);
      window.removeEventListener("online",connection);
      window.removeEventListener("offline",connection);
    };
  },[badge]);

  function open(target:string){
    history.pushState({...history.state,twoChat:target},"","/space?tab=chats&conversation="+target);
    select(target);
  }
  function back(){
    if(history.state?.twoChat===id) history.back();
    else {
      history.replaceState({...history.state,twoChat:null},"","/space?tab=chats");
      select("");
    }
  }

  useEffect(()=>{
    let cursor="";
    let cancelled=false;
    const run=pollChat(async signal=>{
      const get=async<T,>(url:string,body?:object)=>{
        const data=await chatApi<T>(account,url,body,signal);
        if(!cancelled)setOffline(false);
        return data;
      };
      if(!active){
        const result=await get<{unread:number}>("unread");
        if(!cancelled) badge(result.unread);
        return 30000;
      }
      if(!id){
        let data=await get<List>("conversations");
        if(data.state==="needs_initialization"){
          await get("conversations/couple",{});
          data=await get<List>("conversations");
        }
        for(let i=1;i<archivePages && data.nextBefore;i++){
          const next=await get<List>("conversations?before="+data.nextBefore);
          data={...data,items:[...data.items,...next.items],nextBefore:next.nextBefore};
        }
        if(!cancelled){
          setList(data);badge(data.items.reduce((n,c)=>n+c.unread,0));setError("");
        }
        return 5000;
      }
      const result=await get<Batch>(cursor?"sync?conversation="+id+"&cursor="+cursor:route+"/messages?fromUnread=1");
      if(cancelled || signal.aborted) return 5000;
      const initial=!cursor;
      if(initial){
        viewed.current.clear();
        bottom.current=true;anchor.current=0;activity.current=Date.now();setAway(false);
        setInitialRead(result.seen);seen.current=BigInt(result.seen);delivered.current=BigInt(0);
        setMore(result.more);
        startUnread.current=!result.archived && result.unread>0;
      }
      cursor=result.cursor;
      setError("");
      setChat(result);
      if(initial||result.messages.length) {
        setRows(old=>initial?result.messages:[...new Map([...old,...result.messages].map(m=>[m.id,m])).values()].sort((a,b)=>Number(BigInt(a.seq)-BigInt(b.seq))));
        setQueue(old=>({...old,[id]:(old[id]??[]).filter(m=>!result.messages.some(row=>row.clientMessageId===m.clientMessageId))}));
      }
      if(result.archived){
        setQueue(old=>({...old,[id]:[]}));
        setDrafts(old=>({...old,[id]:""}));
        const total=await get<{unread:number}>("unread");
        if(!cancelled)badge(total.unread);
      }else{
        badge(result.unread);
        const through=result.messages.filter(m=>!m.mine).at(-1)?.seq??cursor;
        if(BigInt(through)>delivered.current){
          await get(route+"/delivered",{throughSeq:through});
          if(!cancelled) delivered.current=BigInt(through);
        }
      }
      return result.archived?30000:BigInt(cursor)<BigInt(result.last)?1:Date.now()-activity.current<30000?2000:5000;
    },e=>{
      if(e instanceof TypeError)setOffline(true);
      if(e instanceof MessagingFailure && e.status===401){location.reload();return;}
      if(e instanceof MessagingFailure && e.message==="resync_required"){cursor="";return;}
      if(e instanceof MessagingFailure && e.status===404){setChat(undefined);setRows([]);}
      setError(e instanceof MessagingFailure && e.status===429?"Слишком много запросов. Подождите немного.":"Не удалось обновить чат.");
    });
    transport.current=run;
    return ()=>{
      cancelled=true;run.stop();
      if(id && typing.current) void chatApi(account,route+"/typing",{active:false}).catch(()=>{});
      typing.current=0;
    };
  },[account,id,active,badge,route,refresh,archivePages]);

  useEffect(()=>{
    if(!id) return;
    const viewport=window.visualViewport;
    function resize(){
      document.documentElement.style.setProperty("--chat-h",(viewport?.height??innerHeight)+"px");
      document.documentElement.style.setProperty("--chat-y",(viewport?.offsetTop??0)+"px");
    }
    resize();viewport?.addEventListener("resize",resize);viewport?.addEventListener("scroll",resize);
    return ()=>{viewport?.removeEventListener("resize",resize);viewport?.removeEventListener("scroll",resize);};
  },[id]);

  useLayoutEffect(()=>{
    const el=scroller.current;
    if(!el)return;
    if(startUnread.current){
      startUnread.current=false;
      const first=Array.from(el.querySelectorAll<HTMLElement>("[data-incoming]")).find(n=>BigInt(n.dataset.incoming!)>seen.current);
      if(first)el.scrollTop+=first.getBoundingClientRect().top-el.getBoundingClientRect().top-42;
      bottom.current=el.scrollHeight-el.scrollTop-el.clientHeight<48;
      if(!bottom.current)queueMicrotask(()=>setAway(true));
    }
    else if(anchor.current){el.scrollTop+=el.scrollHeight-anchor.current;anchor.current=0;}
    else if(bottom.current) el.scrollTop=el.scrollHeight;
  },[rows,pending.length,id]);

  useEffect(()=>{
    const root=scroller.current;
    if(!root || !id || chat?.id!==id || archived || menu || offline)return;
    let live=true;
    const observer=new IntersectionObserver(entries=>{
      if(document.hidden || !live || !document.hasFocus())return;
      let max=seen.current;
      for(const entry of entries){
        if(!entry.isIntersecting || entry.intersectionRect.height<1)continue;
        viewed.current.add((entry.target as HTMLElement).dataset.incoming!);
      }
      for(const row of rows){
        if(row.mine || BigInt(row.seq)<=max)continue;
        if(!viewed.current.has(row.seq))break;
        max=BigInt(row.seq);
      }
      if(max<=seen.current)return;
      seen.current=max;
      void chatApi(account,route+"/read",{throughSeq:String(max)}).then(()=>{
        if(live)transport.current?.wake();
      }).catch(()=>{if(live)seen.current=BigInt(chat.seen);});
    },{root});
    root.querySelectorAll("[data-incoming]").forEach(node=>observer.observe(node));
    return ()=>{live=false;observer.disconnect();};
  },[account,id,chat,rows,archived,route,menu,offline]);

  async function older(){
    const owner=transport.current;
    if(!more || paging.current || !rows.length)return;
    paging.current=true;
    try {
      const data=await chatApi<Batch>(account,route+"/messages?before="+rows[0].seq);
      if(transport.current!==owner)return;
      anchor.current=scroller.current?.scrollHeight??0;
      setRows(old=>[...data.messages,...old]);setMore(data.more);
    }catch{setError("Не удалось загрузить историю.");}
    finally{paging.current=false;}
  }

  function change(text:string){
    activity.current=Date.now();
    setDrafts(old=>({...old,[id]:text}));
    if(!offline && (!text || Date.now()-typing.current>=3000)){
      typing.current=text?Date.now():0;
      void chatApi(account,route+"/typing",{active:!!text}).catch(()=>{});
    }
  }
  async function send(item:Draft){
    const owner=transport.current;
    bottom.current=true;
    const update=(failed:boolean)=>setQueue(old=>({...old,[id]:[...(old[id]??[]).filter(m=>m.clientMessageId!==item.clientMessageId),{...item,failed}]}));
    update(false);
    if(!item.failed)setDrafts(old=>({...old,[id]:""}));
    try{
      const result=await chatApi<{message:Msg}>(account,route+"/messages",{text:item.text,clientMessageId:item.clientMessageId});
      setQueue(old=>({...old,[id]:(old[id]??[]).filter(m=>m.clientMessageId!==item.clientMessageId)}));
      if(transport.current===owner){
        setRows(old=>old.some(m=>m.id===result.message.id)?old:[...old,result.message].sort((a,b)=>Number(BigInt(a.seq)-BigInt(b.seq))));
        owner?.wake();
      }
    }catch(e){if(e instanceof TypeError)setOffline(true);update(true);}
  }
  async function settings(){
    try{
      await chatApi(account,route+"/settings",archived?{hidden:true}:{muted:!chat?.muted});
      if(archived){
        returnAfterDialog.current=true;
        setList(undefined);
      }else transport.current?.wake();
      setMenu(false);
    }catch{setError("Не удалось изменить настройки.");}
  }

  const alert=offline?<p role="status">Нет сети. Введённый текст останется до закрытия страницы.</p>:error?<p role="alert">{error} <button onClick={()=>reset(n=>n+1)}>Повторить</button></p>:null;
  if(!active)return null;
  if(!id)return <section className="chat-list" data-space-tab="chats">
    <p className="eyebrow">ВАШИ РАЗГОВОРЫ</p><h1>Чаты</h1>{alert}
    {!list&&!error&&<p>Загружаем…</p>}
    {list && list.state!=="ready" && <div className="chat-empty"><h2>{list.state==="no_space"?"Создайте пространство":"Ждём партнёра"}</h2><button onClick={invite}>Перейти в «Мы»</button></div>}
    {list?.items.map((c,i)=><Fragment key={c.id}>
      {c.archived&&!list.items[i-1]?.archived&&<h2>Архив</h2>}
      <button className="chat-row" onClick={()=>open(c.id)}>
        <Portrait chat={c}/><span className="min-w-0 flex-1"><strong>{title(c)}</strong>{c.muted&&!c.archived&&" · Без звука"}<span className="block truncate text-sm">{c.preview||"Начните разговор"}</span></span>
        <span className="text-xs">{day(c.time)}<br/>{time(c.time)} {!!c.unread&&<b>{c.unread}</b>}</span>
      </button></Fragment>)}
    {list?.nextBefore&&<button onClick={()=>setPages(n=>n+1)}>Ещё переписки</button>}
  </section>;
  if(chat?.id!==id)return <section><button onClick={back}>← К чатам</button>{alert||"Загружаем…"}</section>;
  const firstUnread=rows.find(m=>!m.mine && BigInt(m.seq)>BigInt(initialRead));
  return <section className="chat-room" data-space-tab="chats">
    <header><button aria-label="Назад к чатам" onClick={back}>←</button><Portrait chat={chat}/>
      <div className="min-w-0 flex-1"><strong className="block truncate">{title(chat)}</strong>
      {!offline&&chat.typing&&!archived&&<small>печатает…</small>}</div>
      <button aria-label="Меню переписки" onClick={()=>setMenu(true)}>•••</button></header>
    {alert}
    <div ref={scroller} className="chat-history" role="log" aria-label="История сообщений" tabIndex={0} onScroll={e=>{
      const el=e.currentTarget;
      const atEnd=el.scrollHeight-el.scrollTop-el.clientHeight<48;
      bottom.current=atEnd;setAway(!atEnd);activity.current=Date.now();
      if(el.scrollTop<35)void older();
    }}>
      {more&&<button onClick={older}>Ранее</button>}
      {!rows.length&&!pending.length&&<p className="my-auto text-center">Здесь начнётся ваш разговор</p>}
      {rows.map((m,i)=><Fragment key={m.id}>
        {(!i||day(m.createdAt)!==day(rows[i-1].createdAt))&&<p className="chat-day">{day(m.createdAt)}</p>}
        {!archived&&firstUnread===m&&<p className="chat-day">Непрочитанные</p>}
        <article className={m.mine?"mine":""} data-incoming={m.mine?undefined:m.seq}><p>{m.text}</p>
          <small>{time(m.createdAt)} {m.mine&&!archived&&(BigInt(chat.peerSeen)>=BigInt(m.seq)?"Прочитано":BigInt(chat.peerDelivered)>=BigInt(m.seq)?"Доставлено":"Принято сервером")}</small></article>
      </Fragment>)}
      {!archived&&pending.map(m=><article key={m.clientMessageId} className="mine"><p>{m.text}</p>{m.failed?<button onClick={()=>void send(m)}>Ошибка отправки · Повторить</button>:<small>Отправляется…</small>}</article>)}
    </div>
    {away&&<button className="chat-down" onClick={()=>{const el=scroller.current;if(el)el.scrollTop=el.scrollHeight;}}>К последнему ↓</button>}
    {archived?<p className="chat-day">Переписка закрыта · Только чтение</p>:<form onSubmit={e=>{e.preventDefault();if(draft.trim()&&[...draft].length<=8000)void send({text:draft,clientMessageId:crypto.randomUUID(),failed:false});}}>
      <textarea aria-label="Сообщение" rows={2} placeholder="Сообщение…" value={draft} onChange={e=>change(e.target.value)}/>
      <button aria-label="Отправить" disabled={!draft.trim()||[...draft].length>8000}>↑</button>
    </form>}
    {[...draft].length>8000&&<small>Максимум 8 000 символов</small>}
    {menu&&<AppDialog title="Переписка" onClose={()=>setMenu(false)}>
      <p className="my-3 text-sm">Сообщения зашифрованы на сервере TWO. После выхода оба участника сохраняют личный архив.</p>
      <button onClick={()=>void settings()}>{archived?"Скрыть из моего архива":chat.muted?"Включить уведомления":"Отключить уведомления"}</button>
      {!archived&&<p className="text-xs">Сохраняется настройка. Отправка Push для чата пока недоступна.</p>}
    </AppDialog>}
  </section>;
}
