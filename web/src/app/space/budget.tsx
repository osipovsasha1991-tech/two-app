"use client";
import {useOfflineState} from "./offline-provider";

import {useEffect, useRef, useState, type ReactNode} from "react";
import AppDialog from "@/components/app-dialog";
import {useConfirmation} from "@/components/confirmation";
import {useUpdateBlocker} from "../pwa-activity";
import {notifyCalendarDataUpdated} from "@/lib/calendar-refresh.mjs";
import {
  billError,budgetError,cents,debtError,distance,emptyIncome,goalError,incomeError,monthKey,
  newBudget,openingAt,project,services,shares,split,
  type Bill,type BudgetEvent,type BudgetPlan,type BudgetReply,type Debt,type Goal,type Income
} from "@/lib/budget.mjs";
import styles from "./budget.module.css";
import {useAmounts,monthDetails,shortDate,isRecorded,showMoney,paymentReference} from "./plan-preview";

type Scope="couple"|"personal";
type Item={row:Bill|Debt;index:number};
const endpoint="/api/finance/schedule";
const steps=["Бюджет","Доходы","Долги","Ежемесячные траты","Накопления","Проверка"];
const money=(n:number)=>Number.isFinite(n)?(n/100).toLocaleString("ru-RU")+" ₽":"—";
const label=(s:string)=>new Date(s+"T12:00:00").toLocaleDateString("ru-RU");
const month=(s:string)=>new Date(s+"-01T12:00:00").toLocaleDateString("ru-RU",{year:"numeric",month:"long"}).replace(" г.","");
const current=()=>{const d=new Date();return d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")};
const emptyGoal=():Goal=>({name:"",sum:"",target:"",saved:"",day:20});
const days=Array.from({length:31},(_,i)=>i+1);
const billDay=[10,1,5,15,3,10];

function Field({name,value,set,type="cash",hint=""}:{
  name:string;value:string;set:(x:string)=>void;type?:"cash"|"date"|"text";hint?:string;
}){
  return <label>{name}<input aria-label={name} value={value} onChange={e=>set(e.target.value)}
    min={type==="date"?"1900-01-01":undefined} max={type==="date"?"2099-12-31":undefined}
    placeholder={hint} type={type==="cash"?"text":type} inputMode={type==="cash"?"decimal":undefined}
    maxLength={type==="cash"?18:60}/></label>;
}
function Day({name,n,set,optional=false}:{name:string;n:number;set:(n:number)=>void;optional?:boolean}){
  return <select value={n} aria-label={name} onChange={e=>set(+e.target.value)}>
    {optional&&<option value={0}>Не нужно</option>}
    {days.map(i=><option key={i} value={i}>{i}-го</option>)}
  </select>;
}
function Line({title,detail,amount,click}:{title:string;detail?:string;amount?:string;click:()=>void}){
  return <button className={styles.row} type="button" onClick={click}>
    <span><strong>{title}</strong>{detail&&<small>{detail}</small>}</span>
    {amount&&<b>{amount}</b>}<span aria-hidden>›</span>
  </button>;
}
function IncomeEditor({value,set,person,other}:{value:Income;set:(a:Income)=>void;person:string;other?:Income}){
  const n=value.parts.length;
  const amounts=shares(value);
  function portion(i:number,val:number){
    const parts=value.parts.map((p,j)=>i===j?{...p,pct:val}:p);
    parts[n-1].pct=100-parts.slice(0,-1).reduce((s,p)=>s+p.pct,0);
    set({...value,parts});
  }
  return <>
    <h2>{person==="Вы"?"Какая у вас зарплата?":"Зарплата · "+person}</h2>
    <Field name="На руки в месяц, ₽" value={value.amount} set={amount=>set({...value,amount})} hint="0"/>
    <strong>Сколько выплат в месяц?</strong>
    <div className={styles.segments}>{[1,2,3,4,5,6].map(i=><button type="button" key={i} aria-pressed={i===n}
      onClick={()=>set({...value,parts:split(i)})}>{i}</button>)}</div>
    <div className={styles.sheet}>
      <div className={styles.pay}><span>Число</span><span>Доля, %</span><span>Сумма</span></div>
      {value.parts.map((p,i)=><div className={styles.pay} key={i}>
        <Day name={"День выплаты "+(i+1)} n={p.day} set={day=>set({...value,parts:value.parts.map((part,j)=>j===i?{...part,day}:part)})}/>
        {i===n-1?<span>{p.pct}%</span>:<input aria-label={"Доля выплаты "+(i+1)} inputMode="numeric"
          value={p.pct||""} maxLength={2} onChange={e=>portion(i,Number(e.target.value.replace(/\D/g,"")))}/>}
        <strong>{p.pct>0&&value.parts[n-1].pct>0?money(amounts[i]):"—"}</strong>
      </div>)}
    </div>
    {n===2&&<input type="range" min="1" max="99" aria-label="Доля первой выплаты" value={value.parts[0].pct} onChange={e=>portion(0,+e.target.value)}/>}
    {n>1&&<small>Доли можно указать примерно. Последняя часть считается автоматически.</small>}
    <Field name="Другой доход в месяц, ₽" hint="Необязательно" value={value.extra} set={extra=>set({...value,extra})}/>
    {!!value.extra&&<label>День поступления<Day name="День поступления" n={value.extraDay} set={extraDay=>set({...value,extraDay})}/></label>}
    {other&&!other.skipped&&<strong>Вместе в месяц · {money(cents(value.amount)+cents(value.extra)+cents(other.amount)+cents(other.extra))}</strong>}
  </>;
}

function ItemEditor({row,set,names}:{row:Bill|Debt;set:(x:Bill|Debt)=>void;names:string[]}){
  return <>
    <h2>{"cat" in row?services[row.cat]:"Долг"}</h2>
    <Field type="text" name="Название" value={row.name} set={name=>set({...row,name})}/>
    {names.length>1&&<label>{"cat" in row?"Кто платит":"На ком долг"}<select value={row.owner}
      onChange={e=>set({...row,owner:+e.target.value})}>{names.map((s,i)=><option value={i} key={i}>{s}</option>)}</select></label>}
    {"cat" in row?<div className={styles.sheet}>
      <Field name="В месяц, ₽" value={row.sum} set={sum=>set({...row,sum})}/>
      <label>Дата оплаты<Day name="Дата оплаты" n={row.day} set={day=>set({...row,day})}/></label>
      {row.cat===0&&<label>Показания<Day name="Показания" n={row.meter} optional set={meter=>set({...row,meter})}/></label>}
      <label>Сумма примерная<input type="checkbox" checked={row.approx} onChange={e=>set({...row,approx:e.target.checked})}/></label>
    </div>:<>
      <Field name="Банк" type="text" hint="Необязательно" value={row.bank} set={bank=>set({...row,bank})}/>
      <Field name="Сумма долга, ₽" value={row.amount} set={amount=>set({...row,amount})}/>
      <Field name="Дата получения (если известна)" type="date" value={row.start} set={start=>set({...row,start})}/>
      <Field name="Платёж в месяц, ₽" value={row.sum} set={sum=>set({...row,sum})}/>
      <Field name="Ближайший платёж" type="date" value={row.next} set={next=>set({...row,next})}/>
      <Field name="Последний платёж" type="date" value={row.end} set={end=>set({...row,end})}/>
    </>}
    <small>В коротком месяце платёж придётся на последний день месяца.</small>
  </>;
}
function Goals({g,set}:{g:Goal;set:(v:Goal)=>void}){
  return <>
    <h2>На что хотите накопить?</h2>
    <Field name="Цель" type="text" hint="Например, отпуск" value={g.name} set={name=>set({...g,name})}/>
    <Field name="Откладывать в месяц, ₽" value={g.sum} set={sum=>set({...g,sum})}/>
    <label>День перевода<Day name="День перевода" n={g.day} set={day=>set({...g,day})}/></label>
    <Field name="Нужно всего, ₽" hint="Необязательно" value={g.target} set={target=>set({...g,target})}/>
    <Field name="Уже накоплено, ₽" hint="0" value={g.saved} set={saved=>set({...g,saved})}/>
  </>;
}

type PlanMode={offset?:number;daily?:boolean;edit?:boolean;change?:BudgetEvent};
function Projection({plan,names,edit,remove,mode}:{plan:BudgetPlan;names:string[];edit:()=>void;remove:()=>void;mode?:PlanMode}){
  const [offset,setOffset]=useState(mode?.offset??0);
  const [daily,setDaily]=useState(mode?.daily??false);
  const i=Math.max(0,distance(plan.start,current()))+offset;
  const m=project(plan,i),open=openingAt(plan,i);
  const g=plan.goal;
  const target=g?cents(g.target):0;
  const saved=g?Math.min(target,cents(g.saved)+(i+1)*cents(g.sum)):0;
  return <>
    <div className={styles.month}>
      <button disabled={!offset} aria-label="Предыдущий месяц" onClick={()=>setOffset(offset-1)}>‹</button>
      <h2>{month(m.month)}</h2>
      <button disabled={offset===11} aria-label="Следующий месяц" onClick={()=>setOffset(offset+1)}>›</button>
    </div>
    <div className={styles.hero} aria-live="polite">
      {m.total<0?"Не хватает на месяц":"Останется на месяц"}
      <strong>{plan.bills.some(b=>b.approx)?"≈ ":""}{money(Math.abs(m.total))}</strong>
      {plan.income.some(v=>v.skipped)?"Не все доходы заполнены":"После платежей и накоплений"}
    </div>
    <div className={styles.segments}>
      <button aria-pressed={!daily} onClick={()=>setDaily(false)}>Обзор</button>
      <button aria-pressed={daily} onClick={()=>setDaily(true)}>По дням</button>
    </div>
    {open+m.low<0&&<p className={styles.alert}>{m.gap?label(m.gap):"В начале месяца"} может не хватить {money(-open-m.low)}</p>}
    {daily?<div className={styles.sheet}>
      <p>В начале месяца · {money(open)}</p>
      {m.events.map((e,j)=><div key={j} className={styles.event}>
        <strong>{Number(e.date.slice(-2))}</strong>
        <span>{e.title}<small>{names[e.owner]}</small></span>
        <b>{e.value?(e.approx?"≈ ":"")+(e.value>0?"+":"")+money(e.value):""}</b>
        {m.events[j+1]?.date!==e.date&&<small>Остаток к вечеру · {money(open+e.after)}</small>}
      </div>)}
      {!m.events.length&&<p>В этом месяце нет запланированных событий.</p>}
    </div>:<>
      <div className={styles.sheet}>
        <p>Доходы <b>{money(m.sums.income)}</b></p>
        <p>Долги <b>{money(m.sums.debts)}</b></p>
        <p>Ежемесячные траты <b>{money(m.sums.bills)}</b></p>
        <p>Накопления <b>{money(m.sums.goal)}</b></p>
      </div>
      {g&&target>0&&<><strong>{g.name}</strong><progress value={saved} max={target} aria-label={g.name}/>
        <small>К концу месяца · {money(saved)} из {money(target)}</small></>}
    </>}
    <small>Расчёт по плану с {label(plan.start+"-01")}. Повседневные покупки не вычитаются. Примерные суммы отмечены знаком ≈.</small>
    <button className={styles.primary} onClick={edit}>Изменить бюджет</button>
    <button className={styles.remove} onClick={remove}>Удалить план</button>
  </>;
}

function Planner({data,initial,close,update,mode}:{data:BudgetReply;initial:Scope|null;mode?:PlanMode;close:()=>void;update:(x:BudgetReply)=>void}){
  const [scope,setScope]=useState<Scope|null>(initial);
  const target=mode?.change;
  const plan=initial?data[initial]?.plan:undefined;
  const step=target?.kind==="bills"?3:target?.kind==="debts"?2:target?.kind==="income"?1:4;
  const [page,setPage]=useState(initial?(data[initial]?target?step:mode?.edit?5:6:1):0);
  const [person,setPerson]=useState(target?.kind==="income"?target.index:0);
  const [quick,setQuick]=useState(!!target);
  const [busy,setBusy]=useState(false),[error,setError]=useState("");
  const [conflict,setConflict]=useState(false);
  const [item,setItem]=useState<Item|null>(()=>{
    if(!plan||!target||(target.kind!=="bills"&&target.kind!=="debts"))return null;
    return {row:plan[target.kind][target.index],index:target.index};
  });
  const [income,setIncome]=useState(()=>plan?.income[person]??emptyIncome());
  const [goal,setGoal]=useState(()=>plan?.goal??emptyGoal());
  const [plans,setPlans]=useState(()=>{
    const start=monthKey(current(),1);
    return {couple:data.couple?.plan??newBudget(start,true),personal:data.personal?.plan??newBudget(start,false)};
  });
  const ask=useConfirmation(),top=useRef<HTMLDivElement>(null),message=useRef<HTMLParagraphElement>(null);
  const selected=scope??"personal",p=plans[selected],record=data[selected];
  const shared=selected==="couple",names=shared?["Вы",data.partner||"Партнёр","Вместе"]:["Вы"];
  const m=project(p,Math.max(0,distance(p.start,current())));
  const editing=!!item;
  useUpdateBlocker(busy||page<6);
  useEffect(()=>{top.current?.scrollIntoView({block:"nearest"})},[page,person,editing]);
  useEffect(()=>{if(error)message.current?.scrollIntoView({block:"nearest"})},[error]);
  function change(part:Partial<BudgetPlan>){setPlans({...plans,[selected]:{...p,...part}})}
  function go(step:number,personIndex=0,shortcut=false){
    setError("");setItem(null);setQuick(shortcut);setPage(step);setPerson(personIndex);
    if(step===1)setIncome(p.income[personIndex]);
    if(step===4)setGoal(p.goal??emptyGoal());
  }
  function next(){go(quick?5:page+1)}
  function back(){
    if(item){setError("");setItem(null);return}
    if(quick){go(5);return}
    if(page===1&&person===1){go(1);return}
    go(page-1,page===2&&shared?1:0);
  }
  async function save(remove=false){
    if(!scope||busy)return;
    if(remove&&!await ask("Удалить план",shared?"План и его события исчезнут у обоих участников.":"План и его события исчезнут из календаря."))return;
    if(!remove){
      const problem=budgetError(p,shared);
      if(problem){setError(problem);return}
      if(shared&&!await ask("Сохранить общий бюджет","Вы оба увидите суммы, долги и события. Каждый сможет изменить или удалить план."))return;
    }
    setBusy(true);setError("");
    try{
      const response=await fetch(endpoint,{method:remove?"DELETE":"PUT",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({viewer:data.viewer,association:shared?data.association:null,scope,revision:record?.revision??null,plan:remove?undefined:p})});
      const result=await response.json();
      if(!response.ok){
        if(response.status===409)setConflict(true);
        setError(result.error||"Не удалось сохранить план.");return;
      }
      notifyCalendarDataUpdated();update(result);
      if(remove)close();else go(6);
    }catch{setError("Проверьте соединение и повторите попытку.")}
    finally{setBusy(false)}
  }
  function pay(skip:boolean){
    const value=skip?emptyIncome():{...income,skipped:false};
    const problem=incomeError(value);
    if(problem){setError(problem);return}
    change({income:p.income.map((v,i)=>i===person?value:v)});
    if(!quick&&shared&&!person)go(1,1);else next();
  }
  async function finishItem(remove=false){
    if(!item)return;
    const {index,row}=item;
    if(remove&&!await ask("Убрать платёж",row.name+" исчезнет из плана после сохранения."))return;
    const issue="cat" in row?billError(row):debtError(row);
    if(!remove&&issue){setError(issue);return}
    if(!remove&&!("cat" in row)&&row.end<p.start+"-01"){setError("Долг заканчивается до начала плана.");return}
    function replace<T>(list:T[],v:T){
      return remove?list.filter((_,i)=>i!==index):index<0?[...list,v]:list.map((x,i)=>i===index?v:x);
    }
    if("cat" in row)change({bills:replace(p.bills,row)});
    else change({debts:replace(p.debts,row)});
    setItem(null);setError("");
  }
  function controls(title:string,fn:()=>void,disabled=false){
    return <button type="button" className={styles.primary} disabled={disabled} onClick={fn}>{title}</button>;
  }
  const action=quick?"К проверке":"Далее";
  const firstOwner=shared?2:0;
  let section:ReactNode;
  if(item){
    section=<><ItemEditor row={item.row} names={names} set={row=>setItem({...item,row})}/>
      {controls(item.index<0?"Добавить":"Готово",()=>void finishItem())}
      {item.index>=0&&<button className={styles.remove} onClick={()=>void finishItem(true)}>Удалить</button>}</>;
  }else if(page===0){
    section=<>
      <div className={styles.lake}/>
      <h2>У вас общий бюджет?</h2>
      {(["couple","personal"] as const).map(s=><button key={s} disabled={s==="couple"&&!data.association}
        aria-pressed={scope===s} className={styles.choice} onClick={()=>setScope(s)}>
        <strong>{s==="couple"?"Да, общий":"У каждого свой"}</strong>
        <small>{s==="personal"?"Только ваши доходы и платежи. План виден только вам.":data.association?
          "Доходы, долги и расходы обоих. План виден вам двоим.":"Сначала пригласите партнёра."}</small>
      </button>)}
      <small>Общий и личный планы ведутся отдельно. {scope&&record?"План уже настроен.":"Новый план начнётся "+label(monthKey(current(),1)+"-01")+"."}</small>
      {controls(record?"Открыть план":"Далее",()=>go(record?6:1),!scope)}
    </>;
  }else if(page===1){
    section=<><IncomeEditor value={income} set={setIncome} person={names[person]} other={shared?p.income[1-person]:undefined}/>
      {controls(action,()=>pay(false))}
      <button onClick={()=>pay(true)}>{person?"Партнёр заполнит позже":"Пропустить пока"}</button></>;
  }else if(page===2||page===3){
    const debt=page===2,list=debt?p.debts:p.bills;
    section=<>
      <h2>{debt?"Какие есть долги?":"Что оплачиваете каждый месяц?"}</h2>
      <small>{debt?"Добавьте кредиты, ипотеку или рассрочку. Общий долг укажите один раз.":"Для ЖКХ можно добавить дату передачи показаний."}</small>
      {!!list.length&&<div className={styles.sheet}>
        {list.map((row,index)=><Line key={index} title={row.name} click={()=>setItem({row,index})}
          detail={names[row.owner]+" · "+("cat" in row?row.day+"-го"+(row.meter?" · показания "+row.meter+"-го":""):label(row.next)+" — "+label(row.end))}
          amount={("approx" in row&&row.approx?"≈ ":"")+money(cents(row.sum))}/>)}
        <p>В месяц <b>{money(list.reduce((s,v)=>s+cents(v.sum),0))}</b></p>
      </div>}
      {debt?<button className={styles.soft} onClick={()=>setItem({index:-1,row:{name:"",owner:firstOwner,bank:"",start:"",amount:"",sum:"",next:"",end:""}})}>+ Добавить долг</button>:
        <div className={styles.services}>{services.map((s,cat)=><button key={s} onClick={()=>setItem({index:-1,row:{
          cat,name:cat===3||cat===5?"":s,owner:firstOwner,sum:"",day:billDay[cat],meter:cat===0?23:0,approx:cat===0}})}>+ {s}</button>)}</div>}
      {controls(quick||list.length?action:debt?"Нет долгов":"Пропустить",next)}
    </>;
  }else if(page===4){
    section=<><Goals g={goal} set={setGoal}/>
      {controls("Проверить бюджет",()=>{
        const issue=goalError(goal);if(issue){setError(issue);return}
        change({goal});next();
      })}
      <button onClick={()=>{change({goal:null});next()}}>{p.goal?"Убрать из плана":"Пропустить"}</button></>;
  }else if(page===5){
    section=<><h2>Проверьте бюджет</h2>
      <div className={styles.hero}>{month(m.month)} · {m.total<0?"не хватает":"останется"}
        <strong>{p.bills.some(v=>v.approx)?"≈ ":""}{money(Math.abs(m.total))}</strong>
        {p.income.some(v=>v.skipped)?"Учтены только заполненные доходы":"После платежей и накоплений"}</div>
      <div className={styles.sheet}>
        {p.income.map((a,i)=><Line key={i} title={names[i]} detail={a.skipped?"Добавить доход":a.parts.map(d=>d.day+"-го").join(", ")} click={()=>go(1,i,true)}
          amount={a.skipped?"":money(cents(a.amount)+cents(a.extra))}/>)}
        <Line title="Долги" amount={money(m.sums.debts)} click={()=>go(2,0,true)}/>
        <Line title="Ежемесячные траты" amount={money(m.sums.bills)} click={()=>go(3,0,true)}/>
        <Line title="Накопления" detail={p.goal?.name} amount={money(m.sums.goal)} click={()=>go(4,0,true)}/>
      </div>
      <Field name={"Остаток на "+label(p.start+"-01")+", ₽"} value={p.opening} set={opening=>change({opening})} hint="0"/>
      <label>Напоминания<select value={p.lead} onChange={e=>change({lead:+e.target.value})}>
        {[-1,0,1,3,7].map((n,i)=><option key={n} value={n}>{["Выключены","В тот же день","За день","За 3 дня","За неделю"][i]}</option>)}
      </select></label>
      <small>{shared?"План и календарные события с суммами увидите вы оба. При выходе из пары общий план и его события удалятся.":"План и события с суммами увидите только вы."} Ранее созданные отдельные графики сюда не входят.</small>
      {controls("Сохранить план",()=>void save())}
    </>;
  }else section=<Projection mode={mode} plan={p} names={names} edit={()=>go(5)} remove={()=>void save(true)}/>;
  return <AppDialog title={page?shared?"Общий бюджет":"Личный бюджет":"Финансы"} closeDisabled={busy} onClose={close}>
    <fieldset className={styles.flow} disabled={busy||conflict} onChange={()=>setError("")}>
      <div ref={top} className={styles.nav}>
        {page>0&&<button onClick={page===6?()=>go(0):back}>‹ {page===6?"Выбор бюджета":"Назад"}</button>}
        {page<6&&<span>{steps[page]} · {page+1} из 6</span>}
      </div>
      {page<6&&<div className={styles.track}>{steps.map((s,i)=><i key={s} data-filled={i<=page}/>)}</div>}
      {section}
    </fieldset>
    {error&&<p role="alert" ref={message} className={styles.alert}>{error}</p>}
    {busy&&<p role="status">Сохраняем…</p>}
  </AppDialog>;
}

const civilDay=()=>{
  const now=new Date();
  return current()+"-"+String(now.getDate()).padStart(2,"0");
};
const dateLabel=(date:string)=>new Date(date+"T12:00:00").toLocaleDateString("ru-RU",{day:"numeric",month:"long"});
type RecordPayment = (entry:BudgetEvent,reference:string)=>void;
function Payments({data,scope,notes,update,refresh,open,onRecord}:{onRecord?:RecordPayment;data:BudgetReply;scope:Scope;notes:Set<string>;update:(x:BudgetReply)=>void;refresh:()=>void;open:(scope:Scope,mode:PlanMode)=>void}) {
  const {link,clearLink}=useAmounts();
  const [selected,select]=useState<BudgetEvent|undefined>(scope==="couple"?link.entry:undefined);
  useEffect(()=>{if(link.entry)clearLink()},[link,clearLink]);
  const [offset,setOffset]=useState(()=>{
    const schedule=data[scope]?.plan;
    if(!selected||!schedule)return 0;
    return Math.min(11,Math.max(0,distance(monthDetails(schedule).month,selected.date)));
  });
  const [busy,setBusy]=useState(false);
  const [problem,setProblem]=useState("");
  const [all,setAll]=useState(false);
  const {hidden}=useAmounts();
  const amount=(value:number)=>showMoney(value,hidden);
  const record=data[scope];
  useUpdateBlocker(busy);
  if(!record)return null;
  const {plan,revision}=record;
  const m=monthDetails(plan,offset);
  // Only open a fresh occurrence in the current plan. A partner may have
  // changed or removed the entry since the home summary was read.
  const detailEntry=selected&&m.events.find(e=>e.kind===selected.kind&&e.index===selected.index&&
    e.title===selected.title&&e.date===selected.date&&e.value===selected.value);
  const reference=detailEntry&&scope==="couple"?paymentReference(detailEntry,m.events):"";
  const payments=m.events.filter(e=>e.value<0&&(e.kind==="bills"||e.kind==="debts"));
  const upcoming=m.events.filter(e=>!e.paidOn&&e.date>=civilDay()&&e.value!==0&&
    (scope==="personal"||!isRecorded(e,m.events,notes))).slice(0,3);
  const monthTitle=month(m.month);
  const detail=(e:BudgetEvent)=>e.owner===2?"Вместе":e.owner===0?"Вы":data.partner||"Партнёр";
  async function mark(entry:BudgetEvent){
    if(busy)return;
    setBusy(true);setProblem("");
    try{
      const response=await fetch(endpoint,{method:"PATCH",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({viewer:data.viewer,scope,association:scope==="couple"?data.association:null,revision,
          kind:entry.kind,index:entry.index,month:m.month,markedOn:civilDay(),paid:!entry.paidOn})});
      const result=await response.json();
      if(!response.ok){
        if(response.status===409)refresh();
        setProblem(result.error||"Не удалось сохранить отметку.");return;
      }
      update(result);
      notifyCalendarDataUpdated();
    }catch{setProblem("Проверьте соединение и повторите попытку.")}
    finally{setBusy(false)}
  }
  return <fieldset disabled={busy} className={styles.payments}>
    <div className={styles.summary}>
      <div className={styles.calendar}>
        <label><span>{monthTitle} ⌄</span>
          <select aria-label="Месяц плана" value={offset} onChange={ev=>setOffset(Number(ev.target.value))}>
            {Array.from({length:12},(_,i)=><option key={i} value={i}>{month(monthKey(plan.start,m.index-offset+i))}</option>)}
          </select>
        </label>
        <span>✓ План активен</span>
        <button aria-label="Предыдущий месяц" disabled={!offset} onClick={()=>setOffset(offset-1)}>‹</button>
        <button aria-label="Следующий месяц" disabled={offset>=11} onClick={()=>setOffset(offset+1)}>›</button>
      </div>
      <button className={styles.balance} disabled={hidden} onClick={()=>open(scope,{offset})}>
        <strong>{!hidden&&plan.bills.some(b=>b.approx)?"≈ ":""}{amount(Math.abs(m.total))}</strong>
        <span>{m.total<0?"Не хватает по плану":"Останется по плану"} ›</span>
      </button>
      <div className={styles.breakdown}>
        <span>Доходы<b>{amount(m.sums.income)}</b></span>
        <span>Платежи<b>{amount(m.sums.debts+m.sums.bills)}</b></span>
        <span>Накопления<b>{amount(m.sums.goal)}</b></span>
      </div>
    </div>
    <div className={styles.upcoming}>
      <div className={styles.listTitle}><h3>Ближайшие</h3>
        <button disabled={hidden} onClick={()=>open(scope,{offset,daily:true})}>По дням ›</button>
      </div>
      {upcoming.map((e,i)=><button disabled={hidden} className={styles.upcomingRow} key={i} onClick={()=>select(e)}>
        <span aria-hidden="true"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
          <path d={e.kind==="goal"?"M21 12a9 9 0 1 1-9-9M17 12a5 5 0 1 1-5-5M12 12l9-9m-4 0v4h4":e.kind==="income"?"M12 3v15m-6-6 6 6 6-6M4 21h16":
            e.kind==="bills"&&plan.bills[e.index].cat===1?"M2 9q10-9 20 0M5 12q7-6 14 0M8 15q4-3 8 0M12 18v1":"M3 5h18v14H3ZM3 10h18M6 15h4"}/>
        </svg></span>
        <span>{e.title}<small>{shortDate(e.date)} · {detail(e)}</small></span>
        <b>{e.value>0?"+":"−"}{amount(Math.abs(e.value))}</b>
      </button>)}
      {!upcoming.length&&<small>На этот месяц больше нет операций по плану.</small>}
    </div>
    {payments.length>0&&<div className={styles.checklist}>
      <h3>Обязательные платежи</h3>
      <small aria-live="polite">{monthTitle} · Оплачено {payments.filter(e=>!!e.paidOn).length} из {payments.length}</small>
      {payments.slice(0,all?undefined:4).map(e=>
        <div className={styles.payment} key={e.kind+e.index}>
          <button type="button" className={styles.check} disabled={hidden} role="checkbox" aria-label={e.title}
            aria-checked={!!e.paidOn} onClick={()=>void mark(e)}>
            <span aria-hidden="true">{e.paidOn?"✓":""}</span>
          </button>
          <button type="button" className={styles.paymentInfo} disabled={hidden} onClick={()=>select(e)}>
          <span>{e.paidOn?<s>{e.title}</s>:e.title}
            <small>{e.paidOn?"Оплачено "+dateLabel(e.paidOn):"До "+dateLabel(e.date)}</small>
          </span>
          <b>{e.approx?"≈ ":""}{amount(-e.value)}</b>
          </button>
        </div>)}
      {payments.length>4&&<button className={styles.soft} onClick={()=>setAll(!all)}>{all?"Свернуть":"Все платежи · "+payments.length}</button>}
    </div>}
    {selected&&!hidden&&<AppDialog title={detailEntry?.title??"План обновился"} onClose={()=>select(undefined)}>
      {detailEntry?<div className={styles.flow}>
        <h2>{amount(Math.abs(detailEntry.value))}</h2>
        <small>{detailEntry.kind==="income"?"Поступление":detailEntry.kind==="goal"?"Перевод в копилку":
          detailEntry.kind==="debts"?"Платёж по кредиту":"Ежемесячный платёж"}</small>
        <div className={styles.sheet}>
          <p>По плану <b>{label(detailEntry.date)}</b></p>
          <p>{detailEntry.value>0?"Получатель":"Участник"} <b>{detail(detailEntry)}</b></p>
          {detailEntry.paidOn&&<p>Оплачено {dateLabel(detailEntry.paidOn)}</p>}
        </div>
        <small>{scope==="couple"?"Общий план виден вам обоим.":"Этот план видите только вы."}</small>
        <button type="button" className={styles.primary} onClick={()=>{
          select(undefined);open(scope,{offset,change:detailEntry});
        }}>Изменить запись</button>
        {reference&&notes.has(reference)?<p>Расход записан</p>:reference&&m.month===current()&&<>
          <button type="button" className={styles.soft} disabled={!onRecord} onClick={()=>{
            select(undefined);onRecord?.(detailEntry,reference);
          }}>Записать в расходы</button>
          <small>Расход увидите оба. Галочка оплаты и сумма по плану не изменятся.</small>
        </>}
      </div>:<p>Запись изменилась. Выберите её заново в плане.</p>}
    </AppDialog>}
    {problem&&<p role="alert">{problem}</p>}
    <button className={styles.modify} disabled={hidden} onClick={()=>open(scope,{offset,edit:true})}>Изменить план</button>
  </fieldset>;
}

export default function BudgetPanel({notes=new Set<string>(),onPersonalTab,onRecord}:{onRecord?:RecordPayment;notes?:Set<string>;onPersonalTab?:(personal:boolean)=>void}){
  const offline=useOfflineState()?.disconnected===true;
  const [data,setData]=useState<BudgetReply|null>(null);
  const [error,setError]=useState(false),[retry,setRetry]=useState(0);
  const [open,setOpen]=useState<{scope:Scope|null;mode?:PlanMode}|null>(null);
  const [picked,setPicked]=useState<Scope|null>(null);
  const {hidden}=useAmounts();
  const scope=picked??(data?.couple||data?.association&&!data.personal?"couple":"personal");
  // The ledger belongs to a space even before a second member joins.
  // Only the explicit private tab hides it, never the sole available plan.
  useEffect(()=>{if(data)onPersonalTab?.(!!data.association&&scope==="personal")},[data,onPersonalTab,scope]);
  useEffect(()=>{
    if(open||offline)return;
    const c=new AbortController();
    fetch(endpoint,{cache:"no-store",signal:c.signal}).then(async res=>{
      if(!res.ok)throw Error();
      const body=await res.json();
      if(!c.signal.aborted){setData(body);setError(false)}
    }).catch(()=>{if(!c.signal.aborted){setError(true);setData(null)}});
    return ()=>c.abort();
  },[retry,open,offline]);
  return <section className={styles.panel} aria-label="Финансовый план">
    {offline&&!open?<p>Для финансового плана нужен интернет.</p>:data?<>{data.association&&<div className={styles.switcher}>{(["couple","personal"] as const).map(s=>
      <button key={s} aria-pressed={s===scope} onClick={()=>setPicked(s)}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" aria-hidden="true"><path d={s==="personal"?"M5 10h14v11H5zM8 10V7a4 4 0 1 1 8 0v3M12 14v3":"M3 20v-1a6 6 0 0 1 12 0v1H3ZM9 4a3.5 3.5 0 1 0 .1 0M15 5a3 3 0 0 1 0 6m2 2q5 1 5 7h-5"}/></svg>
        {s==="personal"?"Личный":"Общий"}
      </button>)}</div>}
      {scope==="personal"&&<small>Личный план видите только вы</small>}
      {data[scope]?<Payments key={data.viewer+scope} scope={scope} notes={notes} onRecord={onRecord}
        data={data} update={setData} refresh={()=>setRetry(r=>r+1)} open={(scope,mode)=>setOpen({scope,mode})}/>
        :<div className={styles.blank}>
          <h2>{scope==="personal"?"Личный план":"Общий план"}</h2>
          <p>Добавьте доходы и платежи, чтобы видеть, сколько останется к концу месяца.</p>
          <button disabled={hidden} className={styles.primary} onClick={()=>setOpen({scope:picked})}>Настроить бюджет</button>
        </div>}
      {open&&<Planner data={data} initial={open.scope} mode={open.mode} close={()=>setOpen(null)}
        update={next=>{if(data.personal?.revision!==next.personal?.revision)setPicked("personal");
          if(data.couple?.revision!==next.couple?.revision)setPicked("couple");setData(next)}}/>}
    </>:error?<button onClick={()=>setRetry(retry+1)}>Не удалось загрузить план. Повторить</button>:<p>Загружаем план…</p>}
  </section>;
}
