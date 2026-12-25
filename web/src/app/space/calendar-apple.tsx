"use client";
import { useState } from "react";
import AppDialog from "@/components/app-dialog";
import { calendarFile, defaults, groups, financial } from "@/lib/apple-calendar.mjs";
import { notifyCalendarDataUpdated } from "@/lib/calendar-refresh.mjs";
import { useUpdateBlocker } from "../pwa-activity";

type Row={uid?:string;key?:string;title:string;start:string;allDay:boolean;location?:string};
type Tab="import"|"export"|"subscribe";
const tabs={import:"Из Apple",export:"В Apple",subscribe:"Подписка"};
const primary="rounded-xl bg-[var(--forest)] px-4 py-3 text-white disabled:opacity-50";
const field="min-h-11 w-full min-w-0 max-w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-2 text-base";
const day=(offset:number)=>new Date(Date.now()+offset*86400000).toISOString().slice(0,10);

function parse(file:File,from:string,to:string) {
  return new Promise<{items:Row[];skipped:number}>((resolve,reject)=>{
    const worker=new Worker(new URL("./ical.worker.ts",import.meta.url),{type:"module"});
    const finish=()=>{clearTimeout(timer);worker.terminate();};
    const fail=()=>{finish();reject(Error("Не удалось прочитать файл. Попробуйте меньший календарь."));};
    const timer=setTimeout(fail,8000);
    worker.onerror=fail;
    worker.onmessage=({data})=>{finish();if(data.error) reject(Error(data.error));else resolve(data);};
    file.text().then(source=>worker.postMessage({source,from,to,zone:Intl.DateTimeFormat().resolvedOptions().timeZone})).catch(fail);
  });
}

export default function CalendarApple({accountKey,hasCouple}:{accountKey:string;hasCouple:boolean}){
  const [open,setOpen]=useState(false);
  return <>
    <button type="button" className="mt-2 min-h-11 w-full rounded-xl border border-[var(--line)] px-2 text-sm font-medium text-[var(--forest)]"
      onClick={()=>setOpen(true)}>Календарь Apple · Синхронизация</button>
    {open && <Transfer key={accountKey} accountKey={accountKey} hasCouple={hasCouple} close={()=>setOpen(false)}/>}
  </>;
}

function Transfer({accountKey,hasCouple,close}:{accountKey:string;hasCouple:boolean;close:()=>void}){
  const [userId,pairId]=accountKey.split(":");
  const [tab,setTab]=useState<Tab>(hasCouple?"export":"import");
  const [from,setFrom]=useState(()=>day(-30)),[through,setThrough]=useState(()=>day(365));
  const [mode,setMode]=useState("private");
  const [kinds,setKinds]=useState<string[]>(defaults);
  const [rows,setRows]=useState<Row[]>([]);
  const [checked,check]=useState<number[]>([]);
  const [busy,setBusy]=useState(false),[message,report]=useState("");
  const [link,setLink]=useState("");
  useUpdateBlocker(busy || rows.length>0);
  const importing=tab==="import";
  const rangeStart=from+"T00:00:00.000Z";
  const end=Date.parse(through)+86400000;
  const valid=from && end>Date.parse(from) && end-Date.parse(from)<=400*86400000;
  const rangeEnd=valid ? new Date(end).toISOString() : "";
  function clear(){setRows([]);check([]);setLink("");report("");}
  async function run(fn:()=>Promise<void>){
    setBusy(true);report("");
    try {await fn();} catch(e){report(e instanceof Error?e.message:"Не удалось обновить календарь.");}
    finally {setBusy(false);}
  }
  async function post(data:object){
    const response=await fetch("/api/calendar/sync",{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({userId,pairId,...data})});
    const result=await response.json();
    if (!response.ok) throw Error(result.error||"Не удалось сохранить события.");
    return result;
  }
  async function preview(file?:File){
    clear();
    if (!valid) throw Error("Выберите период не длиннее 400 дней.");
    let items:Row[];
    if(file){
      if(file.size>2000000) throw Error("Размер файла не должен превышать 2 МБ.");
      const result=await parse(file,rangeStart,rangeEnd);
      items=result.items;
      if(result.skipped) report("Пропущено записей: "+result.skipped+". Копии TWO и отменённые события не импортируются.");
    } else {
      const query=new URLSearchParams({from:rangeStart,to:rangeEnd,apple:kinds.join(",")});
      const response=await fetch("/api/calendar/events?"+query,{cache:"no-store"});
      const result=await response.json();
      if(!response.ok || result.userId!==userId || result.pairId!==pairId) throw Error(result.error||"Проверьте аккаунт.");
      items=result.items;
    }
    setRows(items);check(items.slice(0,importing?200:items.length).map((_,i)=>i));
    if(!items.length) report("В этом периоде подходящих событий нет.");
  }
  async function transfer(){
    const items=rows.filter((_,i)=>checked.includes(i));
    if (importing) {
      const result=await post({action:"import",mode,items});
      clear();notifyCalendarDataUpdated();
      report("Добавлено: "+result.added+". Уже в календаре: "+(items.length-result.added)+".");
    } else {
      const url=URL.createObjectURL(new Blob([calendarFile(items)],{type:"text/calendar;charset=utf-8"}));
      const a=document.createElement("a");a.href=url;a.download="TWO.ics";a.click();
      setTimeout(()=>URL.revokeObjectURL(url),60000);
      report("При открытии TWO.ics в Apple выберите общий календарь пары.");
    }
  }
  async function subscribe(){
    const result=await post({action:"subscribe",groups:kinds});
    setLink(new URL(result.path,location.origin).href);
    report("Ссылка действует до "+new Date(result.expires).toLocaleDateString("ru-RU")+" или до выхода из аккаунта или изменения состава пары.");
  }
  return <AppDialog title="Календарь Apple" description="Импорт, экспорт и подписка" onClose={close} closeDisabled={busy}>
    <fieldset disabled={busy} className="grid min-w-0 gap-4 text-sm">
      {hasCouple && <div className="grid grid-cols-3 gap-1 rounded-2xl bg-[var(--ivory)] p-1">
        {(Object.keys(tabs) as Tab[]).map(t=><button type="button" key={t} data-button-variant={tab===t?"primary":"secondary"} aria-pressed={tab===t}
          className={"min-h-11 rounded-xl text-sm "+(tab===t?"bg-[var(--forest)] text-white":"text-[var(--ink)]")}
          onClick={()=>{clear();setTab(t);}}>{tabs[t]}</button>)}
      </div>}
      <p className="text-[var(--muted)]">{importing?"Выберите файл .ics из Apple. До подтверждения события остаются на устройстве. Повторы сохраняются отдельными датами.":
        tab==="export"?"В файл попадут только совместные события. При импорте в Apple вручную выберите общий календарь. Для двусторонней связи используйте приложение iOS.":
        "Подписка показывает только совместные события за предыдущие 30 дней и на год вперёд. Apple обновляет их по своему расписанию в отдельном календаре для чтения."}</p>
      {tab!=="subscribe" && <div className="grid min-w-0 grid-cols-2 gap-2">
        <label className="min-w-0">С<input type="date" className={field} value={from} onChange={e=>{clear();setFrom(e.target.value);}}/></label>
        <label className="min-w-0">По<input type="date" className={field} value={through} onChange={e=>{clear();setThrough(e.target.value);}}/></label>
      </div>}
      {importing ? <>
        <label>Видимость в TWO<select className={field} value={mode} onChange={e=>setMode(e.target.value)}>
          <option value="private">Только я</option>
          {hasCouple && <><option value="couple">Совместные события</option><option value="busy">Только «Занято» для пары</option></>}
        </select></label>
        <label className="grid min-w-0 gap-2">Файл .ics до 2 МБ<input className={field+" py-2"} type="file" accept=".ics,text/calendar" onChange={e=>{
          const file=e.target.files?.[0];e.target.value="";if(file)void run(()=>preview(file));
        }}/></label>
      </> : <>
        <div className="divide-y divide-[var(--line)]">{Object.entries(groups).map(([k,label])=><label key={k} className="flex min-h-11 items-center justify-between gap-2">
          {label}<input type="checkbox" className="size-5 accent-[var(--forest)]" checked={kinds.includes(k)} onChange={e=>{
            clear();setKinds(e.target.checked?[...kinds,k]:kinds.filter(x=>x!==k));
          }}/></label>)}</div>
        {kinds.some(financial) && <p>Суммы будут видны в названиях событий.</p>}
        {tab==="subscribe" ? <>
          <p>Любой, у кого есть ссылка, увидит выбранные даты, названия и места. Не передавайте её другим людям.</p>
          {!link ? <button type="button" data-button-variant="primary" className={primary} disabled={!kinds.length} onClick={()=>void run(subscribe)}>Создать личную ссылку</button> :
          <><label>На iPhone откройте «Календари» → «Добавить подписной календарь» и вставьте ссылку.
            <input readOnly className={field} value={link} onFocus={e=>e.target.select()}/></label>
            <button type="button" data-button-variant="primary" className={primary} onClick={()=>void run(async()=>{await navigator.clipboard.writeText(link);report("Ссылка скопирована.");})}>Скопировать ссылку</button></>}
        </> : <button type="button" data-button-variant="primary" className={primary} disabled={!kinds.length} onClick={()=>void run(()=>preview())}>Показать события</button>}
      </>}
      {!!rows.length && <>
        <button className="min-h-11 text-left underline" onClick={()=>check(checked.length?[]:rows.slice(0,importing?200:rows.length).map((_,i)=>i))}>
          {checked.length?"Снять выделение":importing?"Выбрать до 200":"Выбрать все"}</button>
        <div className="max-h-64 overflow-auto">{rows.map((row,i)=><label key={i} className="flex min-h-12 items-center gap-3 border-t border-[var(--line)] py-2">
          <input type="checkbox" className="size-5 shrink-0 accent-[var(--forest)]" checked={checked.includes(i)}
            disabled={importing && checked.length>=200 && !checked.includes(i)}
            onChange={e=>check(e.target.checked?[...checked,i]:checked.filter(j=>i!==j))}/>
          <span className="min-w-0 break-words">{row.title}<small className="block text-[var(--muted)]">
            {row.allDay?row.start.slice(0,10).split("-").reverse().join("."):new Date(row.start).toLocaleString("ru-RU")}{row.location && " · "+row.location}
          </small></span></label>)}</div>
        <button type="button" data-button-variant="primary" className={primary} disabled={!checked.length} onClick={()=>void run(transfer)}>{importing?"Добавить в TWO":"Скачать .ics"} · {checked.length}</button>
      </>}
      {(busy||message) && <p role="status">{busy?"Обрабатываем…":message}</p>}
    </fieldset>
  </AppDialog>;
}
