import Image from "next/image";
import { useState } from "react";
import { russianDayCount } from "@/lib/home-summary-core.mjs";
import type { CoupleMember, HomeSummary } from "./page";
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

const links = [
  ["calendar", "Календарь", "M4 5h16v16H4z M4 10h16 M8 3v4 M16 3v4"],
  ["memories", "Воспоминания", "M3 4h18v16H3z M3 17l6-6 4 4 3-3 5 5 M16 8h1"],
  ["collection", "Коллекция", "M2 9l5-6h10l5 6-10 12z M2 9h20 M12 21L8 9l4-6 4 6z"],
  ["profile", "Профиль", "M4 21a8 8 0 0 1 16 0 M12 3a4 4 0 1 1 0 8 4 4 0 1 1 0-8"],
] as const;

type Props = {
  design: Exclude<HomeDesign, "classic">;
  name: string;
  members: CoupleMember[];
  hasCouple: boolean;
  summary: HomeSummary | null;
  failed: boolean;
  retry: () => void;
  navigate: (tab: string) => void;
  setup: () => void;
};

function openCalendar(event?: NonNullable<HomeSummary["nextEvents"]>[number]) {
  const action = event ? { eventId: event.id, eventDate: event.startsAt } : { createEvent: true };
  window.dispatchEvent(new CustomEvent("two:navigate", { detail: { tab: "calendar", ...action } }));
}

export function StyledHome({ design, name, members, hasCouple, summary, failed, retry, navigate, setup }: Props) {
  const night = design === "night";
  const today = design === "today";
  const cover = summary?.couple?.coverPhotoUrl;
  const event = summary?.nextEvents?.[0];
  const eventError = failed || summary?.errors?.includes("nextEvents");
  const count = summary?.errors?.includes("relationship")
    ? <button className={s.retry} onClick={retry}>Обновить счётчик</button>
    : hasCouple && summary?.daysTogether != null
      ? russianDayCount(summary.daysTogether) + (summary.daysFromRelationshipStart ? " вместе" : " в TWO")
      : null;

  const featured = <section aria-label="Ближайшее событие" className={s.event}>
    <button disabled={!eventError && !summary} onClick={eventError ? retry : () => openCalendar(event)}>
      <small>{eventError ? "Не удалось обновить планы" : event?.relativeDate || "Ближайшее событие"}</small>
      <strong>{eventError ? "Повторить" : event?.title || (summary ? "Создать событие" : "Загружаем…")}</strong>
      {!eventError && event && <time dateTime={event.startsAt}>{new Date(event.startsAt).toLocaleString("ru-RU", {
        day: "numeric", month: "long", ...(event.allDay ? { timeZone: "UTC" } : { hour: "2-digit", minute: "2-digit" }),
      })}</time>}
      <span aria-hidden="true">→</span>
    </button>
  </section>;

  return <div className={s.home} data-design={design}>
    <header className={s.intro}>
      {!today && <div className={s.cover}>
        {cover && <Image src={cover} alt="Общая фотография пары" width={1200} height={600} unoptimized />}
        {night && <div>{count || (hasCouple ? "Наша история" : "Мой мир")}</div>}
      </div>}
      <div className={s.people}>
        {members.map((member, index) => {
          const label = member.display_name?.trim() || "Участник TWO";
          return <div key={member.user_id}>
            {night && index === 1 && <span aria-hidden="true">♡</span>}
            {member.avatar_url
              ? <Image unoptimized width={90} height={90} src={member.avatar_url} alt={label} />
              : <b aria-hidden="true">{Array.from(label)[0].toLocaleUpperCase("ru")}</b>}
            {night && label}
          </div>;
        })}
      </div>
      <div className={night ? "sr-only" : s.title}>
        <h1>{name}</h1>
        {!night && count && <div>{count}</div>}
      </div>
    </header>
    {!hasCouple && <button className={s.action} onClick={setup}>Создать или присоединиться</button>}
    {today && featured}
    <nav className={s.links} aria-label="Ваш мир">
      {links.map(([tab, title, path]) => {
        if (today && tab === "profile") return null;
        const banner = today && tab === "memories";
        return <button key={tab} onClick={() => navigate(tab)} data-tab={tab}>
          {(!today || banner) && <Image unoptimized src={banner ? cover || "/home/road.webp" : `/home/${tab}.webp`} width={506} height={334} alt="" />}
          {design !== "editorial" && !banner && <svg aria-hidden="true" width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round"><path d={path} /></svg>}
          <span>{title}</span>
        </button>;
      })}
    </nav>
    {!today && featured}
    {(event || eventError) && <button onClick={() => openCalendar()} className={s.action}>＋ Создать событие</button>}
  </div>;
}
