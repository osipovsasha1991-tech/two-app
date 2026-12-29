"use client";
import {useOfflineState} from "./offline-provider";

import {useEffect, useState, type FormEvent} from "react";
import {useConfirmation} from "@/components/confirmation";
import {notifyCalendarDataUpdated} from "@/lib/calendar-refresh.mjs";
import {kinds, preparePlan, rub, services, showDate, type Plan, type SavedPlan} from "@/lib/finance-plan";
import {useUpdateBlocker} from "../pwa-activity";

const endpoint = "/api/couples/finance/plans";
const field = "min-h-11 w-full min-w-0 max-w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-base text-[var(--ink)]";
const action = "min-h-11 rounded-xl bg-[var(--forest)] px-4 py-2 text-sm font-medium text-white disabled:opacity-50";
const link = "min-h-11 px-2 text-sm font-medium text-[var(--forest)] underline underline-offset-4";
const payment = {date:"",amount:""};
type Kind = Plan["kind"];
function blank(kind:Kind):SavedPlan {
  return {kind,id:"",name:"",amount:"",payments:[payment],service:"ЖКХ",bank:"",borrowed:"",until:"",meters:""};
}

function Field({label,value,set,type="text",optional=false}:{
  label:string;value:string;set:(value:string)=>void;type?:"text"|"date"|"money";optional?:boolean;
}) {
  return <label className="grid min-w-0 gap-1 text-sm">{label}
    <input className={field} type={type==="date"?"date":"text"} required={!optional}
      inputMode={type==="money"?"decimal":undefined} maxLength={type==="money"?22:60}
      value={value} onChange={e=>set(e.target.value)}/>
  </label>;
}

export default function FinancePlans(){
  const offline=useOfflineState()?.disconnected===true;
  const [plans,setPlans]=useState<SavedPlan[]|null>(null);
  const [draft,setDraft]=useState<SavedPlan|null>(null);
  const [section,select]=useState<Kind|null>(null);
  const [busy,setBusy]=useState(false);
  const [message,report]=useState("");
  const [retry,reload]=useState(0);
  const ask=useConfirmation();
  useUpdateBlocker(busy || !!draft);
  useEffect(()=>{
    if(offline)return;
    const controller=new AbortController();
    fetch(endpoint,{cache:"no-store",signal:controller.signal}).then(async response=>{
      const data=await response.json();
      if (!response.ok) throw Error(data.error);
      if (!controller.signal.aborted) setPlans(data.plans);
    }).catch(error=>{if(!controller.signal.aborted) report(error.message || "Не удалось загрузить графики.");});
    return ()=>controller.abort();
  },[retry,offline]);

  async function save(item:SavedPlan,remove=false){
    if (remove && !await ask("Удалить график?", "Все события «"+item.name+"» по этому графику исчезнут из календаря пары.")) return;
    setBusy(true);
    report("");
    try {
      const response=await fetch(endpoint,{method:remove?"DELETE":item.id?"PATCH":"POST",
        headers:{"Content-Type":"application/json"},body:JSON.stringify(item)});
      const data=await response.json();
      if (!response.ok) throw Error(data.error);
      setPlans(data.plans);
      setDraft(null);
      notifyCalendarDataUpdated();
      report(remove?"График удалён из календаря.":"График сохранён в календаре пары.");
    } catch (error) {report(error instanceof Error ? error.message : "Не удалось сохранить график.");}
    finally {setBusy(false);}
  }
  function submit(e:FormEvent){
    e.preventDefault();
    if (!draft) return;
    const result=preparePlan(draft);
    if (result.error) return report(result.error);
    void save(draft);
  }
  function edit(changes:Partial<Plan>){
    if (draft) setDraft({...draft,...changes});
    report("");
  }
  if(offline&&!draft)return <p>Для графиков платежей нужен интернет.</p>;
  const salary=draft?.kind==="salary", debt=draft?.kind==="debt", bills=draft?.kind==="bills";
  const utility=bills && draft.service==="ЖКХ";
  const status=message && <p role="status" className="text-sm text-[var(--ink)]">{message}</p>;
  return <section className="grid min-w-0 gap-3 rounded-[1.75rem] border border-[var(--line)] bg-[var(--paper)] p-4 sm:p-6">
    <h2 className="font-serif text-2xl">Календарь платежей</h2>
    <p className="text-sm text-[var(--muted)]">Графики видны вам обоим. Плановые суммы не входят в фактические расходы.</p>
    {!plans ? <>{status || "Загрузка…"}{message && <button className={link} onClick={()=>{report("");reload(retry+1);}}>Повторить</button>}</> :
    (Object.keys(kinds) as Kind[]).map(kind=>{
      const items=plans.filter(item=>item.kind===kind);
      const open=section===kind;
      return <div key={kind} className="min-w-0 border-t border-[var(--line)] pt-1">
        <button type="button" className="flex min-h-12 w-full items-center justify-between gap-3 text-left font-serif text-xl text-[var(--forest)]"
          aria-expanded={open} disabled={busy || !!draft} onClick={()=>{select(open?null:kind);report("");}}>
          {kinds[kind]}<span aria-hidden className="text-[var(--gold)]">{open?"−":"+"}</span>
        </button>
        {open && (draft ? <form onSubmit={submit}>
          <fieldset disabled={busy} className="grid min-w-0 gap-3 py-2">
            {bills && <label className="grid gap-1 text-sm">Услуга<select className={field} value={draft.service} onChange={e=>edit({service:e.target.value})}>{services.map(s=><option key={s}>{s}</option>)}</select></label>}
            <Field label={salary?"Чья зарплата (необязательно)":debt?"Название долга":utility?"Название услуги":"Поставщик (необязательно)"} value={draft.name} optional={salary || (bills && !utility)} set={name=>edit({name})}/>
            {debt && <Field label="Банк" value={draft.bank} set={bank=>edit({bank})}/>}
            <Field label={salary?"Оклад за месяц, ₽":debt?"Сумма долга, ₽":utility?"Примерная сумма, ₽":"Стоимость в месяц, ₽"} type="money" value={draft.amount} set={amount=>edit({amount})}/>
            {debt && <Field label="Дата получения долга" type="date" value={draft.borrowed} set={borrowed=>edit({borrowed})}/>}
            {draft.payments.map((p,i)=>{
              const change=(patch:Partial<typeof p>)=>edit({payments:draft.payments.map((row,j)=>i===j?{...row,...patch}:row)});
              return <div key={i} className="grid min-w-0 gap-2 rounded-2xl bg-[var(--ivory)] p-3 sm:grid-cols-2">
                <Field type="date" label={salary?"Первая выплата части "+(i+1):"Дата первого платежа"} value={p.date} set={date=>change({date})}/>
                {!bills && <Field type="money" label={salary?"Сумма части "+(i+1)+", ₽":"Ежемесячный платёж, ₽"} value={p.amount} set={amount=>change({amount})}/>}
                {salary && draft.payments.length>1 && <button className={link} type="button" onClick={()=>edit({payments:draft.payments.filter((_,j)=>i!==j)})}>Убрать часть {i+1}</button>}
              </div>;
            })}
            {salary && draft.payments.length<31 && <button type="button" className={link} onClick={()=>edit({payments:[...draft.payments,payment]})}>+ Добавить выплату</button>}
            {debt && <Field label="Дата окончания" type="date" value={draft.until} set={until=>edit({until})}/>}
            {utility && <Field label="Первая передача показаний счётчиков" type="date" value={draft.meters} set={meters=>edit({meters})}/>}
            <p className="text-sm text-[var(--muted)]">Ежемесячно с выбранных дат. Если такого числа нет, событие появится в последний день месяца.{draft.id && " Изменения затронут весь график."}</p>
            {status}
            <button type="submit" className={action}>{busy?"Сохраняем…":"Сохранить в календаре"}</button>
            <button className={link} type="button" onClick={()=>{setDraft(null);report("");}}>Отмена</button>
          </fieldset>
        </form> : <div className="grid min-w-0 gap-3 py-2">
          {items.map(item=><article key={item.id} className="rounded-2xl bg-[var(--ivory)] p-4 text-sm [overflow-wrap:anywhere]">
            <h3 className="font-medium">{item.service && item.service!==item.name && item.service+" · "}{item.name}{item.bank && " · "+item.bank}</h3>
            <p className="my-1 font-serif text-2xl">{item.service==="ЖКХ" && "≈ "}{rub(item.amount)}</p>
            {item.borrowed && <p>С {showDate(item.borrowed)} по {showDate(item.until)}</p>}
            {item.payments.map(p=><p key={p.date}>{kind==="salary"?"Выплата":"Платёж"} с {showDate(p.date)} · {rub(p.amount)}</p>)}
            {item.meters && <p>Показания с {showDate(item.meters)}</p>}
            <button disabled={busy} className={link} onClick={()=>{setDraft(item);report("");}}>Изменить</button>
            <button disabled={busy} className={link} onClick={()=>void save(item,true)}>Удалить</button>
          </article>)}
          {status}
          <button className={action} disabled={busy} onClick={()=>{setDraft(blank(kind));report("");}}>{kind==="salary"?"Добавить зарплату":kind==="debt"?"Добавить долг":"Добавить расход"}</button>
        </div>)}
      </div>;
    })}
  </section>;
}
