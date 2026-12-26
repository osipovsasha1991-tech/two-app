"use client";

import Image from "next/image";
import { useEffect, useRef, useState } from "react";
import carCatalog from "@/lib/car-catalog.json";
import { catalogValue, searchMakes } from "@/lib/car-selection.mjs";
import { normalizeDateOnlyValue } from "@/lib/calendar-core.mjs";
import { formatCurrencyAmount } from "@/lib/finance-core.mjs";
import ReminderDays from "./reminder-days";
import styles from "./vehicles.module.css";

const makes = Object.keys(carCatalog);
const catalog: Record<string, string[]> = carCatalog;
const featured: Record<string, string[]> = {
  Toyota: ["Camry", "RAV4", "Corolla", "Land Cruiser", "Highlander"],
  BMW: ["X5", "X3", "3 серии", "5 серии", "X6"],
  Kia: ["Rio", "Sportage", "Ceed", "Sorento"],
  Hyundai: ["Solaris", "Creta", "Tucson", "Santa Fe"],
  "Lada (ВАЗ)": ["Vesta", "Granta", "Niva", "Largus"],
  Volvo: ["XC60", "XC90", "XC40"],
};
const popular = ["Toyota", "BMW", "Kia", "Hyundai", "Mercedes-Benz", "Audi", "Volkswagen", "Lada (ВАЗ)"];
const steps = ["Марка", "Модель", "Фото", "Доступ", "ОСАГО", "КАСКО", "Техобслуживание"];
const kinds = ["osago", "kasko", "service"] as const;
type Kind = typeof kinds[number];
type Plan = { start: string; end: string; manual: boolean; cost: string; days: number; files: File[] };
type Plans = Partial<Record<Kind, Plan>>;
type Props = {
  hasCouple: boolean; busy: boolean; conflict: boolean; retryFiles: boolean; error: string;
  onSave: (form: FormData) => Promise<void>; onExit: () => void; clearError: () => void;
};

function policyEnd(start: string) {
  if (!start) return "";
  const d = new Date(start + "T00:00:00Z");
  d.setUTCFullYear(d.getUTCFullYear() + 1);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.getUTCFullYear() > 2100 ? "" : d.toISOString().slice(0, 10);
}

function blank(kind: Kind): Plan {
  const start = normalizeDateOnlyValue(new Date())!;
  return { start, end: kind === "service" ? "" : policyEnd(start), manual: false, cost: "", days: 7, files: [] };
}

const amount = (cost: string) => cost.replace(/\s/gu, "").replace(",", ".");
const dateLabel = (value: string) => new Date(value).toLocaleDateString("ru-RU", {timeZone:"UTC"});
const rubles = (value: number) => formatCurrencyAmount(value, "RUB");

function Preview({ photo }: { photo: { file: File; url: string } }) {
  const [failed, setFailed] = useState(false);
  return failed ? <p>{photo.file.name} · Браузер не поддерживает предпросмотр.</p> :
    <Image alt="Ваше фото" unoptimized src={photo.url} width={600} height={340}
      className={styles.cover} onError={() => setFailed(true)} />;
}

function ModelSearch({ brand, query, setQuery, select }: {
  brand?: string; query: string; setQuery: (value: string) => void; select: (value: string) => void;
}) {
  const [all, setAll] = useState(false);
  const list = brand ? (Object.hasOwn(catalog,brand) ? catalog[brand] : []) : makes;
  const first = brand ? (Object.hasOwn(featured,brand) ? featured[brand] : []) : popular;
  const q = query.trim().toLowerCase();
  const options = q ? brand ? list.filter(name => name.toLowerCase().includes(q)) : searchMakes(makes, q)
    : all ? list : Array.from(new Set([...first.filter(x=>list.includes(x)), ...list]));
  return <>
    <p>{brand || "Выберите из списка или введите свою марку."}</p>
    <input type="search" aria-label={brand ? "Модель" : "Марка"} autoComplete="off" maxLength={60}
      placeholder={brand ? "Поиск по модели" : "Поиск по марке"} value={query} enterKeyHint="next"
      onChange={event=>{ setQuery(event.target.value); setAll(false); }} />
    {options.length ? <>
      <div className={styles.line}>
        <span>{q ? `Найдено · ${options.length}` : "Быстрый выбор"}</span>
        {options.length>8 && <button className={styles.link} type="button" onClick={()=>setAll(!all)}>
          {all ? "Свернуть" : q ? "Показать все" : brand ? "Все модели" : "Все марки"}
        </button>}
      </div>
      <div className={styles.suggestions}>
        {options.slice(0,all ? options.length : 8).map(item=>
          <button type="button" key={item} onClick={()=>select(item)}>{item}</button>)}
      </div>
    </> : <p className={styles.note}>Введите свой вариант и нажмите «Далее».</p>}
  </>;
}

function PlanEditor({ kind, plan, set, shared }: {
  kind: Kind; plan: Plan; set: (p: Plan) => void; shared: boolean;
}) {
  const service = kind==="service";
  const label = service ? "ТО" : kind==="osago" ? "ОСАГО" : "КАСКО";
  return <>
    {!service && <label>Начало {label}
      <input type="date" required min="1900-01-01" max="2100-12-31" value={plan.start}
        onChange={e=>set({...plan,start:e.target.value,end:plan.manual?plan.end:policyEnd(e.target.value)})}/>
    </label>}
    <label>{service ? "Дата ТО" : "Окончание "+label}
      <input type="date" required min={service ? "1900-01-01" : plan.start || "1900-01-01"} max="2100-12-31"
        value={plan.end} onChange={e=>set({...plan,end:e.target.value,manual:true})}/>
    </label>
    <label>Стоимость {label}, ₽
      <input inputMode="decimal" maxLength={16} placeholder="Необязательно" value={plan.cost}
        onChange={e=>set({...plan,cost:e.target.value})}/>
    </label>
    <ReminderDays name={kind+"Days"} label={label} days={plan.days} onChange={days=>set({...plan,days})}/>
    {!service && <label className={styles.pick}>Документы {label}
      <input type="file" multiple onChange={e=>{
        if(e.target.files?.length) set({...plan,files:[...plan.files,...Array.from(e.target.files)]});
        e.target.value="";
      }}/>
    </label>}
    {plan.files.map((file,i)=><div className={styles.file} key={i}>
      <span>{file.name}</span><button type="button" onClick={()=>set({...plan,files:plan.files.filter((_,n)=>n!==i)})}>Убрать</button>
    </div>)}
    <p className={styles.note}>{service ? "Дата ТО" : "Дата окончания полиса"} появится в календаре.
      {shared ? " Запись будет видна вам обоим." : " Запись увидите только вы."}</p>
  </>;
}

export default function VehicleWizard({ hasCouple, busy, onSave, onExit, conflict, retryFiles, error, clearError }: Props) {
  const [step, setStep] = useState(0);
  const [quick, setQuick] = useState(false);
  const [query, setQuery] = useState("");
  const [make, setMake] = useState("");
  const [pendingMake, setPendingMake] = useState("");
  const [model, setModel] = useState("");
  const [nickname, setNickname] = useState("");
  const [photo, setPhoto] = useState<{ file: File; url: string }>();
  useEffect(() => () => { if (photo) URL.revokeObjectURL(photo.url); }, [photo]);
  const [documents, setDocuments] = useState<File[]>([]);
  const [shared, setShared] = useState<boolean|null>(hasCouple ? null : false);
  const [plans, setPlans] = useState<Plans>({});
  const [draft, setDraft] = useState<Plan>();
  const [problem, setProblem] = useState("");
  const header = useRef<HTMLDivElement>(null);
  const kind = kinds[step-4];
  const service = kind==="service";
  const review = step===7;
  const editingPlan = !!draft;
  const name = make+" "+model;
  const backToReview = quick && step!==0;
  const label = steps[step];
  const costs = Object.values(plans).map(p=>amount(p.cost)).filter(Boolean);

  useEffect(()=>{
    header.current?.scrollIntoView({block:"nearest"});
    header.current?.focus({preventScroll:true});
  },[step,editingPlan]);

  function go(next: number, shortcut = false) {
    setProblem(""); clearError(); setStep(next); setQuick(shortcut);
    setDraft(plans[kinds[next-4]]);
    setQuery(next===0 ? (pendingMake || make) : next===1 ? model : "");
  }

  function select(text: string) {
    if(!text.trim())return;
    if(step===0){
      const brand = catalogValue(makes,text,true) ?? text.trim();
      go(1, quick);
      if(brand!==make)setQuery("");
      setPendingMake(brand);
    }else{
      const list = Object.hasOwn(catalog,pendingMake) ? catalog[pendingMake] : [];
      setMake(pendingMake);
      setModel(catalogValue(list,text) ?? text.trim());
      go(quick?7:2);
    }
  }

  function finishPlan(value?: Plan) {
    if(value){
      if(amount(value.cost)&&!/^\d{1,9}(\.\d{1,2})?$/.test(amount(value.cost)))return setProblem("Введите сумму в рублях, например 12 500,50.");
      if(value.files.some(f=>!f.size||f.size>20*1024*1024))return setProblem("Каждый файл должен быть непустым и не больше 20 МБ.");
    }
    const next={...plans};
    if(value)next[kind]=value;else delete next[kind];
    setPlans(next);
    go(quick?7:step+1);
  }

  function submit() {
    if(busy||conflict)return;
    if(step<2)return select(query);
    if(step===2)return go(quick?7:3);
    if(step===3){if(shared!==null)go(quick?7:4);return}
    if(!review)return draft ? finishPlan(draft) : setDraft(blank(kind));
    if(!make||!model||shared===null)return;
    if(documents.some(f=>!f.size||f.size>20*1024*1024))return setProblem("Каждый файл должен быть непустым и не больше 20 МБ.");
    const data=new FormData();
    data.set("make",make); data.set("model",model); data.set("nickname",nickname);
    if(shared&&hasCouple)data.set("shared","on");
    if(photo)data.set("photo",photo.file);
    for (const file of documents) data.append("documentFiles",file);
    for(const k of kinds){
      const p=plans[k]; if(!p)continue;
      data.set(k,"on");
      if(k!=="service")data.set(k+"Start",p.start);
      data.set(k==="service"?"serviceDate":k+"End",p.end);
      data.set(k+"Cost",p.cost); data.set(k+"Days",String(p.days));
      for(const file of p.files)data.append(k+"Files",file);
    }
    void onSave(data);
  }

  const action = review ? retryFiles?"Повторить загрузку":"Сохранить автомобиль" :
    kind&&!draft ? service?"Указать дату ТО":"Добавить полис" :
    step===2&&!photo?"Пропустить":backToReview?"К проверке":step===6?"Проверить данные":"Далее";
  const heading = ["Какая марка?","Какая модель?","Добавим фото?","Показывать партнёру?"][step] ??
    (review ? "Проверьте данные" : draft ? service?"Следующее ТО":"Полис "+label : service?"Запланировать ТО?":"Добавить "+label+"?");
  const edit = (index:number,title:string,detail:string) => <button type="button" key={index} onClick={()=>go(index,true)}>
    <span><strong>{title}</strong><small>{detail}</small></span>
  </button>;

  return <form className={styles.form} onSubmit={event=>{event.preventDefault();submit()}}>
    <fieldset key={step} disabled={busy||retryFiles||conflict}>
      <div className={styles.progress} ref={header} tabIndex={-1}>
        <button type="button" className={styles.link} onClick={()=>{
          if(step===0&&!quick)return onExit();
          if(quick){setPendingMake(make);return go(7)}
          if(draft&&!plans[kind]){setDraft(undefined);setProblem("");return}
          go(step-1,quick);
        }}>‹ Назад</button>
        {!review && <span>{label} · Шаг {step+1} из 7</span>}
      </div>
      {!review&&<div className={styles.steps} aria-hidden="true">{steps.map((s,i)=><i key={s} data-on={i<=step}/>)}</div>}
      <h3 aria-live="polite" className={styles.question}>{heading}</h3>
      {step<2 && <ModelSearch brand={step===1?pendingMake:undefined} query={query} setQuery={setQuery} select={select}/>}
      {step>=2&&step<=6&&<p>{name}</p>}
      {step===2 && <>
        <label>Название автомобиля · необязательно<input value={nickname} maxLength={60} placeholder="Бусинка" onChange={e=>setNickname(e.target.value)}/></label>
        {photo && <><Preview photo={photo} key={photo.url}/><button type="button" className={styles.link} onClick={()=>setPhoto(undefined)}>Отменить выбор фото</button></>}
        <label className={styles.pick}>{photo?"Заменить фото":"Добавить фото"}
          <input type="file" name="photo" accept="image/jpeg,image/png,image/webp,image/heic,image/heif" onChange={e=>{
            const file=e.target.files?.[0]; e.target.value=""; if(!file)return;
            if(!file.size||file.size>20*1024*1024)return setProblem("Выберите непустое фото до 20 МБ.");
            setPhoto({file,url:URL.createObjectURL(file)});setProblem("");
          }}/>
        </label>
      </>}
      {step===3&&<>
        {photo&&<Preview photo={photo}/>}
        <button type="button" className={styles.choice} aria-pressed={shared===false} onClick={()=>setShared(false)}>
          <strong>Только мне</strong><small>Автомобиль, файлы и расходы увидите только вы.</small>
        </button>
        {hasCouple?<button type="button" className={styles.choice} aria-pressed={shared===true} onClick={()=>setShared(true)}>
          <strong>Для двоих</strong><small>Партнёр увидит фото, документы и расходы. Он сможет изменить или удалить автомобиль.</small>
        </button>:<p>Пока у вас нет пары, автомобиль будет личным.</p>}
      </>}
      {kind && (draft ? <PlanEditor kind={kind} plan={draft} set={p=>{setDraft(p);setProblem("")}} shared={!!shared}/> :
        <p>{service?"Укажите дату следующего ТО и выберите, когда напомнить о визите в сервис.":"Укажите срок действия полиса. В календаре TWO появится дата его окончания."}</p>)}
      {review && <>
        {photo&&<Preview photo={photo}/>}
        <div className={styles.summary}>
          {edit(0,name,"Марка и модель")}
          {edit(2,photo?"Заменить фото":"Добавить фото",nickname||"Фото и название")}
          {edit(3,shared?"Для двоих":"Только мне","Доступ")}
          {kinds.map((k,i)=>{
            const p=plans[k];
            const line=p?[k==="service"?dateLabel(p.end):dateLabel(p.start)+" — "+dateLabel(p.end),
              p.days===0?"в день события":`за ${p.days} дн.`,amount(p.cost)&&rubles(Number(amount(p.cost))),
              p.files.length ? "файлов "+p.files.length : ""].filter(Boolean).join(" · "):"Добавить";
            return edit(4+i,steps[4+i],line);
          })}
        </div>
        {!!costs.length&&<div className={styles.total}><span>План расходов</span><strong>{rubles(costs.reduce((sum,c)=>sum+Math.round(Number(c)*100),0)/100)}</strong></div>}
        <p className={styles.note}>{shared?"Оба участника увидят файлы и даты в календаре.":"Даты и файлы увидите только вы."}</p>
      </>}
    </fieldset>
    {review&&<>
      <label className={styles.pick}>Другие документы<input name="documentFiles" type="file" multiple disabled={busy||retryFiles}
        onChange={e=>{setProblem("");setDocuments([...documents,...Array.from(e.target.files??[])]);e.target.value=""}}/></label>
      {documents.map((file,i)=><div className={styles.file} key={i}><span>{file.name}</span>
        <button type="button" disabled={busy||retryFiles} onClick={()=>{setProblem("");setDocuments(documents.filter((_,n)=>n!==i))}}>Убрать</button></div>)}
      <p className={styles.note}>До 30 документов по 20 МБ каждый, включая полисы.</p>
    </>}
    {(problem||error)&&<p role="alert" className={styles.error}>{problem||error}</p>}
    {conflict?<button type="button" className={styles.primary} onClick={onExit}>Обновить список</button>:
      <button type="submit" className={styles.primary} data-button-variant="primary" disabled={busy||(step<2&&!query.trim())||(step===3&&shared===null)}>
        {busy?"Сохраняем…":action}
      </button>}
    {kind&&<button type="button" className={styles.link} onClick={()=>finishPlan()}>{plans[kind]?"Убрать из карточки":"Пропустить"}</button>}
  </form>;
}
