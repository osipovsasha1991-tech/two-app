"use client";
import ReportButton from "./report-button";
import {ChatPhotos,PhotoContext} from "./chat-photo";
import {useConfirmation} from "@/components/confirmation";
import {CardFeed, SmartCard, useShare} from "./smart-cards";
import {labels} from "@/lib/messaging/cards.mjs";
import {mergeRows,snippet,type Chat,type List,type Msg,type Batch} from "@/lib/messaging/offline";
import {useOfflineClient,useOfflineState} from "./offline-provider";
import { useUpdateBlocker } from "../pwa-activity";

import {useCallback,useEffect,useLayoutEffect,useRef,useState,Fragment} from "react";
import {Attach,FileActions,Gallery,type Upload} from "./chat-media";
import Image from "next/image";
import AppDialog from "@/components/app-dialog";
import { FriendsButton } from "./friends";
import { CircleButton } from "./circles";
import {chatApi, MessagingFailure, pollChat} from "@/lib/messaging/transport";

type Props={push:boolean;account:string;active:boolean;badge:(n:number)=>void;invite:()=>void};

type Draft={files:string[];replyId?:string;text:string;clientMessageId:string;failed:boolean};
const emptyRows:Msg[]=[];
const time=(d:string)=>new Date(d).toLocaleTimeString("ru-RU",{hour:"2-digit",minute:"2-digit"});
// Scrolling up by even one compact message should leave follow mode.
const atChatEnd=(el:HTMLDivElement)=>el.scrollHeight-el.scrollTop-el.clientHeight<24;
function day(d:string){
  const date=new Date(d), now=new Date();
  if(date.toDateString()===now.toDateString()) return "Сегодня";
  now.setDate(now.getDate()-1);
  return date.toDateString()===now.toDateString()?"Вчера":date.toLocaleDateString("ru-RU",{dateStyle:"long"});
}
function title(c:Chat){return c.archived?"Архив · "+new Date(c.closedAt).toLocaleDateString("ru-RU"):c.partner||"Партнёр";}
function Portrait({chat}:{chat:Chat}){
  const offline=useOfflineState()?.disconnected;
  return chat.avatar && !chat.archived && !offline ? <Image unoptimized width={46} height={46} className="size-[46px] rounded-full object-cover" alt="" src={"/api/profile/avatar?userId="+chat.avatar}/>:
    <span aria-hidden className="grid size-[46px] shrink-0 place-items-center rounded-full bg-[var(--forest)] font-serif text-white">{title(chat)[0]}</span>;
}

export default function Messenger({account,active,badge:notify,invite,push}:Props){
  const ask = useConfirmation();
  const badge=useCallback((n:number)=>{
    notify(n);
    if(push)void navigator.setAppBadge?.(n).catch(()=>{});
  },[notify,push]);
  const audio=useRef<AudioContext|null>(null);

  useEffect(()=>{
    if(!push)return;
    const unlock=()=>{
      if(!window.AudioContext)return;
      audio.current??=new AudioContext();
      void audio.current.resume().catch(()=>{});
    };

    window.addEventListener("pointerdown",unlock,{once:true});

    return ()=>{window.removeEventListener("pointerdown",unlock);void audio.current?.close();audio.current=null;};
  },[push]);
  const share=useShare();
  const [selected,select]=useState("");
  const id=active?selected:"";
  const client=useOfflineClient();
  const state=useOfflineState();
  const saved=state?.chat;
  const box=saved&&saved.scope.split(":")[0]===account?client?.chat:undefined;
  const [remoteList,setList]=useState<List>();
  const [remoteChat,setChat]=useState<Batch>();
  const [liveRows,setRows]=useState<Msg[]>([]);
  const [photos]=useState(()=>new ChatPhotos());
  const windowCache=useRef<Batch|null>(null);
  useLayoutEffect(()=>{windowCache.current=remoteChat&&!remoteChat.archived?remoteChat:null;},[remoteChat]);
  const [drafts,setDrafts]=useState<Record<string,string>>({});
  const [queue,setQueue]=useState<Record<string,Draft[]>>({});
  const [error,setError]=useState("");
  const [unreachable,setOffline]=useState(false);
  const offline=unreachable||!!state?.disconnected;
  const cached=box?saved?.current:undefined;
  const list=remoteList??(cached?{state:"ready",items:[cached],nextBefore:null}:undefined);
  const localThread=saved?.thread?.id===id?saved.thread:undefined;
  const live=remoteChat?.id===id;
  const chat=live?remoteChat:localThread??(offline&&cached?.id===id?{
    ...cached,cursor:"0",last:"0",peerSeen:"0",peerDelivered:"0",seen:"0",typing:false
  }:undefined);
  const rows=live?liveRows:localThread?.messages??emptyRows;
  const queued=(saved?.pending??[]).filter(p=>p.conversation===id&&!rows.some(m=>m.clientMessageId===p.clientMessageId&&m.mine));
  const [menu,setMenu]=useState(false);
  const [picked,pick]=useState("");
  const [panel,panelSet]=useState<"search"|"pins"|null>(null);
  const [more,setMore]=useState(false);
  const [away,setAway]=useState(false);
  const scroller=useRef<HTMLDivElement>(null);
  const transport=useRef<ReturnType<typeof pollChat>|null>(null);
  const activity=useRef(0);
  const typing=useRef(0);
  const returnAfterDialog=useRef(false);
  const bottom=useRef(true);
  const followedTop=useRef(0);
  const followEnd=useCallback((el:HTMLDivElement)=>{
    el.scrollTop=el.scrollHeight;
    followedTop.current=el.scrollTop;
  },[]);
  const anchor=useRef(0);
  const [initialRead,setInitialRead]=useState("0");
  const delivered=useRef(BigInt(0));
  const seen=useRef(BigInt(0));
  const viewed=useRef(new Set<string>());
  const paging=useRef(false);
  const [refresh,reset]=useState(0);
  const [archivePages,setPages]=useState(1);
  const route="conversations/"+id;
  const [editing,editSet]=useState<Msg>();
  const [editedText,setEditedText]=useState("");
  const [pins,setPins]=useState<Msg[]>([]);
  const [query,querySet]=useState("");
  const [matches,results]=useState<Msg[]>([]);
  const [next,nextSet]=useState<string|null>(null);
  const [busy,working]=useState(false);
  const searchRequest=useRef<AbortController|null>(null);
  const [reply,replySet]=useState<Msg>();
  const [uploads,uploadSet]=useState<Upload[]>([]);
  const [clientId,setClientId]=useState("");
  const [batch,advance]=useState(0);
  const [highlight,highlightSet]=useState("");
  const [saving,setSaving]=useState(false);
  const draft=editing?editedText:drafts[id]??"";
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
      photos.clear();windowCache.current=null;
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
  },[badge,photos]);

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
    if(!box)return;
    return box.listen((conversation,message)=>{
      if(id===conversation){
        setRows(old=>mergeRows(old,[],[message]));
        transport.current?.wake();
      }else if(active&&!id)transport.current?.wake();
    });
  },[active,id,box]);

  useEffect(()=>{
    // The mounted account keeps its merged history across tab changes.
    // Reconcile edits and deletions using the last verified cursor.
    const saved=windowCache.current;
    const resume=!!id && saved?.id===id;
    let cursor=resume?saved.cursor:"", revision=resume?saved.revision:"0";
    if(resume){bottom.current=true;anchor.current=0;}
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
        return push?8000:30000;
      }
      // Resolve the account-bound store before publishing any history. The
      // first response may otherwise beat the offline session handshake.
      const store=await client?.chatFor(account);
      if(cancelled||signal.aborted)return 5000;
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
          const current=data.items.find(c=>!c.archived);
          await store?.rememberList(current);
          if(cancelled||signal.aborted)return 5000;
          if(store&&current&&store.snapshot?.thread?.id!==current.id) {
            void chatApi<Batch>(account,"conversations/"+current.id+"/messages",undefined,signal)
              .then(page=>{if(!cancelled)store.remember(page,true);}).catch(()=>{});
          }
          const hint=new URLSearchParams(location.search).get("push");
          if(hint){
            history.replaceState({...history.state,twoChat:null},"","/space?tab=chats");
            const target=data.items.find(c=>!c.archived&&c.hint===hint);
            if(target)open(target.id);
            else {setList(data);setError("Переписка больше недоступна.");return 5000;}
          }
          setList(data);badge(data.items.reduce((n,c)=>n+c.unread,0));setError("");
        }
        return 5000;
      }
      const result=await get<Batch>(cursor?"sync?conversation="+id+"&cursor="+cursor+"&revision="+revision:route+"/messages");
      if(cancelled || signal.aborted) return 5000;
      const initial=!cursor;
      await store?.remember(result,initial);
      if(cancelled||signal.aborted)return 5000;
      if(initial){
        viewed.current.clear();
        bottom.current=true;anchor.current=0;activity.current=Date.now();setAway(false);
        setInitialRead(result.seen);seen.current=BigInt(result.seen);delivered.current=BigInt(0);
        setMore(result.more);
      }
      cursor=result.cursor;
      revision=result.revision;
      if(result.pins)setPins(result.pins);
      if(result.changes?.length){
        const changed=new Map(result.changes.map(m=>[m.id,m]));
        setRows(old=>mergeRows(old,result.changes,[]));

        results(old=>old.filter(m=>!changed.has(m.id)&&!(m.replyId&&changed.has(m.replyId))));
        replySet(old=>old&&changed.has(old.id)?(changed.get(old.id)?.deleted?undefined:changed.get(old.id)):old);
        editSet(old=>old&&changed.get(old.id)?.deleted?undefined:old);
      }
      setError("");
      setChat(result);
      const ctx=audio.current;
      if(!initial&&ctx?.state==="running"&&!document.hidden&&document.hasFocus()&&result.soundAllowed&&result.messages.some(m=>!m.mine&&!m.deleted)){
        const tone=ctx.createOscillator(),gain=ctx.createGain();
        tone.frequency.value=620;gain.gain.value=0.035;
        gain.gain.exponentialRampToValueAtTime(0.001,ctx.currentTime+0.12);
        tone.connect(gain).connect(ctx.destination);tone.start();tone.stop(ctx.currentTime+0.13);
      }
      if(initial||result.messages.length) {
        setRows(old=>initial?result.messages:mergeRows(old,[],result.messages));
        setQueue(old=>({...old,[id]:(old[id]??[]).filter(m=>!result.messages.some(row=>row.clientMessageId===m.clientMessageId))}));
      }
      if(result.archived){
        editSet(undefined);setEditedText("");replySet(undefined);uploadSet([]);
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
      if(e instanceof MessagingFailure && (e.message==="resync_required" || [403,404].includes(e.status))){
        cursor="";revision="0";photos.clear();windowCache.current=null;
        setChat(undefined);setRows([]);setPins([]);
        if(e.message==="resync_required")return;
        if(id)client?.chat?.close(id);
      }
      setError(e instanceof MessagingFailure && e.status===429?"Слишком много запросов. Подождите немного.":"Не удалось обновить чат.");
    });
    transport.current=run;
    return ()=>{
      cancelled=true;run.stop();
      if(id && typing.current) void chatApi(account,route+"/typing",{active:false}).catch(()=>{});
      typing.current=0;
    };
  },[account,id,active,badge,route,refresh,archivePages,push,photos,client]);

  useLayoutEffect(()=>{
    const el=scroller.current;
    if(!el || chat?.id!==id) return;
    const viewport=window.visualViewport;
    function resize(){
      document.documentElement.style.setProperty("--chat-h",(viewport?.height??innerHeight)+"px");
      document.documentElement.style.setProperty("--chat-y",(viewport?.offsetTop??0)+"px");
    }
    resize();
    viewport?.addEventListener("resize",resize);
    viewport?.addEventListener("scroll",resize);
    window.addEventListener("resize",resize);
    return ()=>{
      viewport?.removeEventListener("resize",resize);
      viewport?.removeEventListener("scroll",resize);
      window.removeEventListener("resize",resize);
      document.documentElement.style.removeProperty("--chat-h");
      document.documentElement.style.removeProperty("--chat-y");
    };
  },[id,chat?.id]);

  useLayoutEffect(()=>{
    const el=scroller.current;
    if(!el || chat?.id!==id)return;
    // The keyboard and multiline drafts change the viewport. Media and smart
    // cards can change scrollHeight without resizing the history itself.
    const observer=new ResizeObserver(()=>{
      if(bottom.current && !anchor.current)followEnd(el);
    });
    observer.observe(el);
    el.querySelectorAll(".chat-files, .two-card").forEach(node=>observer.observe(node));
    return ()=>observer.disconnect();
  },[id,chat?.id,rows,followEnd]);

  useLayoutEffect(()=>{
    const el=scroller.current;
    if(!el)return;
    if(anchor.current){el.scrollTop+=el.scrollHeight-anchor.current;anchor.current=0;}
    else if(bottom.current) followEnd(el);
  },[rows,pending.length,queued.length,id,followEnd]);

  useEffect(()=>{
    const root=scroller.current;
    if(!root || !live || !id || remoteChat?.id!==id || archived || menu || offline || picked || panel)return;
    let observing=true;
    const observer=new IntersectionObserver(entries=>{
      if(document.hidden || !observing || !document.hasFocus() || document.querySelector(".two-dialog-backdrop"))return;
      let max=seen.current;
      for(const entry of entries){
        if(!entry.isIntersecting || entry.intersectionRect.height<1)continue;
        viewed.current.add((entry.target as HTMLElement).dataset.incoming!);
      }
      for(const row of rows){
        if(row.deleted||row.mine || BigInt(row.seq)<=max)continue;
        if(!viewed.current.has(row.seq))break;
        max=BigInt(row.seq);
      }
      if(max<=seen.current)return;
      seen.current=max;
      void chatApi(account,route+"/read",{throughSeq:String(max)}).then(()=>{
        if(observing)transport.current?.wake();
      }).catch(()=>{if(observing)seen.current=BigInt(remoteChat.seen);});
    },{root});
    root.querySelectorAll("[data-incoming]").forEach(node=>observer.observe(node));
    return ()=>{observing=false;observer.disconnect();};
  },[live,account,id,remoteChat,rows,archived,route,menu,offline,picked,panel]);

  async function older(){
    const owner=transport.current;
    if(offline||!more || paging.current || !rows.length)return;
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
    if(editing){setEditedText(text);return;}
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
      const result=await chatApi<{message:Msg}>(account,route+"/messages",{text:item.text,clientMessageId:item.clientMessageId,replyId:item.replyId,files:item.files});
      setQueue(old=>({...old,[id]:(old[id]??[]).filter(m=>m.clientMessageId!==item.clientMessageId)}));
      if(transport.current===owner){
        setRows(old=>old.some(m=>m.id===result.message.id)?old:[...old,result.message].sort((a,b)=>Number(BigInt(a.seq)-BigInt(b.seq))));
        owner?.wake();
      }
    }catch(e){
      if(e instanceof MessagingFailure && e.message==="unsafe_content") {
        setQueue(old=>({...old,[id]:(old[id]??[]).filter(m=>m.clientMessageId!==item.clientMessageId)}));
        setDrafts(old=>({...old,[id]:old[id]||item.text}));
        setError("Уберите угрозы или оскорбления из сообщения.");
      } else { if(e instanceof TypeError)setOffline(true);update(true); }
    }
  }
  async function settings(hours=0){
    try{
      await chatApi(account,route+"/settings",archived?{hidden:true}:{muted:hours>0||!chat?.muted,...(hours?{hours}:{})});
      if(archived){
        returnAfterDialog.current=true;
        setList(undefined);
      }else transport.current?.wake();
      setMenu(false);
    }catch{setError("Не удалось изменить настройки.");}
  }

  useUpdateBlocker(saving || busy || !!editing || !!reply || uploads.length > 0 ||
    Object.values(drafts).some(Boolean) || Object.values(queue).some(items => items.length > 0));
  const hold=useRef<number>(0);
  const focused=rows.find(m=>m.id===picked);
  const field=useRef<HTMLTextAreaElement|null>(null);
  const [clears,resetUndo]=useState(0);
  const restoreFocus=useRef(false);
  // WebKit can offer the previous text to an empty editor. Detach that editor
  // on clear/send, keeping the next draft and other controls independent.
  const bindField=useCallback((node:HTMLTextAreaElement|null)=>{
    field.current=node;
    if(!node)return;
    const beforeInput=(event:InputEvent)=>{
      if(event.inputType==="historyUndo"&&!event.isComposing&&!node.value.trim())event.preventDefault();
    };
    node.addEventListener("beforeinput",beforeInput);
    if(restoreFocus.current)node.focus({preventScroll:true});
    restoreFocus.current=false;
    return ()=>{
      node.removeEventListener("beforeinput",beforeInput);
      field.current=null;
    };
  },[]);
  useLayoutEffect(()=>{
    const node=field.current;
    if(!node)return;
    node.style.height="auto";
    node.style.height=Math.min(116,node.scrollHeight)+"px";
  },[draft,id,editing,batch,clears]);
  useEffect(()=>{
    queueMicrotask(()=>{pick("");panelSet(null);replySet(undefined);editSet(undefined);setEditedText("");uploadSet([]);setPins([]);querySet("");results([]);nextSet(null);working(false);});
    return ()=>searchRequest.current?.abort();
  },[id]);
  async function act(m:Msg,op:string,extra:object={}){
    try{
      await chatApi(account,route+"/actions",{messageId:m.id,version:m.version,op,...extra});
      pick("");transport.current?.wake();return true;
    }catch{setError("Изменения не сохранены. Проверьте версию сообщения и подключение.");pick("");return false;}
  }
  async function search(before:string|null=null){
    searchRequest.current?.abort();
    const req=searchRequest.current=new AbortController();
    working(true);
    try{
      const data=await chatApi<{items:Msg[];before:string|null}>(account,route+"/search",{query,before},req.signal);
      if(!req.signal.aborted){results(old=>before?[...old,...data.items]:data.items);nextSet(data.before);}
    }catch{if(!req.signal.aborted){panelSet(null);setError("Поиск недоступен.");}}
    finally{if(!req.signal.aborted)working(false);}
  }
  function closePanel(){
    searchRequest.current?.abort();
    working(false);
    panelSet(null);
  }
  async function jump(mid:string){
    closePanel();
    const owner=transport.current;
    let before=rows[0]?.seq;
    let found=rows.some(m=>m.id===mid);
    try{
      while(!offline&&!found && before && before!=="1" && owner===transport.current){
        const data=await chatApi<Batch>(account,route+"/messages?before="+before);
        if(owner!==transport.current||!data.messages.length)break;
        before=data.messages[0].seq;
        found=data.messages.some(m=>m.id===mid);
        setRows(old=>[...new Map([...data.messages,...old].map(m=>[m.id,m])).values()]);
        setMore(data.more);
        if(!data.more)break;
      }
      if(owner!==transport.current)return;
      if(!found)throw Error();
      bottom.current=false;
      highlightSet(mid);
      requestAnimationFrame(()=>requestAnimationFrame(()=>document.getElementById("msg-"+mid)?.scrollIntoView({block:"center"})));
      setTimeout(()=>highlightSet(""),2500);
    }catch{setError("Сообщение недоступно.");}
  }
  const canSend=(u:Upload)=>u.state==="Готово"||!!box&&(offline||u.state==="На устройстве");
  async function submit(){
    if(saving||[...draft].length>8000||uploads.some(u=>!canSend(u))||editing&&offline)return;
    if(editing){
      if(draft.trim()||editing.files.length||editing.card){
        setSaving(true);
        void act(editing,"edit",{text:draft.trim()?draft:""}).then(ok=>{
          if(ok)editSet(old=>old===editing?undefined:old);
        }).finally(()=>setSaving(false));
      }
      return;
    }
    if(!draft.trim()&&!uploads.length)return;
    restoreFocus.current=document.activeElement===field.current;
    const outgoing={text:draft.trim()?draft:"",clientMessageId:uploads.length?clientId:crypto.randomUUID(),replyId:reply?.id};
    setSaving(true);
    bottom.current=true;
    try{
      const sender=await client?.chatFor(account);
      if(!sender){
        if(offline){setError("Для первой отправки с этого устройства нужен интернет.");return;}
        void send({...outgoing,failed:false,files:uploads.map(u=>u.id!)});
      }else{
        await sender.enqueue({...outgoing,conversation:id},uploads.map(u=>({file:u.file,id:u.state==="Готово"?u.id:undefined})));
        setDrafts(old=>old[id]===draft?{...old,[id]:""}:old);
      }
      setError("");
    }catch{
      setError("Не удалось сохранить сообщение. Проверьте свободное место и повторите попытку.");
      return;
    }finally{setSaving(false);}
    replySet(undefined);uploadSet([]);advance(n=>n+1);
  }

  function status(m:Msg){
    const read=BigInt(chat!.peerSeen)>=BigInt(m.seq),received=BigInt(chat!.peerDelivered)>=BigInt(m.seq);
    const label=read?"Прочитано":received?"Доставлено":"Принято сервером";
    return <span className={read?"chat-seen":""} title={label}><span aria-hidden>{read||received?"✓✓":"✓"}</span><span className="sr-only">{label}</span></span>;
  }

  const alert=offline?<p role="status" className="px-2 py-1 text-center text-xs text-[var(--muted)]">
    {error&&error!=="Не удалось обновить чат."?error:box?"Нет сети · Отправим сообщения при подключении":"Нет сети · Для первого открытия чата нужен интернет"}
  </p>:error?<p role="alert">{error} <button onClick={()=>reset(n=>n+1)}>Повторить</button></p>:null;
  if(!active)return null;
  if(!id)return <section className="chat-list" data-space-tab="chats">
    <p className="eyebrow">ВАШИ РАЗГОВОРЫ</p><h1>Чаты</h1>{alert}
    <FriendsButton/><CircleButton/>
    {!list&&(offline?<p>Сначала откройте переписку с интернетом.</p>:!error&&<p>Загружаем…</p>)}
    {list && list.state!=="ready" && <div className="chat-empty"><h2>{list.state==="no_space"?"Создайте пространство":"Ждём партнёра"}</h2><button onClick={invite}>Перейти в «Мы»</button></div>}
    {list?.items.map((c,i)=><Fragment key={c.id}>
      {c.archived&&!list.items[i-1]?.archived&&<h2>Архив</h2>}
      <button className="chat-row" onClick={()=>open(c.id)}>
        <Portrait chat={c}/><span className="min-w-0 flex-1"><strong>{title(c)}</strong>{!c.archived&&<small className="block">Ваш партнёр <svg aria-label="Закреплено" role="img" className="inline-block text-[var(--gold)]" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M13 3l8 8-4 1-4 4v4l-9-9h4l4-4z M9 15l-6 6"/></svg></small>}{c.muted&&!c.archived&&" · Без звука"}<span className="block truncate text-sm">{saved?.pending.some(p=>p.conversation===c.id)?"Есть неотправленные сообщения":c.preview||"Начните разговор"}</span></span>
        <span className="text-xs">{day(c.time)}<br/>{time(c.time)} {!!c.unread&&<b>{c.unread}</b>}</span>
      </button></Fragment>)}
    {!offline&&list?.nextBefore&&<button onClick={()=>setPages(n=>n+1)}>Ещё переписки</button>}
  </section>;
  if(chat?.id!==id)return <section><button onClick={back}>← К чатам</button>{alert||"Загружаем…"}</section>;
  const firstUnread=rows.find(m=>!m.deleted&&!m.mine && BigInt(m.seq)>BigInt(initialRead));
  return <PhotoContext.Provider value={archived?null:photos}><section className="chat-room" data-space-tab="chats">
    <header><button aria-label="Назад к чатам" onClick={back}>←</button><Portrait chat={chat}/>
      <div className="min-w-0 flex-1"><strong className="block truncate">{title(chat)}</strong>
      {!offline&&chat.typing&&!archived&&<small>печатает…</small>}</div>
      {(away || BigInt(chat.cursor)<BigInt(chat.last))&&<button type="button" className="chat-down" aria-label="К последнему сообщению" title="К последнему сообщению"
        onMouseDown={event=>event.preventDefault()}
        onClick={()=>{
          const el=scroller.current;
          if(!el)return;
          anchor.current=0;bottom.current=true;followEnd(el);setAway(false);
          if(BigInt(chat.cursor)<BigInt(chat.last))transport.current?.wake();
          requestAnimationFrame(()=>{if(scroller.current===el && bottom.current)followEnd(el);});
        }}>
        <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor"
          strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3v13m-5-5 5 5 5-5M5 21h14"/></svg>
      </button>}
      <button disabled={offline} aria-label="Поиск" onClick={()=>panelSet("search")}><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="10" cy="10" r="7"/><path d="M15 15l6 6"/></svg></button>
      <button disabled={offline} aria-label="Меню переписки" onClick={()=>setMenu(true)}>•••</button></header>
    {alert}
    {!!pins.length&&<button className="chat-quote" onClick={()=>panelSet("pins")}>Закреплено · {pins.length} — {snippet(pins[0])}</button>}
    <CardFeed key={id} account={account} chat={offline||archived?"":id}><div ref={scroller} className="chat-history" role="log" aria-label="История сообщений" tabIndex={0} onScroll={e=>{
      const el=e.currentTarget;
      const atEnd=atChatEnd(el);
      // A queued scroll from followEnd can arrive after the viewport shrinks
      // but before ResizeObserver re-pins it. No movement means no reader scroll.
      if(bottom.current && !atEnd && Math.abs(el.scrollTop-followedTop.current)<1)return;
      if(atEnd)followedTop.current=el.scrollTop;
      bottom.current=atEnd;setAway(!atEnd);activity.current=Date.now();
      if(el.scrollTop<35)void older();
    }}>
      {!offline&&more&&<button onClick={older}>Ранее</button>}
      {!rows.length&&!pending.length&&!queued.length&&<p className="my-auto text-center">{offline&&!localThread?"На устройстве пока нет истории сообщений":"Здесь начнётся ваш разговор"}</p>}
      {rows.map((m,i)=>m.hidden?null:<Fragment key={m.id}>
        {(!i||day(m.createdAt)!==day(rows[i-1].createdAt))&&<p className="chat-day">{day(m.createdAt)}</p>}
        {!archived&&firstUnread===m&&<p className="chat-day chat-unread">Новые сообщения</p>}
        {!m.hidden&&<article id={"msg-"+m.id} className={(m.mine?"mine ":"")+(highlight===m.id?"lit":"")} data-incoming={m.mine||m.deleted?undefined:m.seq}
          onContextMenu={e=>{if(!m.deleted){e.preventDefault();pick(m.id);}}}
          onPointerDown={e=>{if(!m.deleted&&e.pointerType==="touch")hold.current=window.setTimeout(()=>pick(m.id),550);}}
          onPointerUp={()=>clearTimeout(hold.current)} onPointerCancel={()=>clearTimeout(hold.current)} onPointerMove={()=>clearTimeout(hold.current)}>
          {m.deleted?<p>Сообщение удалено</p>:<>
            {m.replyId&&<button className="chat-quote" disabled={!m.quote} onClick={()=>void jump(m.replyId!)}>{m.quote?(m.quote.mine?"Вы · ":"Партнёр · ")+m.quote.text:"Сообщение недоступно"}</button>}
            {m.files.length>0&&(offline?<small>{m.files.map(f=>f.name).join(", ")} · Для просмотра нужен интернет</small>:<Gallery files={m.files} chat={id}/>)}
            {m.card&&(offline?<small>{labels[m.card.type as keyof typeof labels]} · Для просмотра нужен интернет</small>:<SmartCard card={m.card} id={m.id}/>)}
            <div className="chat-meta">
              {m.text&&<p>{m.text}</p>}
              {[...new Set(m.reactions.map(r=>r.symbol))].map(symbol=>{
                const group=m.reactions.filter(r=>r.symbol===symbol);
                return <button key={symbol} title={group.map(r=>r.mine?"Вы":"Партнёр").join(", ")} onClick={()=>pick(m.id)}>{symbol} {group.length}</button>;
              })}
              <button type="button" className="chat-stamp" aria-label="Действия сообщения" title="Действия сообщения"
                aria-haspopup="dialog" aria-describedby={"stamp-"+m.id} onClick={()=>pick(m.id)}>
                <small id={"stamp-"+m.id}>{m.pinned&&"Закреплено · "}{m.version>1&&"Изменено · "}
                  <span>{time(m.createdAt)} {m.mine&&!archived&&status(m)}</span>
                </small>
              </button>
            </div>
          </>}
        </article>}
      </Fragment>)}
      {queued.map(m=><article key={m.clientMessageId} className="mine" data-chat-pending="">
        {m.replyId&&<small>Ответ на сообщение</small>}
        {m.card&&<small>{labels[m.card.type as keyof typeof labels]}</small>}
        {m.text&&<p>{m.text}</p>}
        {m.uploads.map(file=><small key={file.slot} className="block break-all">{file.name}</small>)}
        <small role="status">{time(m.createdAt)} · {m.error?"Не отправлено · "+m.error:offline||box?.waiting?
          "Ожидает отправки":box?.sending===m.clientMessageId?"Отправляется…":"В очереди"}</small>
        <div className="flex flex-wrap gap-3 text-xs">
          {m.error&&!archived&&<button type="button" className="min-h-11 underline" onClick={()=>void box?.resolve(m,true)}>Повторить</button>}
          {(!m.attempted||m.error)&&<button type="button" className="min-h-11 underline" onClick={()=>void box?.resolve(m,false)}>Отменить отправку</button>}
        </div>
      </article>)}
      {!archived&&pending.map(m=><article key={m.clientMessageId} className="mine">{m.text&&<p>{m.text}</p>}{m.files.length>0&&<small>Вложений · {m.files.length}</small>}{m.failed?<button onClick={()=>void send(m)}><span aria-hidden>⚠ </span>Ошибка отправки · Повторить</button>:<small role="status"><span aria-hidden>◷</span><span className="sr-only">Отправляется</span></small>}</article>)}
    </div>
    </CardFeed>
    {!archived&&(reply||editing)&&<div className="chat-mode"><span className="truncate">{editing?"Изменение":reply?.mine?"Вы":"Партнёр"} · {snippet((editing||reply)!)}</span>
      <button onClick={()=>{if(editing)change("");editSet(undefined);replySet(undefined);}}>Отмена</button></div>}
    {archived?<p className="chat-day">Переписка закрыта · Только чтение</p>:<form className="chat-compose" onSubmit={e=>{e.preventDefault();submit();}}>
      {!editing&&<Attach defer={!!box&&offline} share={!offline&&share&&!uploads.length?()=>share({chat:id,replyId:reply?.id,sent:()=>{replySet(undefined);bottom.current=true;transport.current?.wake();}}):undefined} key={id+batch} account={account} route={route} change={(files,cid)=>{uploadSet(files);setClientId(cid);}}/>}
      <textarea key={JSON.stringify([id,editing?.id,batch,clears])} ref={bindField} disabled={saving&&!!editing}
        aria-label="Сообщение" rows={1} placeholder="Сообщение…" value={draft}
        onChange={e=>{
          const value=e.currentTarget.value;
          if(!value && draft && !(e.nativeEvent as InputEvent).isComposing){
            restoreFocus.current=document.activeElement===e.currentTarget;
            resetUndo(n=>n+1);
          }
          change(value);
        }}
        onKeyDown={e=>{
          if(e.nativeEvent.isComposing)return;
          if((e.metaKey||e.ctrlKey)&&!e.shiftKey&&(e.code==="KeyZ"||e.key==="z")&&!e.currentTarget.value.trim())e.preventDefault();
          if(e.key==="Enter"&&!e.shiftKey&&matchMedia("(pointer:fine)").matches){e.preventDefault();submit();}
        }}/>
      {(editing||draft.trim()||uploads.length>0)&&<button aria-label={editing?"Сохранить":"Отправить"} disabled={saving||uploads.some(u=>!canSend(u))||!!editing&&offline||[...draft].length>8000||(!draft.trim()&&!uploads.length&&!editing?.files.length&&!editing?.card)}>↑</button>}
    </form>}
    {panel&&<AppDialog title={panel==="search"?"Поиск":"Закреплённые сообщения"} onClose={closePanel}>
      {panel==="search"&&<form onSubmit={e=>{e.preventDefault();void search();}}><input placeholder="Текст или имя файла" className="min-w-0 flex-1" maxLength={128} value={query} onChange={e=>{searchRequest.current?.abort();querySet(e.target.value);results([]);nextSet(null);working(false);}}/><button disabled={!query.trim()||busy}>Найти</button></form>}
      {(panel==="search"?matches:pins).map(m=>{
        const needle=query.trim().normalize().toLowerCase();
        const text=panel==="search"?[m.text,...m.files.map(f=>f.name)].map(t=>t.normalize()).find(t=>t.toLowerCase().includes(needle))||snippet(m):snippet(m);
        const offset=panel==="search"?text.toLowerCase().indexOf(needle):-1;
        return <button className="chat-result" key={m.id} onClick={()=>void jump(m.id)}>{day(m.createdAt)} · {offset<0?text:<>{text.slice(Math.max(0,offset-35),offset)}<mark>{text.slice(offset,offset+needle.length)}</mark>{text.slice(offset+needle.length,offset+needle.length+35)}</>}</button>;
      })}
      {panel==="search"&&(busy?"Ищем…":<>{!matches.length&&<p>Нет результатов в проверенной части истории</p>}{next&&<button onClick={()=>void search(next)}>Продолжить поиск · ещё 40</button>}</>)}
    </AppDialog>}
    {focused&&!focused.deleted&&<AppDialog title="Сообщение" onClose={()=>pick("")}>
      <div className="chat-options">
      {!archived&&<>
        {!offline&&<div className="flex flex-wrap">{["❤️","👍","😍","😂","🔥","🥰","😢","😮","👏","💚","🙏","🎉"].map(symbol=>{
          const mine=focused.reactions.some(r=>r.mine&&r.symbol===symbol);
          return <button key={symbol} aria-pressed={mine} onClick={()=>void act(focused,"reaction",{symbol:mine?"":symbol})}>{symbol}</button>;
        })}</div>}
        {focused.reactions.map((r,i)=><span key={i}>{r.mine?"Вы":"Партнёр"} {r.symbol} </span>)}
        {!editing&&<button onClick={()=>{replySet(focused);pick("");}}>Ответить</button>}
        {!offline&&focused.mine&&!uploads.length&&<button onClick={()=>{replySet(undefined);editSet(focused);setEditedText(focused.text);pick("");}}>Изменить</button>}
        {!offline&&<button onClick={()=>void act(focused,focused.pinned?"unpin":"pin")}>{focused.pinned?"Открепить":"Закрепить"}</button>}
        {!offline&&<button onClick={()=>void act(focused,"hide")}>Удалить у себя</button>}
        {!offline&&focused.mine&&<button onClick={async()=>{if(await ask("Удалить у всех","Сообщение исчезнет из переписки обоих участников."))void act(focused,"delete");}}>Удалить у всех</button>}
      </>}
      {!offline && !focused.mine && !focused.deleted && <ReportButton key={focused.id} id={focused.id} kind="message"/>}
      {!!focused.text&&<button onClick={()=>{void navigator.clipboard.writeText(focused.text).catch(()=>setError("Не удалось скопировать"));pick("");}}>Копировать текст</button>}
      {!offline&&focused.files.map(f=><FileActions key={f.id} chat={id} file={f}/>)}
      </div>
    </AppDialog>}
    {[...draft].length>8000&&<small>Максимум 8 000 символов</small>}
    {menu&&<AppDialog title="Переписка" onClose={()=>setMenu(false)}>
      <FriendsButton onOpen={()=>setMenu(false)}/><CircleButton onOpen={()=>setMenu(false)}/>
      <p className="my-3 text-sm">Сообщения зашифрованы на сервере TWO. После выхода оба участника сохраняют личный архив.</p>
      <button onClick={()=>void settings()}>{archived?"Скрыть из моего архива":chat.muted?"Включить уведомления":"Отключить уведомления"}</button>
      {!archived&&push&&<div className="mt-2 flex flex-wrap gap-2">{[1,8,24].map(h=><button key={h} className="min-h-11 rounded-full border border-[var(--line)] px-3 text-xs" onClick={()=>void settings(h)}>Без звука на {h} ч</button>)}</div>}
    </AppDialog>}
  </section></PhotoContext.Provider>;
}
