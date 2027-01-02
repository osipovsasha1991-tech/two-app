"use client";

import {useEffect,useRef,useState,type ReactNode} from "react";
import Image from "next/image";
import {useOfflineClient,useOfflineState} from "./offline-provider";
import {useOfflineAsset} from "./offline-asset";

function Picture({src,...props}:React.ComponentProps<typeof Image>&{src:string}){
  const {url,loading}=useOfflineAsset(src);
  return url?<Image {...props} src={url} alt={props.alt}/>:<small>{loading?"Загружаем…":"Нет копии"}</small>;
}
import AppDialog from "@/components/app-dialog";
import s from "./friends.module.css";

const kinds={event:"Встреча",poll:"Когда всем удобно?",direct:"Личный чат",group:"Групповой чат",album:"Общий альбом",
  trip:"Поездка",list:"Кто что берёт?",gifts:"Подарки",cost:"Общие расходы"};
type Kind=keyof typeof kinds;
type Start={kind?:Kind;title?:string;date?:string;album?:string;room?:string};
export type Person={id:string;name:string;ownPartner?:boolean;partnerId?:string;chatting?:boolean;answer?:string;votes?:string[]};
type Entry={id:string;title?:string;author?:string};
export type Options={account:string;ready:boolean;friends:Person[];albums:Entry[];images:Entry[];wishes:Entry[];lists:Entry[]};
export type Room={access?:string;id:string;kind:Kind;title:string;seat:string;organizer:string;version:number;place:string;dates:string[];votes:string[];
  owner:boolean;answer:string;chatting:boolean;additions:boolean;future:boolean;unread:boolean};
export type Note={id:string;kind:string;author:string;text:string;marks:string[];amount?:number;time:string};
export type Detail={guests:Person[];members:Person[];notes:Note[];photos:Entry[];debts:{from:string;to:string;amount:number}[]};
export type Board={queued?:boolean;account:string;rooms:Room[];current?:string;detail?:Detail};
type Command=Record<string,unknown>;
type Send=(command:Command,confirm?:string)=>Promise<boolean>;
const label=(date:string)=>new Date(date).toLocaleString("ru-RU",{dateStyle:"medium",timeStyle:"short"});
const when=(value:string)=>{
  const date=new Date(value);
  return Number.isFinite(date.getTime())?new Date(date.getTime()-60000*date.getTimezoneOffset()).toISOString().slice(0,16):"";
};
const instant=(value:string)=>new Date(value).toISOString();
const money=(value:number)=>(value/100).toLocaleString("ru-RU",{style:"currency",currency:"RUB"});
const status=(value:string,event:boolean)=>({waiting:"Ожидает ответа",yes:event?"Иду":"Участвует",maybe:"Пока не знаю",no:event?"Не смогу":"Отказ"}[value]);
const api="/api/circles";
async function get<T>(request:(path:string,init?:RequestInit)=>Promise<Response>,suffix:string,body?:Command):Promise<T>{
  const response=await request(api+suffix,{cache:"no-store",...(body?{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}:{})});
  const data=await response.json();
  if(!response.ok)throw new Error(data?.error||"Не удалось обновить раздел.");
  // Guest data is optional on the calendar. A partial or older response must
  // never replace the user's own calendar, including when switching accounts.
  const arrays: string[]=suffix.startsWith("?options=")?["friends","albums","images","lists","wishes"]:["rooms"];
  if(!data||typeof data.account!=="string"||arrays.some(key=>!Array.isArray(data[key])))
    throw Error("Раздел временно недоступен. Обновите страницу.");
  return data;
}
export function CircleButton({start={},children,onOpen}:{start?:Start;children?:ReactNode;onOpen?:()=>void}){
  return <button type="button" className={children?s.inline:s.open} onClick={()=>{
    onOpen?.();window.dispatchEvent(new CustomEvent("two:circle",{detail:start}));
  }}>{children||"В кругу друзей"}</button>;
}
export function CircleRoot({account}:{account?:string}){
  const [start,set]=useState<Start>();
  useEffect(()=>{
    const open=(e:Event)=>set((e as CustomEvent).detail);
    window.addEventListener("two:circle",open);
    return ()=>window.removeEventListener("two:circle",open);
  },[]);
  return start?<Panel account={account} start={start} close={()=>set(undefined)}/>:null;
}
export function GuestEvents({day}:{day:string}){
  const request=useOfflineClient()?.request??fetch;
  const [rooms,set]=useState<Room[]>([]);
  useEffect(()=>{
    let generation=0;
    const refresh=()=>{
      const id=++generation;
      void get<Board>(request,"").then(b=>{if(id===generation)set(b.rooms)}).catch(()=>{if(id===generation)set([])});
    };
    refresh();
    window.addEventListener("two:circle-update",refresh);
    window.addEventListener("focus",refresh);
    window.addEventListener("online",refresh);
    return ()=>{generation++;window.removeEventListener("two:circle-update",refresh);window.removeEventListener("focus",refresh);window.removeEventListener("online",refresh)};
  },[request]);
  return rooms.filter(r=>r?.kind==="event"&&r.answer==="yes"&&Array.isArray(r.dates)&&typeof r.dates[0]==="string"&&when(r.dates[0]).startsWith(day)).map(r=>
    <div key={r.id} className={s.person}><b>{r.title}</b><p>{label(r.dates[0])} · {r.organizer}</p>
      <CircleButton start={{room:r.id}}>Открыть встречу</CircleButton></div>);
}

function Panel({account,start,close}:{account?:string;start:Start;close:()=>void}){
  const request=useOfflineClient()?.request??fetch;
  const state=useOfflineState();
  const [board,setBoard]=useState<Board>();
  const [options,setOptions]=useState<Options>();
  const [create,setCreate]=useState(!!start.kind);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const sequence=useRef(0);
  const expected=useRef(account);
  const attempt=useRef<{data:string;id:string}|undefined>(undefined);
  const room=board?.rooms.find(r=>r.id===board.current);
  const current=board?.current;
  async function load(id?:string,command?:Command,quiet=false){
    const version=++sequence.current;
    if(!quiet){setBusy(true);setError("");setNotice("")}
    try{
      const next=await get<Board>(request,id?"?room="+id:"",command);
      if(version!==sequence.current)return false;
      if(expected.current&&next.account!==expected.current){setBoard(undefined);setOptions(undefined);throw Error("Аккаунт изменился. Откройте раздел заново.")}
      expected.current=next.account;
      if(!options||!id&&!command&&!quiet){
        const sources=await get<Options>(request,"?options=1");
        if(version!==sequence.current)return false;
        if(sources.account!==next.account)throw Error("Аккаунт изменился.");
        setOptions(sources);
      }
      setBoard(next);
      if(command){
        attempt.current=undefined;
        setCreate(false);
        window.dispatchEvent(new Event("two:circle-update"));
        if(!next.queued&&command.action==="copy")setNotice("Добавлено в покупки");
      }
      return true;
    }catch(e){
      if(version===sequence.current){
        if(!command&&id)setBoard(undefined);
        setError(e instanceof Error&&!(e instanceof TypeError||e instanceof SyntaxError)?e.message:"Нужно подключение к интернету. Повторите позже.");
      }
      return false;
    }finally{if(version===sequence.current&&!quiet)setBusy(false)}
  }
  const loadRef=useRef(load);
  useEffect(()=>{loadRef.current=load});
  useEffect(()=>{
    const counter=sequence;
    void loadRef.current(start.room);
    return ()=>{counter.current++};
  },[start.room]);
  useEffect(()=>{
    if(busy||create||error)return;
    const refresh=()=>{if(!document.hidden)void loadRef.current(current,undefined,true)};
    const timer=setInterval(refresh,12000);
    window.addEventListener("two:social-refresh",refresh);
    window.addEventListener("focus",refresh);
    return ()=>{clearInterval(timer);window.removeEventListener("two:social-refresh",refresh);window.removeEventListener("focus",refresh)};
  },[busy,create,current,error]);
  const send:Send=async(cmd,confirmation)=>{
    if(busy||!board||(confirmation&&!window.confirm(confirmation)))return false;
    const payload={...cmd,account:board.account,room:room?.id,version:room?.version};
    const data=JSON.stringify(payload);
    if(attempt.current?.data!==data)attempt.current={data,id:crypto.randomUUID()};
    return load(undefined,{...payload,request:attempt.current.id});
  };
  return <AppDialog title={create?"Создать":room?.title||"В кругу друзей"} onClose={close}>
    <div className={s.panel}>
      <div className={s.bar}>
        {create||room?<button disabled={busy} onClick={()=>{setCreate(false);void load()}}>← Все планы</button>:
          <b>Мои планы</b>}
        {!create&&<button disabled={busy} onClick={()=>void load(current)}>Обновить</button>}
      </div>
      {state?.socialPending?<p role="status">Сохранено на устройстве. Доступ и приглашения обновятся после отправки.</p>:state?.disconnected&&<p>Без сети · сохранённые планы</p>}
      {busy&&<p role="status">Обновляем…</p>}
      {error&&<div role="alert" className={s.warn}>{error} <button onClick={()=>void load()}>Открыть список</button></div>}
      {notice&&<p role="status">{notice}</p>}
      {board&&options&&<fieldset disabled={busy}>
        {create&&options.ready?<Compose start={start} options={options} send={send}/>:
          room&&board.detail?<RoomView key={room.id+room.version} room={room} detail={board.detail} options={options} send={send}/>:
          <>
            {options.ready?<button className={s.main} onClick={()=>setCreate(true)}>Создать</button>:<p>Сначала заполните карточку в разделе «Друзья и контакты».</p>}
            {!board.rooms.length&&<p>Здесь появятся приглашения, встречи и чаты с друзьями.</p>}
            {board.rooms.map(r=><button type="button" className={s.room} key={r.id} onClick={()=>void load(r.id)}>
              <span>{kinds[r.kind]} · {r.organizer}</span><strong>{r.title}</strong>
              {r.dates.length>0&&<small>{label(r.dates[0])}</small>}
              {r.answer==="waiting"&&<span>Новое приглашение</span>}{r.unread&&<span>Новое сообщение</span>}
            </button>)}
          </>}
      </fieldset>}
    </div>
  </AppDialog>;
}

function Check({title,id,values,set}:{title:string;id:string;values:string[];set:(ids:string[])=>void}){
  return <label className={s.check}><input type="checkbox" checked={values.includes(id)}
    onChange={e=>set(e.target.checked?[...values,id]:values.filter(v=>v!==id))}/>{title}</label>;
}
function Images({images,values,set}:{images:Entry[];values:string[];set:(ids:string[])=>void}){
  return images.length?<div className={s.pictures}>{images.map(({id})=><button key={id} type="button"
    aria-label="Выбрать снимок" aria-pressed={values.includes(id)} onClick={()=>set(values.includes(id)?values.filter(v=>v!==id):[...values,id])}>
    <Picture width={116} height={116} alt="" src={"/api/couples/photos/"+id+"?variant=thumbnail"} unoptimized/>
  </button>)}</div>:<p>Нет доступных снимков. Сначала добавьте свои в «Фото».</p>;
}
function Compose({start,options,send}:{start:Start;options:Options;send:Send}){
  const request=useOfflineClient()?.request??fetch;
  const [kind,setKind]=useState<Kind>(start.kind||"event");
  const [title,setTitle]=useState(start.title||"");
  const [place,setPlace]=useState("");
  const [date,setDate]=useState(when(start.date||""));
  const [dates,setDates]=useState<string[]>([]);
  const [guests,setGuests]=useState<string[]>([]);
  const [wishes,setWishes]=useState<string[]>([]);
  const [album,setAlbum]=useState(start.album||"");
  const [images,setImages]=useState<Entry[]>([]);
  const [photos,setPhotos]=useState<string[]>([]);
  const [all,setAll]=useState(false);
  const [future,setFuture]=useState(false);
  const [additions,setAdditions]=useState(false);
  const [failure,setFailure]=useState(false);
  const places=["event","poll","trip"].includes(kind);
  const media=["event","trip","album"].includes(kind);
  useEffect(()=>{
    let alive=true;
    if(kind==="album"&&album)void get<Options>(request,"?options=1&album="+album).then(o=>{
      if(alive&&o.account===options.account)setImages(o.images);
    }).catch(()=>{if(alive)setFailure(true)});
    return ()=>{alive=false};
  },[album,kind,options.account,request]);
  return <form onSubmit={e=>{
    e.preventDefault();
    void send({action:"create",kind,title,guests,...(places?{place}:{}),...(kind==="event"?{dates:[instant(date)]}:kind==="poll"?{dates}:{}),
      ...(kind==="album"?{all,future:all&&future,album,photos}:{}),...(media?{additions}:{}),...(kind==="gifts"?{wishes}:{})});
  }}>
    <label>Что создаём<select value={kind} onChange={e=>{setKind(e.target.value as Kind);setGuests([]);setAdditions(false)}}>
      {Object.entries(kinds).map(([k,name])=><option value={k} key={k}>{name}</option>)}
    </select></label>
    {kind!=="direct"&&<label>Название<input required maxLength={180} value={title} onChange={e=>setTitle(e.target.value)}/></label>}
    {places&&<label>Место для гостей<input maxLength={240} value={place} onChange={e=>setPlace(e.target.value)}/></label>}
    {(kind==="poll"||kind==="event")&&<label>Дата и время<input type="datetime-local" required={kind==="event"} value={date} onChange={e=>setDate(e.target.value)}/></label>}
    {kind==="poll"&&<>
      <button type="button" disabled={!date||dates.length>=12} onClick={()=>{if(!dates.includes(instant(date)))setDates([...dates,instant(date)])}}>Добавить вариант</button>
      {dates.map(d=><p key={d}><button type="button" onClick={()=>setDates(dates.filter(v=>v!==d))}>Убрать · {label(d)}</button></p>)}
      <p>Предложите от двух до двенадцати вариантов.</p>
    </>}
    {kind==="gifts"&&<>
      <h3>Мои желания</h3><p>Друзья увидят только выбранные названия. Брони будут скрыты от вас.</p>
      {options.wishes.map(w=><Check key={w.id} title={w.title||""} id={w.id} values={wishes} set={setWishes}/>)}
    </>}
    {kind==="album"&&<>
      <label>Альбом<select value={album} onChange={e=>{setAlbum(e.target.value);setImages([]);setPhotos([]);setAll(false);setFuture(false);setFailure(false)}}>
        <option value="">Все мои снимки</option>{options.albums.map(a=><option key={a.id} value={a.id}>{a.title}</option>)}
      </select></label>
      <p>Передаются только ваши снимки без подписи и геоданных. Автор чужих фото может добавить их сам.</p>
      {album&&<label className={s.check}><input type="checkbox" checked={all} onChange={e=>setAll(e.target.checked)}/>Весь альбом</label>}
      {all?<label className={s.check}><input type="checkbox" checked={future} onChange={e=>setFuture(e.target.checked)}/>Включать новые снимки</label>:
        failure?<p>Не удалось открыть фотографии.</p>:<Images images={album?images:options.images} values={photos} set={setPhotos}/>}
    </>}
    {media&&<label className={s.check}><input type="checkbox" checked={additions} onChange={e=>setAdditions(e.target.checked)}/>Участники могут добавить свои фото</label>}
    <h3>Кто увидит</h3>
    {!options.friends.some(f=>kind!=="direct"||!f.ownPartner)&&<p>Сначала добавьте друга и дождитесь подтверждения.</p>}
    {options.friends.filter(f=>kind!=="direct"||!f.ownPartner).map(f=>{
      const other=options.friends.find(g=>g.id===f.partnerId);
      return <div key={f.id}>
        {kind!=="direct"&&other&&f.id<other.id&&<button type="button" onClick={()=>setGuests([...new Set([...guests,f.id,other.id])])}>Выбрать пару · {f.name} и {other.name}</button>}
        {kind==="direct"?<label className={s.check}><input type="radio" name="friend" checked={guests[0]===f.id} onChange={()=>setGuests([f.id])}/>{f.name}</label>:
          <Check title={f.name} id={f.id} values={guests} set={setGuests}/>}
      </div>;
    })}
    <div className={s.person}><b>{options.friends.filter(f=>guests.includes(f.id)).map(f=>f.name).join(", ")||"Выберите друзей"}</b>
      <small>Участники увидят вашу карточку, указанные данные и имена вступивших. Остальные записи останутся личными.</small>
      {kind==="album"&&<b>{all?"Все ваши фото в альбоме":"Выбрано фото · "+photos.length}</b>}
    </div>
    <button className={s.main} disabled={!guests.length||kind==="poll"&&dates.length<2||kind==="album"&&!all&&!photos.length}>Отправить приглашение</button>
  </form>;
}

function RoomView({room:r,detail:d,send,options}:{room:Room;detail:Detail;send:Send;options:Options}){
  const [place,setPlace]=useState(r.place);
  const [date,setDate]=useState(when(r.dates[0]));
  const [votes,setVotes]=useState(r.votes);
  const [photos,setPhotos]=useState<string[]>([]);
  const [view,setView]=useState("");
  const [message,setMessage]=useState("");
  const [query,setQuery]=useState("");
  const [amount,setAmount]=useState("");
  const [units,setUnits]=useState<string[]>([]);
  const [list,setList]=useState(options.lists[0]?.id||"");
  const [type,setType]=useState(r.kind==="trip"?"route":r.kind==="gifts"?"gift":r.kind==="cost"?"expense":"item");
  const [body,setBody]=useState("");
  const event=r.kind==="event";
  const members=d.members;
  const readers=members.filter(m=>m.chatting);
  const name=(id:string)=>[...members,...d.guests].find(m=>m.id===id)?.name||"Бывший участник";
  const move=(time:string)=>send({action:"move",dates:[time],place},"Отправить встречу всем приглашённым и запросить ответы заново?");
  const gift=r.kind==="gifts";
  const plan=gift||["event","trip","cost","list"].includes(r.kind);
  const noteKinds:Record<string,string>={item:"Покупка",gift:"Подарок",route:"Остановка",booking:"Бронирование",expense:"Расход"};
  const allowed=gift?["gift"]:r.kind==="trip"?["route","booking","item","expense"]:event?["item","expense"]:r.kind==="cost"?["expense"]:["item"];
  const photo=d.photos.find(p=>p.id===view);
  return <>
    <p>{kinds[r.kind]} · {r.organizer}</p>
    {r.place&&<strong>{r.place}</strong>}
    {event&&<>
      <h3>{label(r.dates[0])}</h3>
      {r.version>1&&r.answer==="waiting"&&<p>Встреча изменилась. Подтвердите участие ещё раз.</p>}
      {r.owner?<details><summary>Изменить дату или место</summary>
        <label>Новая дата<input type="datetime-local" value={date} onChange={e=>setDate(e.target.value)}/></label>
        <label>Место<input value={place} onChange={e=>setPlace(e.target.value)}/></label>
        <button disabled={!date} onClick={()=>void move(instant(date))}>Отправить изменения</button>
      </details>:<div className={s.actions}>{["yes","maybe","no"].map(answer=>
        <button key={answer} className={s.chip} aria-pressed={r.answer===answer} onClick={()=>void send({action:"answer",answer})}>{status(answer,true)}</button>)}</div>}
    </>}
    {r.kind==="poll"&&<>
      <h3>Когда всем удобно?</h3>
      {r.dates.map(time=>{
        const n=d.guests.filter(g=>g.votes?.includes(time)).length;
        return r.owner?<div className={s.person} key={time}><b>{label(time)}</b>
          <p>{n} из {d.guests.length}{n&&n===d.guests.length?" · Подходит всем":""}</p>
          <button onClick={()=>void move(time)}>Создать встречу</button></div>:
          <Check key={time} id={time} title={label(time)} values={votes} set={setVotes}/>;
      })}
      {!r.owner&&<button className={s.main} onClick={()=>void send({action:"vote",dates:votes})}>Сохранить ответ</button>}
    </>}
    {!r.owner&&!event&&<>
      {r.answer!=="yes"&&r.kind!=="poll"&&<button className={s.main} onClick={()=>void send({action:"answer",answer:"yes"})}>Принять приглашение</button>}
      {r.answer!=="no"&&<button onClick={()=>void send({action:"answer",answer:"no"},"Выйти и отозвать свои снимки и брони?")}>{r.answer==="yes"?"Покинуть":"Отклонить"}</button>}
    </>}
    {r.owner&&<>
      <h3>Гости · {d.guests.filter(g=>g.answer==="yes").length} из {d.guests.length}</h3>
      {d.guests.map(g=><div className={s.bar} key={g.id}><div>{g.name}<small>{status(g.answer||"",event)}</small></div>
        {r.kind!=="direct"&&<button className={s.warn} onClick={()=>void send({action:"revoke",target:g.id},"Отозвать доступ для "+g.name+"?")}>Отозвать</button>}</div>)}
    </>}
    {r.answer==="yes"&&<>
      {!r.owner&&<p>Участвуют · {members.map(m=>m.name).join(", ")}</p>}
      {["event","album","trip"].includes(r.kind)&&<>
        <h3>Снимки · {d.photos.length}</h3>
        {r.owner&&r.future&&<button onClick={()=>void send({action:"freeze"})}>Не включать новые фото</button>}
        <div className={s.pictures}>{d.photos.map(p=><button key={p.id} onClick={()=>setView(p.id)}>
          <Picture unoptimized src={api+"?image="+p.id} alt="Открыть снимок" width={140} height={140}/></button>)}</div>
        {photo&&<AppDialog title="Снимок" onClose={()=>setView("")}>
          <Picture unoptimized src={api+"?image="+photo.id+"&full=1"} width={1000} height={1000} alt="Общий снимок" style={{width:"100%",height:"auto"}}/>
          {(r.owner||photo.author===r.seat)&&<button className={s.warn} onClick={()=>void send({action:"unshare",target:photo.id},"Закрыть доступ к этому снимку?")}>Закрыть доступ к снимку</button>}
        </AppDialog>}
        {(r.owner||r.additions)&&<details><summary>Добавить свои снимки</summary>
          <p>Все приглашённые смогут увидеть их после вступления.</p>
          <Images images={options.images} values={photos} set={setPhotos}/>
          <button disabled={!photos.length} onClick={async()=>{if(await send({action:"photos",photos}))setPhotos([])}}>Поделиться · {photos.length}</button>
        </details>}
      </>}
      {plan&&<>
        <h3>{gift?"Подарки":"Общие планы"}</h3>
        {gift&&<p>Именинник не видит бронирований.</p>}
        {d.notes.filter(n=>n.kind!=="message").map(n=>{
          const mine=n.marks.includes(r.seat);
          return <div key={n.id} className={s.person}>
            <small>{noteKinds[n.kind]} · {name(n.author)}</small><strong>{n.text}</strong>
            {n.amount&&<p>{money(n.amount)}</p>}
            {(n.kind==="item"||n.kind==="gift"&&!r.owner)&&<>
              {n.marks.length>0&&<p>{n.marks.map(name).join(", ")}</p>}
              {(gift||mine||!n.marks.length)&&<button className={s.main} onClick={()=>void send({action:"mark",target:n.id,enabled:!mine,join:!!n.marks.length})}>
                {mine?"Освободить":gift?(n.marks.length?"Присоединиться к подарку":"Забронировать"):"Беру"}</button>}
              {mine&&!gift&&options.lists.length>0&&<><label>Домашний список<select value={list} onChange={e=>setList(e.target.value)}>
                {options.lists.map(l=><option key={l.id} value={l.id}>{l.title}</option>)}</select></label>
                <button onClick={()=>void send({action:"copy",list,target:n.id})}>Добавить в покупки</button></>}
            </>}
            {n.author===r.seat&&<button className={s.warn} onClick={()=>void send({action:"erase",target:n.id},"Удалить запись для всех?")}>Убрать</button>}
          </div>;
        })}
        {(!gift||r.owner)&&<form onSubmit={async e=>{
          e.preventDefault();
          if(await send({action:"post",type,body,...(type==="expense"?{amount:Math.round(Number(amount.replace(",","."))*100),units:[r.seat,...units]}:{})})){
            setBody("");setAmount("");setUnits([]);
          }
        }}>
          {allowed.length>1&&<label>Новая запись<select value={type} onChange={e=>{setType(e.target.value);setBody("")}}>
            {allowed.map(t=><option key={t} value={t}>{noteKinds[t]}</option>)}</select></label>}
          {type==="booking"&&<p>Укажите только те сведения о бронировании, которыми хотите поделиться со всеми.</p>}
          <label>{noteKinds[type]}<input value={body} onChange={e=>setBody(e.target.value)} required maxLength={type==="item"?100:240}/></label>
          {type==="expense"&&<>
            <label>Я оплатил, ₽<input inputMode="decimal" pattern="[0-9]+([.,][0-9]{1,2})?" required value={amount} onChange={e=>setAmount(e.target.value)}/></label>
            <p>Ваша доля включена. Выберите по одному представителю каждой пары или каждого человека отдельно.</p>
            {members.filter(m=>m.id!==r.seat).map(m=><Check key={m.id} title={m.name} id={m.id} values={units} set={setUnits}/>)}
          </>}
          <button className={s.main} disabled={!body.trim()||type==="expense"&&!units.length}>Добавить запись</button>
        </form>}
        {d.debts.length>0&&<><h3>Кто кому должен</h3>{d.debts.map(t=><p key={t.from+t.to}>{name(t.from)} → {name(t.to)} · {money(t.amount)}</p>)}</>}
      </>}
      {!gift&&r.kind!=="poll"&&<>
        <h3>Чат</h3><p>В чате · {readers.map(g=>g.name).join(", ")||"Никого"}</p>
        {r.chatting?<><label>Поиск по сообщениям<input type="search" value={query} onChange={e=>setQuery(e.target.value)}/></label>
          <div className={s.history}>{d.notes.filter(n=>n.kind==="message"&&n.text.toLowerCase().includes(query.toLowerCase())).map(n=>
            <div key={n.id} className={s.person}><small>{name(n.author)} · {label(n.time)}</small>{n.text}</div>)}</div>
          {readers.length>1?<form onSubmit={async e=>{
            e.preventDefault();
            if(await send({action:"post",type:"message",body:message,audience:readers.map(m=>m.id)}))setMessage("");
          }}>
            <label>Сообщение<textarea required maxLength={4000} rows={2} value={message} onChange={e=>setMessage(e.target.value)}/></label>
            <button disabled={!message.trim()} className={s.main}>Отправить</button>
          </form>:<p>Ожидаем собеседника.</p>}
          {r.unread&&<button onClick={()=>void send({action:"read"})}>Отметить прочитанным</button>}
          <button onClick={()=>void send({action:"chat",enabled:false},"Выйти из чата? После возвращения вы увидите только новые сообщения.")}>Выйти из чата</button>
        </>:<button onClick={()=>void send({action:"chat",enabled:true})}>Вступить в чат</button>}
      </>}
    </>}
    {r.owner&&<div><button className={s.warn} onClick={()=>void send({action:"cancel"},"Удалить общий план и закрыть доступ для всех?")}>Закрыть для всех</button></div>}
  </>;
}
