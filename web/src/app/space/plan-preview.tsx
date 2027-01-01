"use client";

import {createContext,useContext,useEffect,useState,type ReactNode} from "react";
import {distance,project,type BudgetEvent,type BudgetPlan,type BudgetReply} from "@/lib/budget.mjs";
import {CALENDAR_DATA_UPDATED_EVENT} from "@/lib/calendar-refresh.mjs";
import {formatCurrencyAmount} from "@/lib/finance-core.mjs";
import type {HomeSummary} from "./page";
import {useOfflineState,useOfflineFetch} from "./offline-provider";
import s from "./home-design.module.css";

type PlanLink={id:number;entry?:BudgetEvent};
const Visibility=createContext<{
  hidden:boolean;toggle:()=>void;link:PlanLink;
  follow:(entry?:BudgetEvent)=>void;clearLink:()=>void;
}>({hidden:false,toggle:()=>{},link:{id:0},follow:()=>{},clearLink:()=>{}});
export function FinanceVisibility({children}:{children:ReactNode}){
  const [hidden,setHidden]=useState(false);
  // The destination can already be mounted in a background tab. Each tap
  // starts a fresh preview, without putting names or amounts in the URL.
  const [link,setLink]=useState<PlanLink>({id:0});
  const follow=(entry?:BudgetEvent)=>setLink(link=>({id:link.id+1,entry}));
  const clearLink=()=>setLink(link=>link.entry?{id:link.id}:link);
  return <Visibility.Provider value={{hidden,toggle:()=>setHidden(x=>!x),link,follow,clearLink}}>{children}</Visibility.Provider>;
}
export const useAmounts=()=>useContext(Visibility);
export function AmountButton(){
  const {hidden,toggle}=useAmounts();
  return <button type="button" className={s.eye} aria-label={hidden?"Показать суммы":"Скрыть суммы"} onClick={toggle}>
    <svg aria-hidden="true" width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
      <path d="M2 12Q12 -2 22 12Q12 26 2 12Z"/><circle cx="12" cy="12" r="3.1"/>
      {hidden&&<path d="M3 3l18 18"/>}
    </svg>
  </button>
}
export const dayKey=()=>new Date().toLocaleDateString("sv-SE");
export const showMoney=(amount:number,hidden:boolean)=>hidden?"••• ₽":(amount/100).toLocaleString("ru-RU")+" ₽";
export const shortDate=(date:string)=>date===dayKey()?"Сегодня":new Date(date+"T12:00:00").toLocaleDateString("ru-RU",{day:"numeric",month:"long"});
export function monthDetails(plan:BudgetPlan,offset=0){
  const index=Math.max(0,distance(plan.start,dayKey()))+offset;
  const m=project(plan,index);
  return {...m,index,balance:m.total};
}
export function planLabel(balance:number,month:string){
  return balance<0?"Не хватает по плану":month>dayKey().slice(0,7)?"План с "+shortDate(month+"-01"):"Остаток по плану";
}
// iOS saves this reference in the ledger comment when recording a plan expense.
export function paymentReference(entry:BudgetEvent,events:BudgetEvent[]){
  if(entry.value>=0||(entry.kind!=="debts"&&entry.kind!=="bills"))return "";
  const n=events.filter(e=>e.kind===entry.kind&&e.title===entry.title&&e.date===entry.date&&e.value<0&&e.index<entry.index).length+1;
  return (entry.kind==="debts"?"Долг":"Платёж")+" по плану · "+entry.date+" · "+entry.title+(n>1?" · №"+n:"");
}
export function isRecorded(entry:BudgetEvent,events:BudgetEvent[],notes:Set<string>){
  return notes.has(paymentReference(entry,events));
}
function nextPayment(plan:BudgetPlan,notes:Set<string>){
  const day=dayKey();
  for(let i=0;i<12;i++){
    const {events}=monthDetails(plan,i);
    const list=events.filter(e=>e.value<0&&!e.paidOn&&e.date>=day&&!isRecorded(e,events,notes));
    if(list.length)return list.find(e=>e.kind==="bills"||e.kind==="debts")??list[0];
  }
}

type PlanPreview = {plan:BudgetPlan;notes:Set<string>} | "personal" | "empty" | "error";
export function HomePlan({account,open,active,summary}:{account:string;open:()=>void;active:boolean;summary:HomeSummary|null}){
  const offline=useOfflineState()?.disconnected===true;
  const request=useOfflineFetch();
  const [saved,setSaved]=useState<PlanPreview|null>(null);
  const [retry,setRetry]=useState(0);
  const {hidden,follow}=useAmounts();
  useEffect(()=>{
    if(!active||!account||offline)return;
    let controller:AbortController|undefined;
    async function refresh(){
      controller?.abort();
      controller=new AbortController();
      const {signal}=controller;
      try{
        const res=await fetch("/api/finance/schedule",{cache:"no-store",signal});
        if(!res.ok)throw Error();
        const data:BudgetReply=await res.json();
        if(signal.aborted)return;
        // Never substitute a personal plan when the shared plan is missing.
        if(data.viewer!==account){setSaved(null);return}
        if(!data.couple){setSaved(data.personal?"personal":"empty");return}
        const plan=data.couple.plan;
        const notes=new Set<string>();
        const ledger=await request("/api/couples/finance?period=month",{cache:"no-store",signal}).catch(()=>null);
        if(ledger?.ok){
          const body=await ledger.json().catch(()=>null);
          for(const row of body?.expenses??[])if(row.currency==="RUB"&&row.comment)notes.add(row.comment);
        }
        if(!signal.aborted)setSaved({plan,notes});
      }catch{if(!signal.aborted)setSaved("error")}
    }
    const visible=()=>{if(!document.hidden)void refresh()};
    void refresh();
    window.addEventListener(CALENDAR_DATA_UPDATED_EVENT,refresh);
    document.addEventListener("visibilitychange",visible);
    return ()=>{controller?.abort();window.removeEventListener(CALENDAR_DATA_UPDATED_EVENT,refresh);document.removeEventListener("visibilitychange",visible)};
  },[account,active,retry,offline,request]);
  if(offline)return <button className={s.setup} onClick={open}>Финансы · Нет сети</button>;
  if(!saved)return null;
  if(saved==="error")return <button className={s.setup} onClick={()=>setRetry(x=>x+1)}>Бюджет не загрузился · Повторить</button>;
  if(saved==="personal"||saved==="empty"){
    // When only a private plan exists the home tab can acknowledge it without retaining any details.
    const personal=saved==="personal";
    const spending=summary?.financeOverview??[];
    const hasSpending=!personal&&spending.length>0;
    const label=personal?"Личный бюджет":hasSpending?"Расходы за месяц":"Финансы";
    const detail=personal?"План сохранён · Суммы скрыты":!hasSpending?"Создать план":hidden?"•••":
      spending.length===1?formatCurrencyAmount(spending[0].amount,spending[0].currency):"По валютам";
    return <section className={s.fallback} aria-label="Финансы">
      <button type="button" onClick={open}>
        <svg aria-hidden="true" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round">
          <path d={personal?"M5 10h14v11H5zM8 10V7a4 4 0 1 1 8 0v3M12 14v3":"M3 5h18v14H3ZM3 10h18M6 15h4"}/>
        </svg>
        <span>{label}<small>{detail}</small></span>
        {!hasSpending&&<i aria-hidden="true">›</i>}
      </button>
      {hasSpending&&<AmountButton/>}
    </section>;
  }
  const {balance,month}=monthDetails(saved.plan);
  const next=nextPayment(saved.plan,saved.notes);
  return <section className={s.strip} aria-label="Общий финансовый план">
    <button type="button" onClick={()=>{follow();open()}}>
      <span>{planLabel(balance,month)}<strong data-negative={!hidden&&balance<0}>{!hidden&&saved.plan.bills.some(b=>b.approx)?"≈ ":""}{showMoney(Math.abs(balance),hidden)}</strong></span>
    </button>
    <button type="button" onClick={()=>{follow(hidden?undefined:next);open()}}>
      <span>{next?shortDate(next.date)+" · "+next.title:"Ближайший платёж"}<strong>{next?showMoney(-next.value,hidden):"Нет платежей"}</strong></span>
    </button>
    <AmountButton/>
  </section>;
}
