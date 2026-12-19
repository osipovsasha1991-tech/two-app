"use client";
import { NotificationHint } from "./notification-device";
import {useCallback,useEffect,useRef,useState,type FormEvent} from "react";
import ReminderDays from "./reminder-days";
import AppDialog from "@/components/app-dialog";
import {useUpdateBlocker} from "../pwa-activity";
import {birthdayLabel, fullBirthdayYear, normalizeBirthday, RELATIONS, upcomingBirthdays, type BirthdayPerson, type BirthdayRelation} from "@/lib/close-birthdays.mjs";
import {russianAge} from "@/lib/calendar-core.mjs";
import {CALENDAR_DATA_UPDATED_EVENT,notifyCalendarDataUpdated} from "@/lib/calendar-refresh.mjs";

type Person=BirthdayPerson & {
  canEdit:boolean;isMine:boolean;visibility:"private"|"partner";showInCalendar:boolean;remindersEnabled:boolean;reminderDays?:number|null;
};
type Birthdays={people:Person[];viewer:string;members:{id:string;name:string}[]};
type Props={
  editing:string|null;
  onEdit:(id:string|null)=>void;
  onSaved:()=>void;
  onDeleteChild:(id:string,label:string)=>void;
};
const field="w-full min-w-0 rounded-xl border border-[var(--line)] bg-[var(--ivory)] px-3 py-3 text-base";
const primary="min-h-11 rounded-xl bg-[var(--forest)] px-4 py-3 text-sm font-medium text-white";
const endpoint="/api/couples/birthdays";
function today() {
  const d=new Date();
  return [d.getFullYear(),String(d.getMonth()+1).padStart(2,"0"),String(d.getDate()).padStart(2,"0")].join("-");
}
const calendarDate=new Intl.DateTimeFormat("ru-RU",{day:"numeric",month:"long",timeZone:"UTC"});

function BirthdayForm({person,data,onSaved,onClose}:{person?:Person;data:Birthdays;onSaved:()=>void;onClose:()=>void}) {
  const [remind,setRemind]=useState(person?.remindersEnabled??true);
  const [calendar,setCalendar]=useState(person?.showInCalendar??true);
  const [relation,setRelation]=useState<BirthdayRelation>(person?.relation??"child");
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState("");
  const key=useRef<{body:string;id:string}|null>(null);
  useUpdateBlocker(true);
  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form=new FormData(event.currentTarget);
    const text=(name:string)=>String(form.get(name)??"").trim();
    setBusy(true);
    try {
      const date=today();
      const input=normalizeBirthday({id:person?.id??"new",name:text("name"),relation,relativeOfId:text("side"),
        customLabel:text("custom"),day:text("day"),month:text("month"),year:fullBirthdayYear(text("year"),text("month"),text("day"),date)},date);
      if (relation==="child" && !input.year) throw new RangeError("Укажите год рождения ребёнка.");
      const body={...input,visibility:form.has("private")?"private":"partner",showInCalendar:form.has("calendar"),remindersEnabled:calendar && remind,reminderDays:form.has("reminderDays")?Number(text("reminderDays")):person?.reminderDays??0};
      const serialized=JSON.stringify(body);
      if (key.current?.body!==serialized) key.current={body:serialized,id:crypto.randomUUID()};
      const response=await fetch(endpoint,{method:person?"PATCH":"POST",
        headers:{"Content-Type":"application/json","X-Two-Time-Zone":Intl.DateTimeFormat().resolvedOptions().timeZone},
        body:JSON.stringify({...body,requestId:key.current.id})});
      if (!response.ok) throw Error();
      onSaved();
    } catch(error) {
      setMessage(error instanceof RangeError?error.message:"Не удалось сохранить дату. Проверьте данные и повторите.");
    } finally {setBusy(false);}
  }
  const orphan=person?.relativeOfId&&!data.members.some(m=>m.id===person.relativeOfId);
  return <AppDialog title={person?"Изменить день рождения":"Добавить день рождения"} onClose={onClose} closeDisabled={busy}>
    <form className="mt-3 grid min-w-0 gap-3 text-sm" onSubmit={submit}>
      <label className="grid gap-1">Имя<input name="name" required maxLength={80} defaultValue={person?.name} autoComplete="off" className={field}/></label>
      <label className="grid min-w-0 gap-1">Кем приходится
        <select value={relation} className={field} disabled={person?.relation==="child"} onChange={e=>setRelation(e.target.value as BirthdayRelation)}>
          {Object.entries(RELATIONS).filter(([id])=>!person||person.relation==="child"||id!=="child").map(([id,title])=><option key={id} value={id}>{title}</option>)}
        </select>
      </label>
      {relation==="other" && <label className="grid gap-1">Своя подпись<input className={field} name="custom" placeholder="Например, Крёстная" maxLength={60} defaultValue={person?.customLabel??""}/></label>}
      <label className="grid min-w-0 gap-1">С чьей стороны
        <select name="side" className={field} defaultValue={person?.relativeOfId??""}>
          <option value="">Общий круг</option>
          {data.members.map(member=><option value={member.id} key={member.id}>{member.name}</option>)}
          {orphan && <option value={person.relativeOfId!}>Прежний участник</option>}
        </select>
      </label>
      <fieldset className="min-w-0"><legend>Дата рождения</legend>
        <div className="mt-1 grid grid-cols-[1fr_1fr_1.35fr] gap-2">
          {(["day","month","year"] as const).map((part,i)=><label className="grid min-w-0 gap-1 text-xs text-[var(--muted)]" key={part}>
            {["День","Месяц","Год"][i]}
            <input name={part} className={field+" text-[var(--ink)]"} inputMode="numeric" pattern={i===2?"[0-9]{2}([0-9]{2})?":"[0-9]{1,2}"}
              onChange={event=>{
                const input=event.currentTarget;
                if(i===2 || !/^\d{2}$/.test(input.value) || Number(input.value)<1 || Number(input.value)>(i===0?31:12)) return;
                const next=input.form?.elements.namedItem(i===0?"month":"year");
                if(next instanceof HTMLInputElement){next.focus();next.select();}
              }}
              onBlur={i===2 ? e=>{
                const input=e.currentTarget;
                if (!input.form || input.value.length!==2) return;
                const f=new FormData(input.form);
                input.value=fullBirthdayYear(input.value,String(f.get("month")),String(f.get("day")),today());
              } : undefined}
              enterKeyHint={i===2?"done":"next"}
              placeholder={["ДД","ММ","ГГГГ"][i]} maxLength={i===2?4:2} defaultValue={person?.[part]??""} required={i!==2 || relation==="child"}/>
          </label>)}
        </div>
        <p className="mt-1 text-xs text-[var(--muted)]">
          {relation!=="child" && "Год можно не указывать. "}Введите 2 или 4 цифры года. Для возраста от 100 лет укажите все 4.
        </p>
      </fieldset>
      <div className="text-sm">
        {(!person || person.isMine) && <label className="flex min-h-11 items-center gap-3"><input type="checkbox" className="size-5" name="private" defaultChecked={person?.visibility==="private"}/>Только мне</label>}
        <label className="flex min-h-11 items-center gap-3"><input type="checkbox" className="size-5" name="calendar" checked={calendar} onChange={e=>setCalendar(e.target.checked)}/>Показывать в календаре</label>
        {calendar && <label className="flex min-h-11 items-center gap-3"><input type="checkbox" className="size-5" name="remind" checked={remind} onChange={e=>setRemind(e.target.checked)}/>Напоминать о дне рождения</label>}
        <div hidden={!calendar || !remind}><ReminderDays name="reminderDays" days={person?.reminderDays}/></div>
        <p className="text-xs text-[var(--muted)]">Напоминания работают для дат в календаре.</p>
      </div>
      {message && <p role="alert" className="text-[var(--color-error)]">{message}</p>}
      <button disabled={busy} className={primary} data-button-variant="primary">{busy?"Сохраняем…":"Сохранить"}</button>
    </form>
  </AppDialog>;
}

export default function BirthdaysPanel({editing,onEdit,onSaved,onDeleteChild}:Props) {
  const [data,setData]=useState<Birthdays|null>(null);
  const [day,setDay]=useState(today);
  const [savedReminder,setSavedReminder]=useState(false);
  const [error,setError]=useState(false);
  const [removing,setRemoving]=useState<Person|null>(null);
  const [busy,setBusy]=useState(false);
  const [deleteFailed,setDeleteFailed]=useState(false);
  const generation=useRef(0);
  const last=useRef("");
  const load=useCallback(async (remote=false)=>{
    const seq=++generation.current;
    try {
      const response=await fetch(endpoint,{cache:"no-store"});
      if (!response.ok) throw Error();
      const next:Birthdays=await response.json();
      if (seq!==generation.current) return;
      const snapshot=JSON.stringify(next);
      const changed=last.current && last.current!==snapshot;
      last.current=snapshot;
      setDay(today());setData(next);setError(false);
      if (changed && remote) notifyCalendarDataUpdated();
    } catch { if (seq===generation.current) setError(true); }
  },[]);
  useEffect(()=>{
    const refresh=()=>{if(document.visibilityState==="visible") void load(true);};
    const local=()=>void load();
    const first=setTimeout(local,0);
    const timer=setInterval(refresh,20000);
    window.addEventListener(CALENDAR_DATA_UPDATED_EVENT,local);
    window.addEventListener("focus",refresh);
    document.addEventListener("visibilitychange",refresh);
    return ()=>{
      clearInterval(timer);clearTimeout(first);
      window.removeEventListener(CALENDAR_DATA_UPDATED_EVENT,local);
      window.removeEventListener("focus",refresh);
      document.removeEventListener("visibilitychange",refresh);
    };
  },[load]);
  async function remove() {
    if (!removing || busy) return;
    setBusy(true);
    try {
      const response=await fetch(endpoint,{method:"DELETE",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({id:removing.id,relation:removing.relation})});
      if (!response.ok) throw Error();
      setRemoving(null);onSaved();
    } catch {setDeleteFailed(true);} finally {setBusy(false);}
  }
  const selected=data?.people.find(person=>person.id===editing);
  const records=new Map(data?.people.map(p=>[p.id,p]));
  return <section aria-label="Дни рождения" className="min-w-0 border-t border-[var(--line)] pt-5">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-serif text-2xl">Дни рождения</h3>
      <button type="button" className={primary} data-button-variant="primary" disabled={!data} onClick={()=>onEdit("new")}>Добавить</button>
    </div>
    {error && <p role="status">Не удалось обновить список. <button onClick={()=>void load()}>Повторить</button></p>}
    {savedReminder && <NotificationHint purpose="Разрешите уведомления, чтобы TWO напомнил о дне рождения." />}
    {data && !data.people.length && <p className="mt-3 text-sm text-[var(--muted)]">Добавьте дни рождения детей, родных и друзей.</p>}
    {data && upcomingBirthdays(data.people,day).map(({person,date,daysUntil,age})=>{
      const item=records.get(person.id)!;
      const name=item.name||"Ребёнок";
      const orphan=item.relativeOfId&&!data.members.some(m=>m.id===item.relativeOfId);
      const label=birthdayLabel(item,data.viewer);
      return <article key={person.id} className="mt-3 grid min-w-0 gap-2 rounded-2xl bg-[var(--ivory)] p-4">
        <p className="text-xs font-medium text-[var(--forest)]">{daysUntil===0?"Сегодня · ":daysUntil===1?"Завтра · ":""}{calendarDate.format(new Date(date))}
          {age!==null && age>0 && " · "+russianAge(age)}</p>
        <p className="wrap-anywhere font-serif text-xl">{name}</p>
        <p className="wrap-anywhere text-sm text-[var(--muted)]">{orphan?label.replace(/Со стороны партнёра$/u,"Прежний участник"):label}
          {item.visibility==="private" && " · Только мне"}{!item.showInCalendar && " · Вне календаря"}</p>
        {item.canEdit && <div className="flex flex-wrap gap-3 text-sm">
          <button type="button" className="min-h-11 text-[var(--forest)]" onClick={()=>onEdit(item.id)}>Изменить</button>
          <button type="button" className="min-h-11 text-[var(--color-error)]" onClick={()=>{
            if(item.relation==="child") onDeleteChild(item.id,name);
            else {setDeleteFailed(false);setRemoving(item);}
          }}>Удалить</button>
        </div>}
      </article>;
    })}
    {data && (selected || editing==="new") && <BirthdayForm person={selected} data={data} onSaved={()=>{setSavedReminder(true);onSaved();}} onClose={()=>onEdit(null)}/>}
    {removing && <AppDialog title="Удалить день рождения?" description="Дата исчезнет из календаря. Это действие нельзя отменить." onClose={()=>setRemoving(null)} closeDisabled={busy}>
      {deleteFailed && <p role="alert">Не удалось удалить дату.</p>}
      <button type="button" className="mt-4 min-h-11 text-[var(--color-error)]" disabled={busy} onClick={remove}>Удалить</button>
    </AppDialog>}
  </section>;
}
