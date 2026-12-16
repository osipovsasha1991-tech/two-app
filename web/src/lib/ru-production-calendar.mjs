// Five-day working week. Sources and update procedure: docs/ru-production-calendar.md.
// Civil date keys only. Never convert these labels into calendar events.
const holidays = new Map([
  ...["01","02","03","04","05","06","08"].map(day => ["01-"+day, "Новогодние каникулы"]),
  ["01-07", "Рождество Христово"],
  ["02-23", "День защитника Отечества"],
  ["03-08", "Международный женский день"],
  ["05-01", "Праздник Весны и Труда"],
  ["05-09", "День Победы"],
  ["06-12", "День России"],
  ["11-04", "День народного единства"],
]);

// Destination -> original day off. Includes automatic transfers under Art. 112.
const years = new Map([
  ["2026", {
    transfers: {"01-09":"01-03", "03-09":"03-08", "05-11":"05-09", "12-31":"01-04"},
    working: {},
  }],
  ["2027", {
    transfers: {"02-22":"02-20", "05-03":"05-01", "05-10":"05-09", "06-14":"06-12", "11-05":"01-02", "12-31":"01-03"},
    working: {"02-20":"02-22"},
  }],
]);

const shortDate = key => key.slice(3)+"."+key.slice(0,2);

export function russianCalendarDay(date) {
  const year = years.get(date.slice(0,4));
  if (!year || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const key = date.slice(5);
  const title = holidays.get(key);
  if (title) return {kind:"holiday", label:title};
  const from = year.transfers[key];
  if (from) return {kind:"transfer", label:"Перенесённый выходной с "+shortDate(from)};
  const to = year.working[key];
  if (to) return {kind:"working", label:"Рабочая суббота · выходной перенесён на "+shortDate(to)};
  return null;
}
