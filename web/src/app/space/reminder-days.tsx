export default function ReminderDays({name, days, legacy, label = "", onChange}: {
  onChange?: (days:number) => void;
  name: string; days?: number | null; legacy?: boolean; label?: string;
}) {
  return <label className="grid gap-1 text-sm">Когда напомнить{label && " · " + label}
    <select name={name} defaultValue={days ?? (legacy ? "" : 0)}
      onChange={event => onChange?.(Number(event.target.value))}
      className="min-h-11 w-full min-w-0 rounded-xl border border-[var(--line)] bg-[var(--paper)] px-2 text-base">
      {legacy && <option value="">За 7 дней, за день и в день события</option>}
      {Array.from({ length:31 }, (_,n) => <option value={n} key={n}>
        {n === 0 ? "В день события" : "За " + n + " " + (n === 1 || n === 21 ? "день" : [2,3,4,22,23,24].includes(n) ? "дня" : "дней")}
      </option>)}
    </select>
  </label>;
}
