import Image from "next/image";
import { useState } from "react";
import { russianDayCount } from "@/lib/home-summary-core.mjs";
import type { HomeSummary } from "./page";
import { HomePlan, useAmounts } from "./plan-preview";
import s from "./home-design.module.css";

const designs = [
  ["night", "Вечер", "По умолчанию", "villa"],
  ["classic", "Классика", "Светлые карточки", null],
  ["editorial", "Журнал", "Обложка и список", "lake"],
  ["today", "Сегодня", "Ближайшее событие", "dinner"],
] as const;
export type HomeDesign = typeof designs[number][0];

export const DEFAULT_DESIGN = designs[0][0];

const storageKey = (account: string) => "two:home-design:" + account;

export function readHomeDesign(account: string): HomeDesign {
  try {
    const saved = localStorage.getItem(storageKey(account));
    return designs.find(([id]) => id === saved)?.[0] ?? DEFAULT_DESIGN;
  } catch {
    return DEFAULT_DESIGN;
  }
}

export function HomeDesignPicker({ account, value, onChange }: {
  account: string;
  value: HomeDesign;
  onChange: (design: HomeDesign) => void;
}) {
  const [failed, setFailed] = useState(false);
  function select(id: HomeDesign) {
    onChange(id);
    try {
      localStorage.setItem(storageKey(account), id);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }

  return <fieldset className={s.picker}>
    <legend>Оформление приложения</legend>
    {designs.map(([id, title, caption, image]) => (
      <label key={id}>
        <span className={s.sample} style={image ? { backgroundImage: `url(/home/${image}.webp)` } : undefined}>
          {!image && "TWO"}
        </span>
        <span>{title}<small>{caption}</small></span>
        <input type="radio" name="home-design" value={id} checked={value === id} onChange={() => select(id)} />
      </label>
    ))}
    <p role="status">{failed ? "Не удалось сохранить выбор. Он действует до перезагрузки." : "Только для вашего аккаунта на этом устройстве."}</p>
  </fieldset>;
}

const shortcuts = [
  ["shopping","Покупки","M3 9h18l-2 11H5L3 9ZM2 9h20M6 9l4-6m8 6-4-6M9 12v5m3-5v5m3-5v5"],
  ["finance","Финансы","M5 5h14q3 0 3 3v8q0 3-3 3H5q-3 0-3-3V8q0-3 3-3ZM2 10h20M6 15h4"],
  ["trips","Поездки","M2 10l4 1 4-1-4-7h3l6 7h5q4 2 0 4h-5l-6 7H6l4-7-4-1-4 1 1-2Z"],
  ["recipe","Рецепты","M4 3v6q0 2 3 2t3-2V3M7 3v18M18 21v-8h-4q0-8 4-10Z"],
] as const;

export function openSection(module:string) {
  window.dispatchEvent(new CustomEvent("two:navigate",{detail:{tab:"collection",module}}));
}
type Props = {
  design: Exclude<HomeDesign, "classic">;
  name: string;
  account: string;
  active: boolean;
  hasCouple: boolean;
  summary: HomeSummary | null;
  memories: React.ReactNode;
  failed: boolean;
  retry: () => void;
  navigate: (tab: string) => void;
  setup: () => void;
};
function openCalendar(event?: NonNullable<HomeSummary["nextEvents"]>[number]) {
  const action = event ? { eventId: event.id, eventDate: event.startsAt } : { createEvent: true };
  window.dispatchEvent(new CustomEvent("two:navigate", { detail: { tab: "calendar", ...action } }));
}

export function Shortcuts(){
  return <section className={s.quick}>
    <div><h2>Под рукой</h2><button onClick={()=>openSection("")}>Все дела</button></div>
    <nav aria-label="Под рукой">{shortcuts.map(([id,label,path])=>
      <button key={id} onClick={()=>openSection(id)}>
        <span><svg aria-hidden="true" width="25" height="25" viewBox="0 0 24 24" fill={id==="trips"?"currentColor":"none"} stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round"><path d={path}/></svg></span>
        {label}
      </button>)}</nav>
  </section>;
}

export function StyledHome({ design, name, account, active, hasCouple, summary, failed, retry, navigate, setup, memories }: Props) {
  const {hidden}=useAmounts();
  const [expanded,setExpanded]=useState(false);
  const cover = summary?.couple?.coverPhotoUrl;
  const event = summary?.nextEvents?.[0];
  const eventError = failed || summary?.errors?.includes("nextEvents");
  const count = hasCouple && summary?.daysTogether != null
    ? russianDayCount(summary.daysTogether) + (summary.daysFromRelationshipStart ? " вместе" : " в TWO")
    : null;
  const date=event&&new Date(event.startsAt);
  const title=event?.title.replace(/[\d\s.,]+₽/gu,value=>hidden?" ••• ₽":value);
  return <div className={s.home} data-design={design}>
    <header className={s.cover}>
      {cover && <Image src={cover} alt="Общая фотография пары" width={1200} height={600} unoptimized />}
      <button className={s.photo} aria-label="Открыть фотографии" onClick={()=>navigate("memories")}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="3"/><circle cx="9" cy="10" r="1.5"/><path d="m4 17 5-4 3 2 4-5 5 6"/></svg>
      </button>
      <button className={s.story} onClick={summary?.errors?.includes("relationship")?retry:()=>setExpanded(!expanded)} aria-expanded={expanded}>
        <span>{name.replace(" & "," и ")}</span>
        <strong>{summary?.errors?.includes("relationship")?"Обновить счётчик":count || (hasCouple?"Наша история":"Мой мир")}</strong>
        <i aria-hidden="true"/>
      </button>
    </header>
    {expanded&&<div className={s.dates}>
      <span>{summary?.relationshipStartDate?"Вместе с "+new Date(summary.relationshipStartDate+"T12:00:00").toLocaleDateString("ru-RU",{day:"numeric",month:"long",year:"numeric"}):"Начало отношений"}</span>
      <button onClick={()=>navigate("profile")}>Профиль ›</button>
    </div>}
    {hasCouple?<Shortcuts/>:<button className={s.setup} onClick={setup}>Создать или присоединиться</button>}
    <section aria-label="Ближайшее событие" className={s.event}>
      <button disabled={!eventError && !summary} onClick={eventError ? retry : () => openCalendar(event)}>
        <small>{eventError?"Не удалось обновить планы":"Ближайшее событие"}</small>
        <strong>{eventError?"Повторить":title||(summary?"Создать событие":"Загружаем…")}</strong>
        {!eventError && event && date && <time dateTime={event.startsAt}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4m8-4v4M7 14h2m2 0h2m2 0h2"/></svg>
          {date.toLocaleDateString("ru-RU",{day:"numeric",month:"long",timeZone:event.allDay?"UTC":undefined})}
          {!event.allDay&&", "+date.toLocaleTimeString("ru-RU",{hour:"2-digit",minute:"2-digit"})}
          {event.relativeDate&&" · "+event.relativeDate}
        </time>}
        <span aria-hidden="true">→</span>
      </button>
    </section>
    {hasCouple&&<HomePlan summary={summary} active={active} account={account} open={()=>openSection("finance")}/>}
    {hasCouple&&memories}
  </div>;
}
