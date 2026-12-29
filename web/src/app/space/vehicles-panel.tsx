"use client";
import {useOfflineState} from "./offline-provider";
import { NotificationHint } from "./notification-device";

import { useEffect, useRef, useState } from "react";
import VehicleWizard from "./vehicle-wizard";
import ReminderDays from "./reminder-days";
import { CarFields, CarImage, Documents, fileChanges } from "./vehicle-media";
import AppDialog from "@/components/app-dialog";
import { dayDistance, normalizeDateOnlyValue } from "@/lib/calendar-core.mjs";
import { notifyCalendarDataUpdated } from "@/lib/calendar-refresh.mjs";
import { formatCurrencyAmount } from "@/lib/finance-core.mjs";
import type { Vehicle, VehicleDraft } from "@/lib/vehicle-core.mjs";
import { useUpdateBlocker } from "../pwa-activity";
import styles from "./vehicles.module.css";

const endpoint = "/api/vehicles";
const labels = { osago: "ОСАГО", kasko: "КАСКО", service: "ТО" };
const kinds = ["osago", "kasko", "service"] as const;
const rubles = (value: number) => formatCurrencyAmount(value, "RUB");
const dates = new Intl.DateTimeFormat("ru-RU", { timeZone: "UTC" });
const relative = new Intl.RelativeTimeFormat("ru-RU", { numeric: "auto" });
const plurals = new Intl.PluralRules("ru-RU");
function vehicleCountLabel(count: number) {
  const form = plurals.select(count);
  return `${count} ${form === "one" ? "машина" : form === "few" ? "машины" : "машин"}`;
}
type Kind = typeof kinds[number];
type Action = { mode: "add" } | { mode: "edit" | "delete"; vehicle: Vehicle };
type Props = { hasCouple: boolean; initialOpen?: boolean; focusId?: string | null };

function VehicleCard({ vehicle, today, onAction }: {
  vehicle: Vehicle; today: string; onAction: (action: Action) => void;
}) {
  const rows = kinds.flatMap(kind => {
    const plan = vehicle[kind];
    if (!plan) return [];
    const date = "date" in plan ? plan.date : plan.endDate;
    const start = "startDate" in plan ? dates.format(new Date(plan.startDate)) + " – " : "";
    const days = dayDistance(date, today);
    const status = days < 0 ? (kind === "service" ? "Срок прошёл" : "Полис истёк")
      : (kind === "service" ? "ТО " : "Истекает ") + relative.format(days, "day");
    return [{ kind, lead:vehicle[`${kind}Days`], date, days, status, period: start + dates.format(new Date(date)), cost: plan.cost }];
  }).sort((a, b) => a.date.localeCompare(b.date));
  const costs = rows.flatMap(row => row.cost === null ? [] : [Math.round(row.cost * 100)]);
  const sharedLead = rows.length > 1 && rows[0].lead != null && rows.every(row => row.lead === rows[0].lead);
  const reminder = (days:number) => days === 0 ? "Напоминание в день события" : "Напоминание за " + days + " дн.";
  const nearest = rows.find(row => row.days >= 0);

  return <article className={styles.card}>
    <p className={styles.scope}>{vehicle.scope === "personal" ? "Только мне" : "Для двоих"}</p>
    <h4>{vehicle.nickname || vehicle.make + " " + vehicle.model}</h4>
    {vehicle.nickname && <p className={styles.note}>{vehicle.make} {vehicle.model}</p>}
    <CarImage make={vehicle.make} model={vehicle.model} photo={vehicle.files?.find(f=>f.kind==="photo")}/>

    {rows.length === 0 && <p className={styles.note}>Добавьте сроки страховки и ТО, чтобы увидеть их в календаре.</p>}
    {rows.filter(row => row.days <= 7 || row === nearest).map(row =>
      <div className={styles.plan} key={row.kind}>
        <div className={styles.line}><strong>{labels[row.kind]}</strong><span>{dates.format(new Date(row.date))}</span></div>
        <p className={row.days < 0 ? styles.error : row.days <= 7 ? styles.soon : styles.note}>{row.status}</p>
      </div>)}
    <details>
      <summary className="cursor-pointer py-3 text-sm">Сроки, расходы и документы</summary>
      {sharedLead && <p className={styles.note}>{reminder(rows[0].lead!)}</p>}
      {rows.map(row => <div className={styles.plan} key={row.kind}>
      <div className={styles.line}>
        <strong>{row.kind === "service" ? "Техобслуживание" : labels[row.kind]}</strong>
        {row.cost !== null && <span>{rubles(row.cost)}</span>}
      </div>
      <p>{row.period}</p>
        {!sharedLead && row.lead != null && <p>{reminder(row.lead)}</p>}
      </div>)}
    {costs.length > 0 && <div className={styles.total}>
      <span>План расходов</span><strong>{rubles(costs.reduce((sum, n) => sum + n, 0) / 100)}</strong>
    </div>}
      <Documents files={vehicle.files}/>
      <button type="button" className={styles.error + " min-h-11"} onClick={() => onAction({ mode: "delete", vehicle })}>Удалить</button>
    </details>
    <div className={styles.actions}>
      <button type="button" onClick={() => onAction({ mode: "edit", vehicle })}>Изменить</button>
    </div>
  </article>;
}

function PlanFields({ kind, plan, days }: { kind: Kind; plan: Vehicle[Kind]; days?:number|null }) {
  const [enabled, setEnabled] = useState(Boolean(plan));
  const [start, setStart] = useState(plan && "startDate" in plan ? plan.startDate : "");
  const label = labels[kind];
  return <div className={styles.option}>
    <label className={styles.toggle}>
      <input type="checkbox" name={kind} checked={enabled} onChange={event => setEnabled(event.target.checked)} />
      {kind === "service" ? "Техобслуживание" : label}
    </label>
    <fieldset hidden={!enabled} disabled={!enabled} aria-label={label}>
      {kind === "service"
        ? <label>Дата ТО<input type="date" name="serviceDate" min="1900-01-01" max="2100-12-31" required
            defaultValue={plan && "date" in plan ? plan.date : ""} /></label>
        : <div className={styles.pair}>
            <label>Начало {label}<input type="date" name={kind + "Start"} min="1900-01-01" max="2100-12-31" required
              value={start} onChange={event => setStart(event.target.value)} /></label>
            <label>Окончание {label}<input type="date" name={kind + "End"} min={start || "1900-01-01"} max="2100-12-31" required
              defaultValue={plan && "endDate" in plan ? plan.endDate : ""} /></label>
          </div>}
      <label>Стоимость {label}, ₽
        <input name={kind + "Cost"} inputMode="decimal" maxLength={16} placeholder="Необязательно"
          defaultValue={plan?.cost?.toString().replace(".", ",") ?? ""} />
      </label>
      <ReminderDays name={kind+"Days"} label={label} days={days} legacy={!!plan && days==null}/>
      {kind!=="service" && <label className={styles.pick}>Документы {label}<input type="file" multiple name={kind+"Files"}/></label>}
    </fieldset>
  </div>;
}

function readDraft(form: FormData, original?: Vehicle): VehicleDraft {
  const text = (name: string) => String(form.get(name) ?? "").trim();
  function cost(kind: Kind) {
    const value = text(kind + "Cost").replace(/\s/gu, "").replace(",", ".");
    if (!value) return null;
    if (!/^\d{1,9}(?:\.\d{1,2})?$/u.test(value)) {
      throw new RangeError("Стоимость " + labels[kind] + " должна быть от 0 до 999 999 999,99 ₽.");
    }
    return Number(value);
  }
  const days = (kind:Kind) => text(kind+"Days") ? Number(text(kind+"Days")) : null;
  const policy = (kind: "osago" | "kasko") => form.has(kind)
    ? { startDate: text(kind + "Start"), endDate: text(kind + "End"), cost: cost(kind) } : null;
  if (!text("make") || !text("model")) throw new RangeError("Заполните марку и модель.");
  return {
    make: text("catalogMake") || text("make"), model: text("catalogModel") || text("model"), nickname: text("nickname") || null,
    osagoDays:days("osago"), kaskoDays:days("kasko"), serviceDays:days("service"),
    scope: original && !original.isOwner ? original.scope : form.has("shared") ? "couple" : "personal",
    osago: policy("osago"), kasko: policy("kasko"),
    service: form.has("service") ? { date: text("serviceDate"), cost: cost("service") } : null,
  };
}

function VehicleDialog({ action, hasCouple, onClose, onSaved }: {
  action: Action; hasCouple: boolean; onClose: () => void; onSaved: (item: Vehicle | null) => void;
}) {
  const vehicle = action.mode === "add" ? undefined : action.vehicle;
  const deleting = action.mode === "delete";
  const title = deleting ? "Удалить автомобиль?" : vehicle ? "Изменить автомобиль" : "Добавить автомобиль";
  const requestId = useRef<string | null>(null);
  const [removed,setRemoved] = useState<string[]>([]);
  const pending = useRef<{car:Vehicle;actions:ReturnType<typeof fileChanges>}|null>(null);
  const [retryFiles,setRetryFiles] = useState(false);
  const sending = useRef(false);
  const [sharing, setSharing] = useState(vehicle?.scope === "couple");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  useUpdateBlocker(true);

  async function submit(form: FormData) {
    if (sending.current || conflict) return;
    sending.current = true;
    setError("");
    try {
      if (pending.current) {
        setBusy(true);
        await finishFiles();
        return;
      }
      const fields = deleting ? {} : readDraft(form, vehicle);
      const actions = deleting ? [] : fileChanges(form, vehicle?.files, removed);
      const identity = vehicle ? { id: vehicle.id, revision: vehicle.revision }
        : { requestId: requestId.current ??= crypto.randomUUID() };
      setBusy(true);
      const response = await fetch(endpoint, {
        method: deleting ? "DELETE" : vehicle ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...identity, ...fields, removeFiles: removed }),
      });
      const result = await response.json();
      if (!response.ok) {
        setConflict(response.status === 409 || response.status === 404);
        setError(result.error || "Не удалось сохранить изменения.");
        return;
      }
      notifyCalendarDataUpdated();
      if (deleting) onSaved(null);
      else {
        pending.current = {car:{...result.vehicle,files:vehicle?.files?.filter(f=>!removed.includes(f.id))},actions};
        await finishFiles();
      }
    } catch (reason) {
      if (pending.current) {
        setRetryFiles(true);
        setError("Автомобиль сохранён. Не все файлы обновлены. " + (reason instanceof Error && reason.message && !(reason instanceof TypeError) ? reason.message : "Проверьте соединение."));
        return;
      }
      setError(reason instanceof RangeError ? reason.message : "Проверьте соединение и повторите попытку.");
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  async function finishFiles() {
    const work = pending.current!;
    while (work.actions.length) {
      await work.actions[0](work.car);
      work.actions.shift();
    }
    pending.current = null;
    onSaved(work.car);
  }

  if (action.mode === "add") return <AppDialog title="Новый автомобиль" onClose={onClose} closeDisabled={busy}>
    <VehicleWizard hasCouple={hasCouple} onSave={submit} busy={busy} retryFiles={retryFiles} error={error}
      onExit={onClose} conflict={conflict} clearError={() => setError("")}/>
  </AppDialog>;

  return <AppDialog title={title} onClose={onClose} closeDisabled={busy}>
    <form className={styles.form} onSubmit={event => {
      event.preventDefault();
      void submit(new FormData(event.currentTarget));
    }} onInvalidCapture={event => {
      // The first two fields have inline, translated errors. Don't let another
      // invalid field steal focus while either of them is still incomplete.
      const first = event.currentTarget.querySelector<HTMLElement>('[name="make"]:invalid, [name="model"]:invalid');
      if (!first) return;
      event.preventDefault();
      if (event.target === first) first.focus();
    }}>
      {deleting && vehicle
        ? <p>{vehicle.make} {vehicle.model}. Фото и документы будут удалены. Даты исчезнут из календаря{vehicle.scope === "couple" ? " у обоих" : ""}. Напоминания прекратятся.</p>
        : <fieldset disabled={busy || retryFiles}>
          <CarFields vehicle={vehicle} removed={removed}/>
          {hasCouple && (!vehicle || vehicle.isOwner)
            ? <label className={styles.toggle}><input type="checkbox" name="shared" checked={sharing} onChange={event => setSharing(event.target.checked)} />
                Показывать партнёру</label>
            : vehicle?.scope === "couple" && <p>Для двоих</p>}
          {sharing && <p className={styles.note}>Вы оба увидите даты, стоимость, фото и все документы. Каждый сможет изменить или удалить автомобиль.</p>}
          <p className={styles.legend}>Страховки и обслуживание</p>
          {kinds.map(kind => <PlanFields key={kind} kind={kind} plan={vehicle?.[kind] ?? null} days={vehicle?.[`${kind}Days`]} />)}
          <p className={styles.legend}>Файлы автомобиля</p>
          <Documents files={vehicle?.files} removed={removed} onRemove={id=>setRemoved(items=>items.includes(id)?items.filter(item=>item!==id):[...items,id])}/>
          <label className={styles.pick}>Другие документы<input name="documentFiles" type="file" multiple/></label>
          <p className={styles.note}>До 30 документов по 20 МБ. При продлении полиса прежние файлы останутся здесь, пока вы их не уберёте.</p>
        </fieldset>}
      {error && <p role="alert" className={styles.error}>{error}</p>}
      {conflict
        ? <button type="button" className={styles.primary} data-button-variant="primary" onClick={onClose}>Обновить список</button>
        : <button type="submit" disabled={busy} className={deleting ? styles.remove : styles.primary}
            data-button-variant={deleting ? undefined : "primary"}>
            {deleting ? (busy ? "Удаляем…" : "Удалить") : (busy ? "Сохраняем…" : retryFiles ? "Повторить загрузку" : "Сохранить")}
          </button>}
    </form>
  </AppDialog>;
}

function VehicleList({ hasCouple, focusId, openAdd, onCount }: Props & {
  openAdd: boolean; onCount: (count: number | null) => void;
}) {
  const [savedReminder, setSavedReminder] = useState(false);
  const [items, setItems] = useState<Vehicle[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [action, setAction] = useState<Action | null>(openAdd ? { mode: "add" } : null);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (action) return;
    let sequence = 0;
    async function reload() {
      if (document.hidden) return;
      const version = ++sequence;
      try {
        const response = await fetch(endpoint, { cache: "no-store" });
        if (!response.ok) throw Error();
        const { vehicles } = await response.json();
        if (!Array.isArray(vehicles)) throw Error();
        if (sequence === version) {
          setItems(vehicles);
          onCount(vehicles.length);
          setFailed(false);
        }
      } catch {
        if (sequence === version) {
          setItems(null);
          onCount(null);
          setFailed(true);
        }
      }
    }
    void reload();
    document.addEventListener("visibilitychange", reload);
    return () => {
      sequence++;
      document.removeEventListener("visibilitychange", reload);
    };
  }, [action, retry, onCount]);

  // Keep the car opened from a calendar deadline first even in a long list.
  const selected = items?.find(vehicle => vehicle.id === focusId);
  const ordered = selected && items ? [selected, ...items.filter(vehicle => vehicle !== selected)] : items;
  const today = normalizeDateOnlyValue(new Date())!;
  return <div className={styles.list}>
    {savedReminder && <NotificationHint purpose="Разрешите уведомления, чтобы не пропустить срок страховки или ТО." />}
    {failed && <p role="alert">Не удалось обновить список. <button type="button" className="underline" onClick={() => setRetry(current => current + 1)}>Повторить</button></p>}
    {!items && !failed && <p role="status">Загружаем…</p>}
    {ordered && <>
      {focusId && !selected && <p role="status">Автомобиль больше недоступен.</p>}
      {ordered.map(item => <VehicleCard key={item.id} vehicle={item} today={today} onAction={setAction} />)}
      {!ordered.length && !focusId && <p>Укажите марку и модель. Сроки полисов и дату ТО можно добавить позже.</p>}
      <button type="button" data-button-variant="primary" className={styles.primary}
        onClick={() => setAction({ mode: "add" })}>Добавить автомобиль</button>
      <p className={styles.note}>Срок напоминания можно выбрать отдельно для каждого события. Для пушей включите «Ближайшие события» и разрешите уведомления на устройстве.</p>
    </>}
    {action && <VehicleDialog action={action} hasCouple={hasCouple} onClose={() => setAction(null)} onSaved={saved => {
      setSavedReminder(Boolean(saved && kinds.some(kind => saved[kind])));
      setItems(current => {
        if (action.mode === "add") return saved ? [...(current ?? []), saved] : current;
        return (current ?? []).flatMap(v => v.id !== action.vehicle.id ? [v] : saved ? [saved] : []);
      });
      setAction(null);
    }} />}
  </div>;
}

export default function VehiclesPanel({ hasCouple, initialOpen = false, focusId }: Props) {
  const offline=useOfflineState()?.disconnected===true;
  const [open, setOpen] = useState(initialOpen);
  const [openAdd, setOpenAdd] = useState(false);
  const [count, setCount] = useState<number | null>(null);
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    // The expanded list supplies its own total after loading or editing.
    if (open || offline) return;
    let request: AbortController | undefined;
    async function refreshCount() {
      request?.abort();
      if (document.hidden) return;
      request = new AbortController();
      const { signal } = request;
      try {
        const response = await fetch(endpoint + "?count=1", { cache: "no-store", signal });
        if (!response.ok) throw Error();
        const { count } = await response.json();
        if (!signal.aborted) setCount(Number.isSafeInteger(count) && count >= 0 ? count : null);
      } catch {
        if (!signal.aborted) setCount(null);
      }
    }
    void refreshCount();
    document.addEventListener("visibilitychange", refreshCount);
    return () => {
      request?.abort();
      document.removeEventListener("visibilitychange", refreshCount);
    };
  }, [open, offline]);
  useEffect(() => {
    if (initialOpen) panel.current?.scrollIntoView({ block: "start" });
  }, [initialOpen]);
  if (offline && !open) return <p className="p-3 text-sm text-[var(--muted)]">Для раздела «Автомобили» нужен интернет.</p>;
  return <section ref={panel} id="vehicles" className={styles.panel} aria-label="Автомобиль">
    <div className={styles.banner}>
      <h3><button type="button" aria-expanded={open} aria-label="Автомобили" aria-controls="vehicle-list"
        aria-describedby="vehicle-count" onClick={() => { setOpenAdd(false); setOpen(!open); }}>
        <span>Автомобили</span>
        <span className={styles.count} id="vehicle-count">
          {count !== null ? vehicleCountLabel(count) : open ? "Свернуть список" : "Открыть список"}
        </span>
        <span className={styles.arrow} aria-hidden="true">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round">
            <path d={open ? "M6 15l6-6 6 6" : "M9 5l7 7-7 7"}/>
          </svg>
        </span>
      </button></h3>
      {!open && <button type="button" className={styles.quickAdd} aria-label="Добавить автомобиль"
        onClick={() => { setOpenAdd(true); setOpen(true); }}>+ Добавить</button>}
    </div>
    <div hidden={!open} id="vehicle-list">{open && <VehicleList hasCouple={hasCouple} focusId={focusId} openAdd={openAdd} onCount={setCount}/>}</div>
  </section>;
}
