"use client";
import {useOfflineFetch} from "./offline-provider";
import { NotificationHint } from "./notification-device";
import { PartnerReminderButton } from "./partner-reminder-button";
import {ShareButton} from "./smart-cards";
import { russianCalendarDay } from "@/lib/ru-production-calendar.mjs";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import AppDialog from "@/components/app-dialog";
import { CALENDAR_MAX_YEAR, CALENDAR_MIN_YEAR, calendarCategoryLabel, expandCalendarEvents, getCalendarEventDayRange, getCalendarFieldsAtInstant, getCalendarGridDays, selectCalendarMonth, selectCalendarYear, shiftCalendarMonth, zonedLocalDateTimeToIso } from "@/lib/calendar-core.mjs";
import { CALENDAR_DATA_UPDATED_EVENT } from "@/lib/calendar-refresh.mjs";

type CalendarEvent = {
  id: string;
  occurrenceId: string;
  occurrenceStart: string;
  occurrenceEnd?: string | null;
  title: string;
  description: string;
  category: string;
  startsAt: string;
  endsAt: string | null;
  allDay: boolean;
  location: string | null;
  url: string | null;
  timeZone?: string;
  recurrence: { frequency: string; interval: number; until?: string | null };
  reminders: number[];
  scope: "personal" | "couple";
  exceptions: string[];
  overrides?: Array<{ occurrenceStart: string; override: Record<string, unknown> }>;
  seriesOccurrenceStart?: string;
  hasOccurrenceOverride?: boolean;
  canEdit: boolean;
  canRemind?: boolean;
  visibility: "private" | "partner";
  automatic?: boolean;
  vehicleId?: string;
  linkedEntryId?: string | null;
  linkedEntryTitle?: string | null;
  tripId?: string | null;
  linkedPhotoId?: string | null;
  linkedPhotoCount?: number;
};

const pad = (value: number) => String(value).padStart(2, "0");
const dateKey = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const eventDateKey = (event: CalendarEvent, value: string) => event.allDay
  ? value.slice(0, 10)
  : getCalendarFieldsAtInstant(value, event.timeZone || "UTC")?.date ?? dateKey(new Date(value));
function eventTimeLabel(event: CalendarEvent) {
  const range = getCalendarEventDayRange(event);
  const spansDays = range && range.startDate !== range.endDate;
  const clock = (iso: string) => new Date(iso).toLocaleTimeString("ru-RU", {
    hour: "2-digit", minute: "2-digit", timeZone: event.timeZone || "UTC",
  });
  if (!spansDays) {
    if (event.allDay) return "Весь день";
    return clock(event.occurrenceStart) + (event.occurrenceEnd ? "–" + clock(event.occurrenceEnd) : "");
  }
  const date = (key: string) => new Date(key + "T00:00:00Z").toLocaleDateString("ru-RU", {
    day: "numeric", month: "short", timeZone: "UTC",
    year: range.startDate.slice(0, 4) !== range.endDate.slice(0, 4) ? "numeric" : undefined,
  });
  if (event.allDay || !event.occurrenceEnd) return date(range.startDate) + " – " + date(range.endDate) + " · Весь день";
  return date(range.startDate) + ", " + clock(event.occurrenceStart) + " – " + date(range.endDate) + ", " + clock(event.occurrenceEnd);
}

function EventActions({ busy, edit, remove }: { busy: boolean; edit: () => void; remove: () => void }) {
  const menu = useRef<HTMLDetailsElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    function dismiss(e: Event) {
      if (menu.current && !menu.current.contains(e.target as Node)) menu.current.open = false;
    }
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("focusin", dismiss);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("focusin", dismiss);
    };
  }, [open]);
  function choose(action: () => void) {
    if (menu.current) {
      menu.current.open = false;
      menu.current.querySelector("summary")?.focus({ preventScroll: true });
    }
    action();
  }
  return <details className="absolute right-1.5 top-0" ref={menu} onToggle={e => setOpen(e.currentTarget.open)}
    onKeyDown={e => {
      if (e.key === "Escape" && open) {
        e.stopPropagation();
        e.currentTarget.open = false;
        e.currentTarget.querySelector("summary")?.focus();
      }
    }}>
    <summary className="calendar-action" aria-label="Действия с событием" title="Действия с событием">
      <svg aria-hidden="true" width="21" height="21" viewBox="0 0 24 24" fill="currentColor">
        <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="1.7" fill="none"/>
        <circle cx="7" cy="12" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="17" cy="12" r="1.4"/>
      </svg>
    </summary>
    <div className="absolute right-1 z-10 grid rounded-2xl border border-[var(--line)] bg-[var(--paper)] p-1 text-sm shadow-lg">
      <button type="button" disabled={busy} onClick={() => choose(edit)} aria-label="Изменить событие" className="min-h-11 rounded-xl px-5 text-left hover:bg-[var(--ivory)]">Изменить</button>
      <button type="button" disabled={busy} onClick={() => choose(remove)} aria-label="Удалить событие" className="min-h-11 rounded-xl px-5 text-left text-[var(--color-error)] hover:bg-[var(--ivory)]">Удалить</button>
    </div>
  </details>;
}

const focusDate = (value?: string | null) => {
  if (!value) return null;
  const dateOnly = /^(\d{4}-\d{2}-\d{2})(?:T|$)/u.exec(value)?.[1];
  const parsed = dateOnly ? new Date(`${dateOnly}T00:00:00`) : new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed : null;
};
const monthTitle = new Intl.DateTimeFormat("ru-RU", { month: "long", year: "numeric" });
const weekdayNames = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];

export default function CalendarView({ accountKey,hasCouple, focusEventId, focusEventDate, onFocused, openCreateEvent = false, onCreateEventHandled }: { accountKey:string;hasCouple: boolean; focusEventId?: string | null; focusEventDate?: string | null; onFocused?: () => void; openCreateEvent?: boolean; onCreateEventHandled?: () => void }) {
  const fetch=useOfflineFetch();
  const [savedReminder, setSavedReminder] = useState(false);
  const [choosingPeriod, setChoosingPeriod] = useState(false);
  const [month, setMonth] = useState(() => {
    const focus = focusDate(focusEventDate);
    if (focus) return new Date(focus.getFullYear(), focus.getMonth(), 1);
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });
  const [selectedDay, setSelectedDay] = useState(() => {
    const focus = focusDate(focusEventDate);
    return focus ? dateKey(focus) : dateKey(new Date());
  });
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingOccurrenceStart, setEditingOccurrenceStart] = useState<string | null>(null);
  const [editScope, setEditScope] = useState<"one" | "series" | "future">("series");
  const [pendingDelete, setPendingDelete] = useState<{ id: string; occurrenceStart: string; occurrenceDate: string; recurring: boolean; title: string } | null>(null);
  const [message, setMessage] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [eventDate, setEventDate] = useState(dateKey(new Date()));
  const [eventTime, setEventTime] = useState("18:00");
  const [endDateOverride, setEventEndDate] = useState<string | null>(null);
  const eventEndDate = endDateOverride ?? eventDate;
  const [eventEndTime, setEventEndTime] = useState("");
  const [customReminder, setCustomReminder] = useState(120);
  const [category, setCategory] = useState("date");
  const [scope, setScope] = useState<"personal" | "couple">(hasCouple ? "couple" : "personal");
  const [visibility, setVisibility] = useState<"private" | "partner">("private");
  const [allDay, setAllDay] = useState(false);
  const [location, setLocation] = useState("");
  const [url, setUrl] = useState("");
  const [frequency, setFrequency] = useState("none");
  const [interval, setInterval] = useState(1);
  const [until, setUntil] = useState("");
  const [reminder, setReminder] = useState(1440);
  const [timeZone, setTimeZone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
  const [nowTimestamp,setNowTimestamp] = useState(() => Date.now());
  useEffect(() => {
    function rememberDay() {
      const url = new URL(window.location.href);
      if (url.searchParams.get("tab") !== "calendar" || url.searchParams.has("reminder")) return;
      url.searchParams.delete("createEvent");
      if (!focusEventId) {
        url.searchParams.delete("event");
        url.searchParams.delete("instance");
        url.searchParams.set("eventDate", selectedDay);
      }
      history.replaceState(history.state, "", url);
    }
    window.addEventListener("two:before-update", rememberDay);
    return () => window.removeEventListener("two:before-update", rememberDay);
  }, [selectedDay, focusEventId]);

  // A push target may resolve after the first calendar render, outside its range.
  useEffect(() => {
    const date = focusDate(focusEventDate);
    if (!date) return;
    const frame = requestAnimationFrame(() => {
      setMonth(old => old.getFullYear() === date.getFullYear() && old.getMonth() === date.getMonth()
        ? old : new Date(date.getFullYear(), date.getMonth(), 1));
      setSelectedDay(dateKey(date));
    });
    return () => cancelAnimationFrame(frame);
  }, [focusEventDate]);

  const latestLoad=useRef(0);
  const load = useCallback(async () => {
    const revision=++latestLoad.current;
    setLoading(true);
    setMessage("");
    const from = new Date(month.getFullYear(), month.getMonth() - 1, 1);
    const to = new Date(month.getFullYear(), month.getMonth() + 7, 1);
    try {
      const response = await fetch(`/api/calendar/events?from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}`, { cache: "no-store" });
      const result = await response.json();
      if (revision!==latestLoad.current) return;
      if (!response.ok) throw new Error(result.error || "Не удалось загрузить календарь.");
      setEvents(expandCalendarEvents(result.events as CalendarEvent[], from, to));
      setNowTimestamp(Date.now());
    } catch (error) {
      if (revision===latestLoad.current) setMessage(error instanceof Error ? error.message : "Не удалось загрузить календарь.");
    } finally { if(revision===latestLoad.current) setLoading(false); }
  }, [month, fetch]);

  // The effect starts an async refresh; state changes occur after the fetch resolves.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    const refreshVisibleCalendar = () => {
      if (document.visibilityState === "visible") void load();
    };
    const timer = window.setInterval(refreshVisibleCalendar, 60000);
    window.addEventListener("focus", refreshVisibleCalendar);
    document.addEventListener("visibilitychange",refreshVisibleCalendar);
    window.addEventListener(CALENDAR_DATA_UPDATED_EVENT, refreshVisibleCalendar);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refreshVisibleCalendar);
      document.removeEventListener("visibilitychange",refreshVisibleCalendar);
      window.removeEventListener(CALENDAR_DATA_UPDATED_EVENT, refreshVisibleCalendar);
    };
  }, [load]);

  useEffect(() => {
    if (!focusEventId || !events.length) return;
    const original = new URLSearchParams(window.location.search).get("instance");
    const target = events.find((event) => event.id === focusEventId && event.occurrenceStart === focusEventDate &&
      (!original || original===(event.seriesOccurrenceStart??event.occurrenceStart)))
      ?? events.find((event) => event.id === focusEventId && (!focusEventDate ||
        !focusEventDate.includes("T") || event.recurrence.frequency === "none"));
    if (!target) return;
    const targetDay = eventDateKey(target, target.occurrenceStart);
    const [targetYear, targetMonth] = targetDay.split("-").map(Number);
    const frame = window.requestAnimationFrame(() => {
      if (month.getFullYear() !== targetYear || month.getMonth() !== targetMonth - 1) setMonth(new Date(targetYear, targetMonth - 1, 1));
      if (selectedDay !== targetDay) setSelectedDay(targetDay);
      else {
        document.getElementById("calendar-instance-"+target.occurrenceId)?.scrollIntoView({block:"center"});
        onFocused?.();
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [events, focusEventId, focusEventDate, month, onFocused, selectedDay]);

  const gridDays = useMemo(() => {
    return getCalendarGridDays(month);
  }, [month]);

  const byDay = useMemo(() => {
    const grouped = new Map<string, CalendarEvent[]>();
    for (const event of events) {
      const range = getCalendarEventDayRange(event);
      if (!range) continue;
      const { startDate: startKey, endDate: endKey } = range;
      const cursor = new Date(`${startKey}T00:00:00`);
      const last = new Date(`${endKey}T00:00:00`);
      for (let days = 0; cursor <= last && days < 366; days += 1) {
        const key = dateKey(cursor);
        grouped.set(key, [...(grouped.get(key) ?? []), event]);
        cursor.setDate(cursor.getDate() + 1);
      }
    }
    return grouped;
  }, [events]);

  const selectedEvents = byDay.get(selectedDay) ?? [];
  const selectedInfo = russianCalendarDay(selectedDay);
  const upcoming = events.filter((event) => event.allDay
    ? event.occurrenceStart.slice(0,10)>=dateKey(new Date(nowTimestamp))
    : new Date(event.occurrenceStart).getTime() >= nowTimestamp).slice(0, 5);

  function moveMonth(step: number) {
    const next = shiftCalendarMonth(month, step, selectedDay);
    if (!next) return;
    setMonth(next.month);
    setSelectedDay(next.selectedDay);
  }

  function changeMonth(monthIndex: number) {
    const next = selectCalendarMonth(month, monthIndex, selectedDay);
    if (!next) return;
    setMonth(next.month);
    setSelectedDay(next.selectedDay);
  }

  function changeYear(year: number) {
    const next = selectCalendarYear(month, year, selectedDay);
    if (!next) return;
    setMonth(next.month);
    setSelectedDay(next.selectedDay);
  }

  function selectDay(day: Date) {
    setSelectedDay(dateKey(day));
    if (day.getFullYear() !== month.getFullYear() || day.getMonth() !== month.getMonth()) {
      setMonth(new Date(day.getFullYear(), day.getMonth(), 1));
    }
  }

  function goToday() {
    const today = new Date();
    setMonth(new Date(today.getFullYear(), today.getMonth(), 1));
    setSelectedDay(dateKey(today));
  }

  async function createEvent(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    try {
      const startIso = allDay ? `${eventDate}T00:00:00.000Z` : zonedLocalDateTimeToIso(eventDate, eventTime, timeZone);
      const endIso = allDay
        ? `${eventEndDate || eventDate}T23:59:59.999Z`
        : eventEndDate ? zonedLocalDateTimeToIso(eventEndDate, eventEndTime || eventTime, timeZone) : null;
      const startsAt = startIso ? new Date(startIso) : null;
      const endsAt = endIso ? new Date(endIso) : null;
      if (!startsAt || !Number.isFinite(startsAt.getTime()) || (eventEndDate && !endsAt) || (endsAt && (!Number.isFinite(endsAt.getTime()) || endsAt < startsAt))) {
        throw new Error("Проверьте дату, время, часовой пояс и порядок начала и окончания события.");
      }
      const response = await fetch("/api/calendar/events", {
        method: editingId ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: editingId || undefined, title, description, category, startsAt: startsAt.toISOString(), endsAt: endsAt?.toISOString() ?? null, allDay, timeZone,
          scope, visibility, location: location || null, url: url || null,
          recurrence: { frequency, interval, until: until || null },
          reminders: [reminder === -1 ? customReminder : reminder],
          editScope,
          splitAt: editingOccurrenceStart,
          splitDate: editScope === "future" && editingOccurrenceStart
            ? getCalendarFieldsAtInstant(editingOccurrenceStart, timeZone)?.date ?? null
            : null,
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Не удалось сохранить событие.");
      setShowForm(false);
      setSavedReminder(true);
      resetForm();
      onCreateEventHandled?.();
      await load();
      setSelectedDay(eventDate);
      setMessage("Событие сохранено.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Не удалось сохранить событие.");
    } finally { setBusy(false); }
  }

  const resetForm = useCallback(() => {
    setEditingId(null); setEditingOccurrenceStart(null); setEditScope("series"); setTitle(""); setDescription(""); setEventEndDate(null); setEventEndTime(""); setLocation(""); setUrl(""); setFrequency("none"); setInterval(1); setUntil(""); setReminder(1440); setCustomReminder(120); setVisibility("private"); setAllDay(false); setCategory("date"); setScope(hasCouple ? "couple" : "personal"); setEventTime("18:00"); setTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
  }, [hasCouple]);

  function editEvent(event: CalendarEvent) {
    setEditingId(event.id);
    setEditingOccurrenceStart(event.seriesOccurrenceStart ?? event.occurrenceStart);
    setEditScope(event.hasOccurrenceOverride ? "one" : "series");
    setTitle(event.title); setDescription(event.description); setCategory(event.category);
    const eventTimeZone = event.timeZone || "UTC";
    const startFields = getCalendarFieldsAtInstant(event.startsAt, eventTimeZone);
    const endFields = event.endsAt ? getCalendarFieldsAtInstant(event.endsAt, eventTimeZone) : null;
    setEventDate(event.allDay ? event.startsAt.slice(0, 10) : startFields?.date ?? dateKey(new Date(event.startsAt)));
    setEventTime(startFields?.time ?? "18:00");
    setEventEndDate(event.endsAt ? (event.allDay ? event.endsAt.slice(0, 10) : endFields?.date ?? dateKey(new Date(event.endsAt))) : "");
    setEventEndTime(event.endsAt ? endFields?.time ?? "" : "");
    setAllDay(event.allDay); setScope(event.scope); setVisibility(event.visibility);
    setLocation(event.location || ""); setUrl(event.url || "");
    setTimeZone(eventTimeZone);
    setFrequency(event.recurrence.frequency); setInterval(event.recurrence.interval || 1); setUntil(event.recurrence.until || "");
    setReminder(event.reminders[0] ?? 1440); setCustomReminder(event.reminders[0] ?? 120); setShowForm(true);
  }

  async function removeEvent(id: string, scope: "one" | "future" | "series", occurrenceStart?: string, occurrenceDate?: string) {
    setBusy(true);
    try {
      const params = new URLSearchParams({ id });
      params.set("scope", scope);
      if (occurrenceStart) params.set("occurrenceStart", occurrenceStart);
      if (occurrenceDate) params.set("occurrenceDate", occurrenceDate);
      const response = await fetch(`/api/calendar/events?${params.toString()}`, { method: "DELETE" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Не удалось удалить событие.");
      await load();
    } catch (error) { setMessage(error instanceof Error ? error.message : "Не удалось удалить событие."); }
    finally { setBusy(false); }
  }

  function askDelete(event: CalendarEvent) {
    const seriesOccurrenceStart = event.seriesOccurrenceStart ?? event.occurrenceStart;
    setPendingDelete({ id: event.id, occurrenceStart: seriesOccurrenceStart, occurrenceDate: eventDateKey(event, seriesOccurrenceStart), recurring: event.recurrence.frequency !== "none", title: event.title });
  }

  async function confirmDeleteEvent(scope: "one" | "future" | "series") {
    if (!pendingDelete) return;
    const request = pendingDelete;
    setPendingDelete(null);
    await removeEvent(request.id, scope, scope !== "series" && request.recurring ? request.occurrenceStart : undefined, scope === "future" && request.recurring ? request.occurrenceDate : undefined);
  }

  return <section className="calendar-workspace mt-8 grid min-w-0 grid-cols-1 gap-6">
    <div className="rounded-[1.75rem] border border-[var(--line)] bg-[var(--paper)] p-4 shadow-sm sm:p-6">
      <div className="flex items-center justify-between gap-2">
        <button type="button" aria-label="Предыдущий месяц" disabled={month.getFullYear() === CALENDAR_MIN_YEAR && month.getMonth() === 0} onClick={() => moveMonth(-1)} className="grid size-11 shrink-0 place-items-center rounded-full border border-[var(--line)] text-xl disabled:cursor-not-allowed disabled:opacity-40">‹</button>
        <div className="min-w-0 text-center"><p className="text-[10px] font-semibold tracking-[0.22em] text-[var(--gold)]">ВАШИ ДАТЫ</p><h2 className="font-serif text-lg sm:text-2xl">
          <button type="button" className="min-h-11 first-letter:uppercase" aria-expanded={choosingPeriod}
            aria-controls="calendar-period" onClick={() => setChoosingPeriod(value => !value)}>
            {monthTitle.format(month).replace(/\s*г\.$/u, "")} <span aria-hidden="true">{choosingPeriod ? "⌃" : "⌄"}</span>
          </button>
        </h2></div>
        <button type="button" aria-label="Следующий месяц" disabled={month.getFullYear() === CALENDAR_MAX_YEAR && month.getMonth() === 11} onClick={() => moveMonth(1)} className="grid size-11 shrink-0 place-items-center rounded-full border border-[var(--line)] text-xl disabled:cursor-not-allowed disabled:opacity-40">›</button>
      </div>
      <div id="calendar-period" hidden={!choosingPeriod} className={`calendar-period-selectors relative z-10 mt-3 flex-wrap items-center justify-center gap-2 ${choosingPeriod ? "flex" : "hidden"}`}>
        <label className="relative z-10">
          <span className="sr-only">Месяц</span>
          <select id="calendar-month" aria-label="Месяц" value={month.getMonth()} onChange={(event) => changeMonth(Number(event.target.value))} className="calendar-period-select min-w-32 appearance-none rounded-lg border border-[var(--line)] bg-[var(--paper)] py-2 pl-3 pr-8 text-sm">
            {Array.from({ length: 12 }, (_, index) => <option key={index} value={index}>{new Intl.DateTimeFormat("ru-RU", { month: "long" }).format(new Date(2026, index, 1))}</option>)}
          </select>
          <svg aria-hidden="true" viewBox="0 0 16 16" className="pointer-events-none absolute right-2 top-1/2 z-10 size-3 -translate-y-1/2 text-[var(--muted)]" fill="none"><path d="m3 6 5 5 5-5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </label>
        <label className="relative z-10">
          <span className="sr-only">Год</span>
          <select id="calendar-year" aria-label="Год" value={month.getFullYear()} onChange={(event) => changeYear(Number(event.target.value))} className="calendar-period-select w-28 appearance-none rounded-lg border border-[var(--line)] bg-[var(--paper)] py-2 pl-3 pr-8 text-center text-sm">
            {Array.from({ length: CALENDAR_MAX_YEAR - CALENDAR_MIN_YEAR + 1 }, (_, index) => CALENDAR_MIN_YEAR + index).map((year) => <option key={year} value={year}>{year}</option>)}
          </select>
          <svg aria-hidden="true" viewBox="0 0 16 16" className="pointer-events-none absolute right-2 top-1/2 z-10 size-3 -translate-y-1/2 text-[var(--muted)]" fill="none"><path d="m3 6 5 5 5-5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </label>
      </div>
      <div className="mt-4 flex justify-center"><button type="button" onClick={goToday} className="rounded-full px-4 py-2 text-sm text-[var(--forest)] hover:bg-[var(--ivory)]">Сегодня</button></div>
      <div className="mt-4 grid grid-cols-7 border-b border-[var(--line)] pb-2 text-center text-xs text-[var(--muted)]">{weekdayNames.map((day) => <span key={day}>{day}</span>)}</div>
      <div className="grid grid-cols-7 gap-y-1 pt-2">
        {gridDays.map((day) => {
          const key = dateKey(day); const dayEvents = byDay.get(key) ?? [];
          const today = key === dateKey(new Date()); const selected = key === selectedDay;
          const outOfRange = day.getFullYear() < CALENDAR_MIN_YEAR || day.getFullYear() > CALENDAR_MAX_YEAR;
          const info = russianCalendarDay(key);
          const rest = info && info.kind !== "working";
          const adjacent = day.getMonth() !== month.getMonth();
          return <button key={key} type="button" disabled={outOfRange} data-adjacent={adjacent || undefined} data-day-kind={info?.kind} title={info?.label}
            data-button-variant={selected ? "primary" : "secondary"} onClick={() => selectDay(day)}
            aria-label={`${day.toLocaleDateString("ru-RU")}, событий: ${dayEvents.length}${info ? ", "+info.label : ""}`}
            aria-pressed={selected} className={`flex min-h-12 flex-col items-center rounded-xl px-1 py-1 text-sm transition disabled:cursor-not-allowed disabled:opacity-40 sm:min-h-14 ${adjacent && !selected ? "bg-[var(--ivory)] text-[var(--muted)]" : "text-[var(--ink)]"} ${selected ? "bg-[var(--forest)] text-white" : today ? "border border-[var(--gold)]" : "hover:bg-[var(--ivory)]"}`}>
            <span className={rest && !selected ? "font-medium text-[var(--color-error)]" : undefined}>{day.getDate()}</span>
            {adjacent && day.getDate() === 1 && <span aria-hidden="true" className="text-[11px] leading-3">{day.toLocaleDateString("ru-RU", { month: "short" }).slice(0, 3)}.</span>}
            <span className="mt-1 flex min-h-1 gap-0.5">{dayEvents.slice(0, 3).map((item) => <i key={item.occurrenceId} className={`size-1 rounded-full ${selected ? "bg-white" : "bg-[var(--gold)]"}`} />)}</span>
            {info && <span aria-hidden="true" className={`mt-1 h-0.5 w-3 rounded-full border-t-2 ${info.kind==="transfer" ? "border-dashed" : ""} ${selected ? "border-white" : rest ? "border-[var(--color-error)]" : "border-[var(--forest)]"}`} />}
          </button>;
        })}
      </div>
      <button data-button-variant="primary" type="button" onClick={() => { resetForm(); setEventDate(selectedDay); setShowForm(true); }} className="mt-5 w-full rounded-xl bg-[var(--forest)] px-4 py-3.5 text-sm font-medium text-white hover:bg-[var(--forest-light)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--gold)]">Добавить событие</button>
      {message && <p role="status" className="mt-3 text-sm text-[var(--muted)]">{message}</p>}
      {savedReminder && <NotificationHint purpose="Чтобы получить напоминание о событии в выбранное время, разрешите уведомления." />}
      {loading && <p className="mt-3 text-center text-sm text-[var(--muted)]">Обновляем календарь…</p>}
    </div>

    <div className="calendar-selected-day rounded-[1.75rem] border border-[var(--line)] bg-[var(--paper)] p-5 sm:p-6">
      <p className="text-[10px] font-semibold tracking-[0.2em] text-[var(--gold)]">ВЫБРАННЫЙ ДЕНЬ</p>
      <h2 className="mt-2 font-serif text-2xl">{new Date(`${selectedDay}T00:00:00`).toLocaleDateString("ru-RU", { day: "numeric", month: "long", weekday: "long" })}</h2>
      {selectedInfo && <p role="status" data-day-kind={selectedInfo.kind}
        className={`mt-2 text-sm font-medium ${selectedInfo.kind==="working" ? "text-[var(--forest)]" : "text-[var(--color-error)]"}`}>
        {selectedInfo.label}
      </p>}
      <div className="mt-4 grid gap-3">{selectedEvents.map((event) => <article id={"calendar-instance-"+event.occurrenceId}
        key={event.occurrenceId} className="calendar-event-card relative rounded-2xl bg-[var(--ivory)] pb-1 pl-4 pr-1.5 pt-3">
        {event.canEdit && !event.tripId && <EventActions busy={busy} edit={() => editEvent(event)} remove={() => askDelete(event)}/>}
        <div className={event.canEdit && !event.tripId ? "pr-11" : "pr-2"}>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[var(--gold)]">{calendarCategoryLabel(event.category)}</span>
            <span className="rounded-full bg-[var(--paper)] px-2.5 py-0.5 text-xs font-medium text-[var(--forest)]">
              {event.scope === "couple" ? "Для двоих" : event.visibility === "partner" ? "Личное · видно партнёру" : "Только мне"}
            </span>
          </div>
          <h3 className="mt-1 font-serif text-xl font-medium leading-tight">{event.title}</h3>
        </div>
        <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-1">
          <p className="flex min-w-0 items-center gap-1.5 pr-2 text-sm font-medium tabular-nums">
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" className="shrink-0 text-[var(--muted)]">
              <circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>
            </svg>
            {eventTimeLabel(event)}
          </p>
          <div className="ml-auto flex items-center">
            {event.location && <a className="calendar-action" href={`https://maps.google.com/?q=${encodeURIComponent(event.location)}`}
              aria-label={"Открыть в Картах · " + event.location} title={event.location} target="_blank" rel="noopener noreferrer">
              <svg aria-hidden="true" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round">
                <path d="M2 5l7-3 6 3 7-3v17l-7 3-6-3-7 3ZM9 2v17M15 5v17"/>
              </svg>
            </a>}
            {!event.automatic&&event.visibility==="partner"&&<ShareButton compact id={event.id} type="event" anchor={event.recurrence.frequency==="none"?undefined:event.seriesOccurrenceStart??event.occurrenceStart}/>}
          </div>
        </div>
        {event.description && <p className="whitespace-pre-wrap pb-2 pr-2 text-sm text-[var(--muted)]">{event.description}</p>}
        {event.url && <a href={event.url} target="_blank" rel="noopener noreferrer" className="block break-all pb-2 text-sm text-[var(--forest)] underline">Открыть ссылку</a>}
        {event.tripId && <button type="button" onClick={() => window.dispatchEvent(new CustomEvent("two:navigate", { detail: { tab: "collection", tripId: event.tripId } }))} className="mt-3 min-h-11 text-sm text-[var(--forest)] underline">Открыть путешествие</button>}
        {event.linkedEntryId && <button type="button" onClick={() => window.dispatchEvent(new CustomEvent("two:navigate", { detail: { tab: "collection", entryId: event.linkedEntryId } }))} className="mt-3 text-sm text-[var(--forest)] underline">К записи: {event.linkedEntryTitle || "открыть коллекцию"}</button>}
        {event.linkedPhotoId && <button type="button" onClick={() => window.dispatchEvent(new CustomEvent("two:navigate", { detail: { tab: "memories", photoId: event.linkedPhotoId } }))} className="mt-3 block text-sm text-[var(--forest)] underline">Фото события · {event.linkedPhotoCount || 1}</button>}
        {event.automatic && event.category === "vehicle" && (
          <button type="button" className="mt-1 min-h-11 text-sm text-[var(--forest)] underline underline-offset-4"
            onClick={() => window.dispatchEvent(new CustomEvent("two:navigate", { detail: { tab: "collection", vehicleId: event.vehicleId } }))}>
            Открыть автомобиль
          </button>
        )}
        {event.canRemind && <PartnerReminderButton key={accountKey+event.occurrenceId+event.occurrenceStart}
          eventId={event.id} occurrenceId={event.seriesOccurrenceStart && event.seriesOccurrenceStart!==event.occurrenceStart
            ? event.seriesOccurrenceStart+"@"+event.occurrenceStart : event.occurrenceStart}/>}
      </article>)}{!selectedEvents.length && <p className="py-3 text-sm text-[var(--muted)]">На эту дату событий нет.</p>}</div>
    </div>

    <div className="rounded-[1.75rem] border border-[var(--line)] bg-[var(--paper)] p-5 sm:p-6"><p className="text-[10px] font-semibold tracking-[0.2em] text-[var(--gold)]">СКОРО</p><h2 className="mt-2 font-serif text-2xl">Ближайшие события</h2><ul className="mt-4 grid gap-3">{upcoming.map((event) => <li key={event.occurrenceId}><button type="button" onClick={() => { const [year, monthIndex, day] = eventDateKey(event, event.occurrenceStart).split("-").map(Number); selectDay(new Date(year, monthIndex - 1, day)); }} className="block w-full min-w-0 rounded-xl bg-[var(--ivory)] p-3 text-left"><span className="block min-w-0"><span className="block truncate text-sm font-medium">{event.title}</span><span className="text-xs text-[var(--muted)]">{new Date(event.occurrenceStart).toLocaleDateString("ru-RU", { day: "numeric", month: "long", timeZone: event.allDay ? "UTC" : event.timeZone || "UTC" })}</span></span></button></li>)}</ul>{!upcoming.length && <p className="mt-3 text-sm text-[var(--muted)]">Добавьте первую важную дату.</p>}</div>

    {(showForm || openCreateEvent) && <AppDialog title={editingId ? "Изменить событие" : "Новое событие"} description="Событие сохранится в вашем личном или общем календаре." onClose={() => { setShowForm(false); resetForm(); onCreateEventHandled?.(); }} closeDisabled={busy} stickyHeader showCloseButton closeButtonLabel="Закрыть окно события">
      <form onSubmit={createEvent} className="grid grid-cols-1 gap-3">
        <label className="grid gap-1 text-sm">Название<input required maxLength={180} value={title} onChange={(event) => setTitle(event.target.value)} className="rounded-xl border border-[var(--line)] bg-[var(--ivory)] px-3 py-3" /></label>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="grid min-w-0 gap-1 text-sm">Дата начала<span className="date-time-field rounded-xl border border-[var(--line)] bg-[var(--ivory)] px-3"><input type="date" required value={eventDate} onChange={(event) => setEventDate(event.target.value)} /></span></label>
          {!allDay && <label className="grid min-w-0 gap-1 text-sm">Время начала<span className="date-time-field rounded-xl border border-[var(--line)] bg-[var(--ivory)] px-3"><input type="time" value={eventTime} onChange={(event) => setEventTime(event.target.value)} /></span></label>}
          <label className="grid min-w-0 gap-1 text-sm">Дата окончания<span className="date-time-field rounded-xl border border-[var(--line)] bg-[var(--ivory)] px-3"><input type="date" min={eventDate} value={eventEndDate} onChange={(event) => setEventEndDate(event.target.value)} /></span></label>
          {!allDay && <label className="grid min-w-0 gap-1 text-sm">Время окончания<span className="date-time-field rounded-xl border border-[var(--line)] bg-[var(--ivory)] px-3"><input type="time" disabled={!eventEndDate} value={eventEndTime} onChange={(event) => setEventEndTime(event.target.value)} /></span></label>}
        </div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={allDay} onChange={(event) => setAllDay(event.target.checked)} />Весь день</label>
        <label className="grid gap-1 text-sm">Календарь<select value={scope} disabled={Boolean(editingId)} onChange={(event) => setScope(event.target.value as "personal" | "couple")} className="rounded-xl border border-[var(--line)] bg-[var(--ivory)] px-3 py-3 disabled:opacity-70"><option value="personal">Только для меня</option>{hasCouple && <option value="couple">Общее событие</option>}</select></label>
        {scope === "personal" && hasCouple && editScope !== "one" && <label className="grid gap-1 text-sm">Видимость личного события<select value={visibility} onChange={(event) => setVisibility(event.target.value as "private" | "partner")} className="rounded-xl border border-[var(--line)] bg-[var(--ivory)] px-3 py-3"><option value="private">Только для меня</option><option value="partner">Показать партнёру</option></select></label>}
        <label className="grid gap-1 text-sm">Напоминание<select value={reminder} onChange={(event) => setReminder(Number(event.target.value))} className="rounded-xl border border-[var(--line)] bg-[var(--ivory)] px-3 py-3"><option value={0}>В день события</option><option value={60}>За час</option><option value={1440}>За день</option><option value={4320}>За три дня</option><option value={10080}>За неделю</option><option value={43200}>За месяц</option><option value={-1}>Свой интервал</option></select></label>
        {reminder === -1 && <label className="grid gap-1 text-sm">За сколько минут<input type="number" min={5} max={525600} step={5} required value={customReminder} onChange={(event) => setCustomReminder(Number(event.target.value))} className="rounded-xl border border-[var(--line)] bg-[var(--ivory)] px-3 py-3" /><span className="text-xs text-[var(--muted)]">От 5 минут до года до события.</span></label>}
        <label className="grid gap-1 text-sm">Категория<select value={category} onChange={(event) => setCategory(event.target.value)} className="rounded-xl border border-[var(--line)] bg-[var(--ivory)] px-3 py-3">{[["relationship", "Отношения"], ["date", "Свидание"], ["birthday", "День рождения"], ["holiday", "Праздник"], ["trip", "Путешествие"], ["family", "Семья"], ["task", "Дела"], ["shopping", "Покупки"], ["other", "Другое"]].map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
        {editScope !== "one" && <><div className="grid grid-cols-2 gap-3"><label className="grid gap-1 text-sm">Повторение<select value={frequency} onChange={(event) => setFrequency(event.target.value)} className="min-w-0 rounded-xl border border-[var(--line)] bg-[var(--ivory)] px-2 py-3">{[["none", "Нет"], ["daily", "Ежедневно"], ["weekly", "Еженедельно"], ["monthly", "Ежемесячно"], ["yearly", "Ежегодно"], ["custom", "Интервал"]].map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>{frequency !== "none" && <label className="grid gap-1 text-sm">Интервал<input type="number" min={1} max={365} value={interval} onChange={(event) => setInterval(Number(event.target.value))} className="min-w-0 rounded-xl border border-[var(--line)] bg-[var(--ivory)] px-2 py-3" /></label>}</div>
        {frequency !== "none" && <label className="grid gap-1 text-sm">Повторять до (необязательно)<input type="date" value={until} onChange={(event) => setUntil(event.target.value)} className="rounded-xl border border-[var(--line)] bg-[var(--ivory)] px-3 py-3" /></label>}</>}
        <details key={editingId ?? "new"} open={Boolean(editingId && (description || location || url))} className="rounded-xl border border-[var(--line)] px-3">
          <summary className="cursor-pointer py-3 text-sm font-medium">Описание, место и ссылка</summary>
          <div className="grid gap-3 pb-3">
        <label className="grid gap-1 text-sm">Описание<textarea maxLength={5000} rows={3} value={description} onChange={(event) => setDescription(event.target.value)} className="rounded-xl border border-[var(--line)] bg-[var(--ivory)] px-3 py-3" /></label>
        <label className="grid gap-1 text-sm">Место<input maxLength={240} value={location} onChange={(event) => setLocation(event.target.value)} className="rounded-xl border border-[var(--line)] bg-[var(--ivory)] px-3 py-3" /></label>
        <label className="grid gap-1 text-sm">Внешняя ссылка<input type="url" maxLength={2048} value={url} onChange={(event) => setUrl(event.target.value)} className="rounded-xl border border-[var(--line)] bg-[var(--ivory)] px-3 py-3" /></label>
          </div>
        </details>
        {editingId && events.find((item) => item.id === editingId)?.recurrence.frequency !== "none" && <label className="grid gap-1 text-sm">Изменить<select value={editScope} onChange={(event) => {
          const value = event.target.value as "one" | "series" | "future";
          setEditScope(value);
          const original = events.find((item) => item.id === editingId);
          const selectedEvent = events.find((item) => item.id === editingId && (item.seriesOccurrenceStart ?? item.occurrenceStart) === editingOccurrenceStart);
          const selected = editingOccurrenceStart ? new Date(editingOccurrenceStart) : null;
          const base = original ? new Date(original.startsAt) : null;
          const chosen = value === "future" ? selected : value === "one" ? selectedEvent ? new Date(selectedEvent.occurrenceStart) : selected : base;
          const chosenEvent = value === "series" ? original : selectedEvent;
          const chosenEnd = value === "series" ? original?.endsAt : selectedEvent?.occurrenceEnd;
          if (chosen && Number.isFinite(chosen.getTime())) {
            if (chosenEvent?.allDay) {
              setEventDate(chosen.toISOString().slice(0, 10));
              setEventTime("18:00");
            } else {
              const fields = getCalendarFieldsAtInstant(chosen.toISOString(), original?.timeZone || "UTC");
              if (fields) { setEventDate(fields.date); setEventTime(fields.time); }
            }
            if (chosenEnd) {
              if (chosenEvent?.allDay) {
                setEventEndDate(chosenEnd.slice(0, 10));
                setEventEndTime("");
              } else {
                const endFields = getCalendarFieldsAtInstant(chosenEnd, original?.timeZone || "UTC");
                setEventEndDate(endFields?.date ?? "");
                setEventEndTime(endFields?.time ?? "");
              }
            } else {
              setEventEndDate("");
              setEventEndTime("");
            }
          }
        }} className="rounded-xl border border-[var(--line)] bg-[var(--ivory)] px-3 py-3"><option value="one">Только выбранное повторение</option><option value="future">Выбранное и последующие</option><option value="series">Всю серию</option></select></label>}
        <button data-button-variant="primary" type="submit" disabled={busy} className="mt-2 rounded-xl bg-[var(--forest)] px-4 py-3.5 text-sm font-medium text-white hover:bg-[var(--forest-light)] disabled:opacity-60">{busy ? "Сохраняем…" : editingId ? "Сохранить изменения" : "Сохранить событие"}</button>
      </form>
    </AppDialog>}
    {pendingDelete && <AppDialog title="Удалить событие?" description={`«${pendingDelete.title}» будет удалено. Выберите, какую часть повторения удалить.`} onClose={() => setPendingDelete(null)} closeDisabled={busy}>
      <div className="grid gap-2">
        {pendingDelete.recurring && <>
          <button data-button-variant="primary" type="button" disabled={busy} onClick={() => void confirmDeleteEvent("one")} className="rounded-xl bg-[var(--forest)] px-4 py-3 text-sm font-medium text-white">Только выбранное повторение</button>
          <button type="button" disabled={busy} onClick={() => void confirmDeleteEvent("future")} className="rounded-xl border border-[var(--line)] px-4 py-3 text-sm">Выбранное и последующие</button>
          <button type="button" disabled={busy} onClick={() => void confirmDeleteEvent("series")} className="rounded-xl border border-[var(--color-error)] px-4 py-3 text-sm text-[var(--color-error)]">Вся серия</button>
        </>}
        {!pendingDelete.recurring && <button type="button" disabled={busy} onClick={() => void confirmDeleteEvent("series")} className="rounded-xl bg-[var(--color-error)] px-4 py-3 text-sm font-medium text-white">Удалить событие</button>}
        <button type="button" disabled={busy} onClick={() => setPendingDelete(null)} className="rounded-xl border border-[var(--line)] px-4 py-3 text-sm">Отмена</button>
      </div>
    </AppDialog>}
  </section>;
}
