"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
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
    return [{ kind, date, days, status, period: start + dates.format(new Date(date)), cost: plan.cost }];
  }).sort((a, b) => a.date.localeCompare(b.date));
  const costs = rows.flatMap(row => row.cost === null ? [] : [Math.round(row.cost * 100)]);

  return <article className={styles.card}>
    <p className={styles.scope}>{vehicle.scope === "personal" ? "Только мне" : "Для двоих"}</p>
    <h4>{vehicle.make} {vehicle.model}</h4>
    {rows.length === 0 && <p className={styles.note}>Добавьте сроки страховки и ТО, чтобы увидеть их в календаре.</p>}
    {rows.map(row => <div className={styles.plan} key={row.kind}>
      <div className={styles.line}>
        <strong>{row.kind === "service" ? "Техобслуживание" : labels[row.kind]}</strong>
        {row.cost !== null && <span>{rubles(row.cost)}</span>}
      </div>
      <p>{row.period}</p>
      <p className={row.days < 0 ? styles.error : row.days <= 7 ? styles.soon : styles.note}>{row.status}</p>
    </div>)}
    {costs.length > 0 && <div className={styles.total}>
      <span>План расходов</span><strong>{rubles(costs.reduce((sum, n) => sum + n, 0) / 100)}</strong>
    </div>}
    <div className={styles.actions}>
      <button type="button" onClick={() => onAction({ mode: "edit", vehicle })}>Изменить</button>
      <button type="button" className={styles.error} onClick={() => onAction({ mode: "delete", vehicle })}>Удалить</button>
    </div>
  </article>;
}

function PlanFields({ kind, plan }: { kind: Kind; plan: Vehicle[Kind] }) {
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
  const policy = (kind: "osago" | "kasko") => form.has(kind)
    ? { startDate: text(kind + "Start"), endDate: text(kind + "End"), cost: cost(kind) } : null;
  if (!text("make") || !text("model")) throw new RangeError("Заполните марку и модель.");
  return {
    make: text("make"), model: text("model"),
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
  const sending = useRef(false);
  const [sharing, setSharing] = useState(vehicle?.scope === "couple");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  useUpdateBlocker(true);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending.current || conflict) return;
    sending.current = true;
    setError("");
    try {
      const fields = deleting ? {} : readDraft(new FormData(event.currentTarget), vehicle);
      const identity = vehicle ? { id: vehicle.id, revision: vehicle.revision }
        : { requestId: requestId.current ??= crypto.randomUUID() };
      setBusy(true);
      const response = await fetch(endpoint, {
        method: deleting ? "DELETE" : vehicle ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...identity, ...fields }),
      });
      const result = await response.json();
      if (!response.ok) {
        setConflict(response.status === 409 || response.status === 404);
        setError(result.error || "Не удалось сохранить изменения.");
        return;
      }
      onSaved(deleting ? null : result.vehicle);
      notifyCalendarDataUpdated();
    } catch (reason) {
      setError(reason instanceof RangeError ? reason.message : "Проверьте соединение и повторите попытку.");
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  return <AppDialog title={title} onClose={onClose} closeDisabled={busy}>
    <form className={styles.form} onSubmit={submit}>
      {deleting && vehicle
        ? <p>{vehicle.make} {vehicle.model}. Даты исчезнут из календаря{vehicle.scope === "couple" ? " у обоих" : ""}. Напоминания прекратятся.</p>
        : <fieldset disabled={busy}>
          <div className={styles.pair}>
            <label>Марка<input required name="make" maxLength={60} defaultValue={vehicle?.make} placeholder="Toyota" /></label>
            <label>Модель<input required name="model" maxLength={60} defaultValue={vehicle?.model} placeholder="Camry" /></label>
          </div>
          {hasCouple && (!vehicle || vehicle.isOwner)
            ? <label className={styles.toggle}><input type="checkbox" name="shared" checked={sharing} onChange={event => setSharing(event.target.checked)} />
                Показывать партнёру</label>
            : vehicle?.scope === "couple" && <p>Для двоих</p>}
          {sharing && <p className={styles.note}>Вы оба увидите даты и стоимость. Каждый сможет изменить или удалить автомобиль.</p>}
          <p className={styles.legend}>Страховки и обслуживание</p>
          {kinds.map(kind => <PlanFields key={kind} kind={kind} plan={vehicle?.[kind] ?? null} />)}
          <p className={styles.note}>В календаре появятся даты окончания полисов и ТО. Стоимость можно указать приблизительно.</p>
        </fieldset>}
      {error && <p role="alert" className={styles.error}>{error}</p>}
      {conflict
        ? <button type="button" className={styles.primary} data-button-variant="primary" onClick={onClose}>Обновить список</button>
        : <button type="submit" disabled={busy} className={deleting ? styles.remove : styles.primary}
            data-button-variant={deleting ? undefined : "primary"}>
            {deleting ? (busy ? "Удаляем…" : "Удалить") : (busy ? "Сохраняем…" : "Сохранить")}
          </button>}
    </form>
  </AppDialog>;
}

function VehicleList({ hasCouple, focusId }: Props) {
  const [items, setItems] = useState<Vehicle[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [action, setAction] = useState<Action | null>(null);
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
        if (sequence === version) {
          setItems(vehicles);
          setFailed(false);
        }
      } catch {
        if (sequence === version) {
          setItems(null);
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
  }, [action, retry]);

  // Keep the car opened from a calendar deadline first even in a long list.
  const selected = items?.find(vehicle => vehicle.id === focusId);
  const ordered = selected && items ? [selected, ...items.filter(vehicle => vehicle !== selected)] : items;
  const today = normalizeDateOnlyValue(new Date())!;
  return <div className={styles.list}>
    {failed && <p role="alert">Не удалось обновить список. <button type="button" className="underline" onClick={() => setRetry(current => current + 1)}>Повторить</button></p>}
    {!items && !failed && <p role="status">Загружаем…</p>}
    {ordered && <>
      {focusId && !selected && <p role="status">Автомобиль больше недоступен.</p>}
      {ordered.map(item => <VehicleCard key={item.id} vehicle={item} today={today} onAction={setAction} />)}
      {!ordered.length && !focusId && <p>Укажите марку и модель. Сроки полисов и дату ТО можно добавить позже.</p>}
      <button type="button" data-button-variant="primary" className={styles.primary}
        onClick={() => setAction({ mode: "add" })}>Добавить автомобиль</button>
      <p className={styles.note}>Напомним за 7 дней, за день и в саму дату. Для пушей включите «Ближайшие события» и разрешите уведомления на устройстве.</p>
    </>}
    {action && <VehicleDialog action={action} hasCouple={hasCouple} onClose={() => setAction(null)} onSaved={saved => {
      setItems(current => {
        if (action.mode === "add") return saved ? [...(current ?? []), saved] : current;
        return (current ?? []).flatMap(v => v.id !== action.vehicle.id ? [v] : saved ? [saved] : []);
      });
      setAction(null);
    }} />}
  </div>;
}

export default function VehiclesPanel({ hasCouple, initialOpen = false, focusId }: Props) {
  const [open, setOpen] = useState(initialOpen);
  return <section id="vehicles" className={styles.panel} aria-label="Автомобиль">
    <h3>
      <button type="button" className={styles.heading} aria-expanded={open} aria-label="Автомобиль"
        aria-controls="vehicle-list" onClick={() => setOpen(!open)}>
        <span>Автомобиль<small>ОСАГО, КАСКО и техобслуживание</small></span>
        <span aria-hidden="true">{open ? "−" : "+"}</span>
      </button>
    </h3>
    <div hidden={!open} id="vehicle-list">{open && <VehicleList hasCouple={hasCouple} focusId={focusId} />}</div>
  </section>;
}
