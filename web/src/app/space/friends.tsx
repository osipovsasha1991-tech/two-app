"use client";

import {useCallback,useEffect,useRef,useState, type FormEvent} from "react";
import Image from "next/image";
import {toDataURL} from "qrcode";
import {useOfflineClient,useOfflineState} from "./offline-provider";
import AppDialog from "@/components/app-dialog";
import {avatars,contactLink,contactLookup,codePattern} from "@/lib/contact-input.mjs";
import {CircleButton,CircleRoot} from "./circles";
import s from "./friends.module.css";

type Profile={name:string;avatar:string;handle:string;inbox:"links"|"open"|"closed"};
type Person={id:string;name:string;avatar:string;handle?:string;kind?:string;partnerId?:string;sharePair?:boolean};
export type Book={account:string;profile:Profile|null;hasLink:boolean;canPair:boolean;contacts:Person[];blocked:Person[];code?:string;preview?:Person};
type Action={action:string;id?:string;input?:string;profile?:Profile;enabled?:boolean};
const empty:Profile={name:"",avatar:avatars[0],handle:"",inbox:"links"};
const pendingKey="two.friend.pending";
const eventName="two:friends";

// The fragment is never sent in the HTTP request. Hold it only in this tab during sign-in.
export function rememberFriendInvitation(){
  const code=contactLink(location.href,location.origin);
  if(!code)return;
  try{
    sessionStorage.setItem(pendingKey,JSON.stringify({code,until:Date.now()+15*60_000}));
    history.replaceState(history.state,"",location.pathname+location.search);
  }catch{/* If storage is disabled, the dialog can still use the fragment. */}
}
export function FriendsButton({onOpen}:{onOpen?:()=>void}){
  return <button type="button" className={s.open} onClick={()=>{onOpen?.();window.dispatchEvent(new Event(eventName));}}>
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true"><circle cx="9" cy="8" r="4"/><path d="M2 21v-1a7 6 0 0 1 14 0v1m0-17a4 4 0 0 1 0 8m2 3q4 1 4 6"/></svg>
    Друзья и контакты
  </button>;
}
export function FriendsDialog({account}:{account?:string}){
  const [start,setStart]=useState<string|null>(null);
  useEffect(()=>{
    function open(){ setStart("") }
    function restore(){
      const fragment=contactLink(location.href,location.origin);
      rememberFriendInvitation();
      let code=fragment;
      try{
        const item=JSON.parse(sessionStorage.getItem(pendingKey)||"null");
        sessionStorage.removeItem(pendingKey);
        if(item?.until>Date.now()&&typeof item.code==="string"&&codePattern.test(item.code))code=item.code;
      }catch{/* No stored invitation. */}
      if(code)setStart(code);
    }
    restore();
    window.addEventListener(eventName,open);
    window.addEventListener("hashchange",restore);
    return ()=>{window.removeEventListener(eventName,open);window.removeEventListener("hashchange",restore)};
  },[]);
  return <>{start!==null&&<Contacts key={start} account={account} start={start} close={()=>setStart(null)}/>}
    <CircleRoot account={account}/></>;
}
function Card({person}:{person:Person}){
  return <div className={s.card}><span aria-hidden="true">{person.avatar}</span><div><strong>{person.name}</strong>
    {person.handle&&<small>@{person.handle}</small>}</div></div>;
}
function groups(rows:Person[]){
  const accepted=rows.filter(c=>c.kind==="friend");
  const seen=new Set<string>();
  const result:Person[][]=[];
  for(const p of accepted){
    if(seen.has(p.id))continue;
    const other=accepted.find(g=>g.id===p.partnerId&&g.partnerId===p.id);
    result.push(other?[p,other]:[p]);seen.add(p.id);if(other)seen.add(other.id);
  }
  return result;
}

function Contacts({account,start,close}:{account?:string;start:string;close:()=>void}){
  const send=useOfflineClient()?.request??fetch;
  const state=useOfflineState();
  const [book,setBook]=useState<Book>();
  const [profile,setProfile]=useState(empty);
  const [tab,setTab]=useState(start?1:0);
  const [input,setInput]=useState(start?location.origin+"/space#friend="+start:"");
  const [result,setResult]=useState<Person>();
  const [link,setLink]=useState("");
  const [qr,setQr]=useState("");
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [note,setNote]=useState("");
  const [confirm,setConfirm]=useState<{text:string;cmd:Action}>();
  const cancelButton=useRef<HTMLButtonElement>(null);
  useEffect(()=>{
    if(!confirm)return;
    cancelButton.current?.closest('[role="alert"]')?.scrollIntoView({block:"nearest"});
    cancelButton.current?.focus({preventScroll:true});
  },[confirm]);
  const pending=useRef<AbortController|null>(null);
  const owner=useRef(account);
  const submit=useCallback(async(cmd?:Action)=>{
    if(pending.current)return;
    const request=new AbortController();
    pending.current=request;
    setBusy(true);setError("");setNote("");setConfirm(undefined);
    try{
      const response=await send("/api/contacts",{
        method:cmd?"POST":"GET",cache:"no-store",signal:request.signal,
        ...(cmd?{headers:{"Content-Type":"application/json"},body:JSON.stringify({...cmd,account:owner.current})}:{})
      });
      const next=await response.json() as Book&{error?:string;queued?:boolean};
      if(request.signal.aborted)return;
      if(response.status===401||response.ok&&owner.current&&next.account!==owner.current){
        setBook(undefined);setLink("");setQr("");throw Error("Аккаунт изменился. Перезагрузите страницу.");
      }
      if(!response.ok)throw Error(next.error||"Не удалось загрузить контакты.");
      owner.current=next.account;
      setBook(next);
      if(!cmd||cmd.action==="save")setProfile(next.profile||empty);
      setResult(next.preview);
      if(!next.hasLink){setLink("");setQr("")}
      if(next.code){
        const url=location.origin+"/space#friend="+next.code;
        setLink(url);setQr("");
        try{
          const code=await toDataURL(url,{width:320,margin:4});
          if(!request.signal.aborted)setQr(code);
        }catch{setNote("Не удалось показать QR-код. Скопируйте ссылку.")}
      }
      switch(cmd?.action){
        case "save":setTab(input?1:0);setNote("Карточка сохранена");break;
        case "request":setInput("");setTab(0);setNote("Заявка отправлена");break;
        case "report":setNote("Жалоба зарегистрирована");break;
        case "revoke":setNote("Ссылка отозвана");break;
        case "block":setNote("Контакт заблокирован");break;
      }
      if(next.queued)setNote("Сохранено на устройстве. Изменение вступит в силу после синхронизации.");
    }catch(e){
      if(!request.signal.aborted)setError(e instanceof Error&&!(e instanceof TypeError||e instanceof SyntaxError)?e.message:"Для работы с контактами нужно подключение к интернету.");
    }finally{
      if(pending.current===request){pending.current=null;setBusy(false)}
    }
  },[input,send]);
  const initial=useRef(submit);
  useEffect(()=>{
    void initial.current();
    return ()=>{pending.current?.abort();pending.current=null};
  },[]);
  useEffect(()=>{
    if(tab!==0||!book?.profile)return;
    function refresh(){if(!document.hidden&&!confirm)void submit()}
    window.addEventListener("two:social-refresh",refresh);
    window.addEventListener("focus",refresh);
    window.addEventListener("online",refresh);
    return ()=>{ window.removeEventListener("two:social-refresh",refresh);window.removeEventListener("focus",refresh);window.removeEventListener("online",refresh) };
  },[tab,book?.profile,confirm,submit]);
  function lookup(e:FormEvent){
    e.preventDefault();
    const value=contactLink(input.trim(),location.origin)||input.trim();
    if(!contactLookup(value)){setError("Введите точное имя @username или ссылку для друзей из TWO.");return}
    void submit({action:"lookup",input:value});
  }
  function ask(text:string,cmd:Action){setConfirm({text,cmd});setNote("");setError("")}
  function row(p:Person){
    const id=p.id;
    return <div key={id} className={s.person}>
      <Card person={p}/>
      {p.kind==="incoming"&&<div className={s.actions}>
        <button className={s.main} onClick={()=>void submit({action:"accept",id})}>Принять</button>
        <button onClick={()=>void submit({action:"decline",id})}>Отклонить</button>
      </div>}
      {p.kind==="outgoing"&&<button onClick={()=>void submit({action:"cancel",id})}>Отменить заявку</button>}
      <details><summary>Действия <span className="sr-only">для {p.name}</span></summary>
        {p.kind==="friend"&&book?.canPair&&<label className={s.check}><input type="checkbox" checked={!!p.sharePair}
          onChange={e=>void submit({action:"pair",id,enabled:e.target.checked})}/>Показывать нас парой этому другу</label>}
        {p.kind==="friend"&&<button onClick={()=>ask("Удалить из друзей · "+p.name+"?",{action:"remove",id})}>Удалить из друзей</button>}
        <button onClick={()=>ask("Отправить жалобу на спам · "+p.name+"?",{action:"report",id})}>Пожаловаться на спам</button>
        <button className={s.warn} onClick={()=>ask("Заблокировать · "+p.name+"? Знакомство и заявки будут удалены.",{action:"block",id})}>Заблокировать</button>
      </details>
    </div>
  }
  const friends=groups(book?.contacts||[]);
  return <AppDialog title="Друзья и контакты" onClose={close}>
    <div className={s.panel} aria-busy={busy}>
      {state?.socialPending?<p>Ожидает отправки · ссылки и доступ обновятся после синхронизации</p>:state?.disconnected&&<p>Без сети · сохранённые контакты</p>}
      {busy&&<p role="status">Обновляем контакты…</p>}
      {error&&<div role="alert" className={s.warn}>{error} <button disabled={busy} onClick={()=>void submit()}>Обновить</button></div>}
      {note&&<p role="status">{note}</p>}
      {confirm&&<div className={s.prompt} role="alert"><strong>{confirm.text}</strong><div className={s.actions}>
        <button className={s.warn} onClick={()=>void submit(confirm.cmd)}>Подтвердить</button>
        <button ref={cancelButton} onClick={()=>setConfirm(undefined)}>Отмена</button></div></div>}
      {book&&<fieldset disabled={busy||!!confirm}>
        {book.profile&&<div className={s.tabs}>{["Друзья","Добавить","Приватность"].map((title,i)=>
          <button key={title} aria-pressed={tab===i} onClick={()=>{setTab(i);setNote("");setError("")}}>{title}</button>)}</div>}
        {(!book.profile||tab===2)?<>
          <h3>Карточка для друзей</h3>
          <p>Выберите имя и значок. Друзья не увидят вашу почту, фото профиля или сведения о партнёре.</p>
          <form onSubmit={e=>{e.preventDefault();void submit({action:"save",profile})}}>
            <label>Имя для друзей<input required maxLength={48} value={profile.name} placeholder="Как вас называть?" onChange={e=>setProfile({...profile,name:e.target.value})}/></label>
            <div className={s.avatars} role="group" aria-label="Значок">
              {avatars.map(a=><button type="button" key={a} aria-pressed={profile.avatar===a} onClick={()=>setProfile({...profile,avatar:a})}>{a}</button>)}
            </div>
            <label>Уникальное имя<input value={profile.handle} autoComplete="off" autoCapitalize="off" spellCheck={false}
              placeholder="@username" required={profile.inbox==="open"} pattern="@?[A-Za-z0-9_]{3,24}" onChange={e=>setProfile({...profile,handle:e.target.value})}/></label>
            <small>Для поиска укажите от 3 до 24 латинских букв, цифр или знаков _. В остальных режимах имя @username скрыто.</small>
            <label>Кто может отправить заявку<select value={profile.inbox} onChange={e=>setProfile({...profile,inbox:e.target.value as Profile["inbox"]})}>
              <option value="links">Только по ссылке или QR-коду</option><option value="open">По ссылке и точному @username</option><option value="closed">Никто</option>
            </select></label>
            {profile.inbox==="closed"&&<p>Ссылка и входящие заявки будут отозваны. Друзья сохранятся.</p>}
            <button className={s.main}>Сохранить карточку</button>
          </form>
          {!!book.blocked.length&&<><h3>Заблокированные</h3>{book.blocked.map(p=><div key={p.id} className={s.person}>
            <Card person={p}/><button onClick={()=>void submit({action:"unblock",id:p.id})}>Разблокировать</button></div>)}</>}
        </>:tab===1?<>
          <h3>Найти друга</h3>
          <form onSubmit={lookup}>
            <label>Ссылка TWO или точное @username<input value={input} required maxLength={512} autoCapitalize="off" autoComplete="off" spellCheck={false}
              onChange={e=>{setInput(e.target.value);setResult(undefined)}}/></label>
            <button>Найти</button>
          </form>
          {result&&<div className={s.person}><Card person={result}/>
            <button className={s.main} onClick={()=>void submit({action:"request",id:result.id,input:contactLink(input.trim(),location.origin)||input.trim()})}>Отправить заявку</button></div>}
          <p>Друг увидит вашу карточку и сможет подтвердить знакомство. Заявка действует 7 дней.</p>
          <h3>Личное приглашение</h3>
          {book.profile.inbox==="closed"?<p>Приём заявок выключен в настройках приватности.</p>:<>
            <p>Ссылка действует 24 часа и принимает одну заявку. QR-код можно открыть камерой телефона. Проверяйте имя перед подтверждением.</p>
            {link&&<>{qr&&<Image unoptimized className={s.qr} alt="QR-код приглашения в друзья" src={qr} width={220} height={220}/>}
            <input readOnly value={link} aria-label="Ссылка для друга" onFocus={e=>e.target.select()}/>
            <div className={s.actions}><button onClick={async()=>{try{await navigator.clipboard.writeText(link);setNote("Ссылка скопирована")}catch{setError("Выделите ссылку и скопируйте её вручную.")}}}>Скопировать</button>
            {typeof navigator.share==="function"&&<button onClick={()=>void navigator.share({title:"Дружить в TWO",url:link}).catch(()=>{})}>Поделиться</button>}</div></>}
            <button className={s.main} onClick={()=>void submit({action:"issue"})}>{book.hasLink?"Заменить ссылку":"Создать ссылку и QR-код"}</button>
            {book.hasLink&&<button className={s.warn} onClick={()=>void submit({action:"revoke"})}>Отозвать ссылку</button>}
            <small>После закрытия окна вместо старой ссылки можно создать новую.</small>
          </>}
        </>:<>
          <CircleButton/>
          <div className={s.actions}><button className={s.main} onClick={()=>setTab(1)}>Добавить друга</button>
          <button onClick={()=>void submit()}>Обновить</button></div>
          {["incoming","outgoing"].map(kind=>book.contacts.some(p=>p.kind===kind)&&<section key={kind}>
            <h3>{kind==="incoming"?"Входящие заявки":"Отправленные"}</h3>{book.contacts.filter(p=>p.kind===kind).map(row)}</section>)}
          <h3>Мои друзья</h3>
          {!friends.length&&<p>Здесь появятся друзья после взаимного подтверждения. Приглашение в друзья не меняет вашу пару.</p>}
          {friends.map(group=><section className={s.group} key={group[0].id}>{group.length===2&&<strong>Пара</strong>}{group.map(row)}</section>)}
          {book.canPair&&<p>Друг увидит вас парой, только если вы оба добавили его в друзья и разрешили показ в меню «Действия».</p>}
        </>}
      </fieldset>}
    </div>
  </AppDialog>;
}
