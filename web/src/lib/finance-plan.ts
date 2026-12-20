import { formatCurrencyAmount, formatMoneyUnits, parseMoneyUnits } from "./finance-core.mjs";
import { isValidDateOnly } from "./calendar-core.mjs";

export const kinds = {salary:"Зарплата", debt:"Долги", bills:"Ежемесячные обязательные траты"};
export const services = ["ЖКХ", "Интернет", "Телефон"];
export type Plan = {
  kind: keyof typeof kinds;
  name: string;
  amount: string;
  payments: {date:string; amount:string}[];
  bank: string;
  borrowed: string;
  until: string;
  service: string;
  meters: string;
};
export type SavedPlan = Plan & {id:string};
export const rub = (amount:string) => formatCurrencyAmount(amount,"RUB");
export const showDate = (date:string) => date.split("-").reverse().join(".");
const validDate = (v:string) => isValidDateOnly(v) && v >= "1900-01-01" && v <= "2200-12-31";
const label = (v:unknown) => typeof v === "string" ? v.trim().slice(0,60) : "";
function money(v:unknown) {
  const units = typeof v === "string" ? parseMoneyUnits(v.replace(/[ \u00a0\u202f]/g,"")) : null;
  return units && units > 0 && units % BigInt(100) === BigInt(0) ? formatMoneyUnits(units) : "";
}

export function preparePlan(input:Plan) {
  if (!input || !Object.hasOwn(kinds,input.kind) || typeof input.kind !== "string") return {error:"Выберите раздел."};
  const {kind} = input;
  const salary = kind === "salary", debt = kind === "debt";
  const service = kind === "bills" ? input.service : "";
  if (kind === "bills" && !services.includes(service)) return {error:"Выберите услугу."};
  const name = label(input.name) || (salary ? "Зарплата" : service);
  const amount = money(input.amount);
  const bank = debt ? label(input.bank) : "";
  const borrowed = debt ? input.borrowed : "";
  const until = debt ? input.until : "";
  const meters = service === "ЖКХ" ? input.meters : "";
  if (!name || (debt && !bank)) return {error:"Укажите название и банк."};
  if (!amount) return {error:"Введите положительную сумму в рублях с точностью до копейки."};
  if (service === "ЖКХ" && !validDate(meters)) return {error:"Укажите дату передачи показаний."};
  if (!Array.isArray(input.payments) || !input.payments.length || input.payments.length > (salary ? 31 : 1))
    return {error:"Проверьте количество платежей."};
  const payments = input.payments.map(p=>({date:p?.date,amount:kind==="bills" ? amount : money(p?.amount)}));
  if (payments.some(p=>!validDate(p.date) || !p.amount)) return {error:"Проверьте даты и суммы выплат."};
  const first = payments[0].date;
  if (debt && (!validDate(borrowed) || !validDate(until) || borrowed > first || first > until))
    return {error:"Первый платёж должен быть между датой получения долга и датой окончания включительно."};
  if (salary) {
    if (new Set(payments.map(p=>p.date.slice(-2))).size !== payments.length)
      return {error:"Объедините выплаты за одно число месяца."};
    const diff = parseMoneyUnits(amount)! - payments.reduce((sum,p)=>sum+parseMoneyUnits(p.amount)!, BigInt(0));
    if (diff) return {error: (diff>0 ? "Осталось распределить " : "Сверх оклада ") + rub(formatMoneyUnits(diff>0 ? diff : -diff))};
  }
  const plan:Plan = {kind,name,amount,payments,bank,borrowed,until,service,meters};
  const title = salary ? (name==="Зарплата" ? name : "Зарплата · "+name)
    : debt ? "Платёж · "+name : service===name ? service : service+" · "+name;
  const events = payments.map(p=>({date:p.date,title:title+" · "+(service==="ЖКХ"?"≈ ":"")+rub(p.amount)}));
  if (meters) events.push({date:meters,title:"Передать показания счётчиков · "+name});
  return {plan,events};
}
