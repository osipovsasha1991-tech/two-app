// Values in the editable plan are decimal strings in roubles. All arithmetic is in kopecks.
export const services = ["ЖКХ","Интернет","Телефон","Подписка","Аренда","Другое"];
export function cents(value) {
  const clean = String(value).replace(/[ \u00a0\u202f]/g,"").replace(",",".");
  if (value === "") return 0;
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(clean)) return NaN;
  return Math.round(Number(clean)*100);
}
export function split(count) {
  const days = [[],[1],[5,20],[5,15,25],[1,8,15,22],[1,7,13,19,25],[1,6,11,16,21,26]];
  const pct = Math.floor(100/count);
  return days[count].map((day,i)=>({day,pct:i<count-1?pct:100-(count-1)*pct}));
}
export function emptyIncome() {
  return {amount:"",parts:split(2),skipped:true,extra:"",extraDay:1};
}
export function newBudget(start,shared) {
  return {start,opening:"",lead:1,income:Array.from({length:shared?2:1},emptyIncome),debts:[],bills:[],goal:null};
}
export function shares(income) {
  let total=0, prior=0;
  return income.parts.map(({pct})=>{
    total+=pct;
    const next=Math.round(cents(income.amount)*total/100);
    const delta=next-prior;
    prior=next;
    return delta;
  });
}
const dayOK=d=>Number.isInteger(d)&&d>=1&&d<=31;
const dateOK=d=>typeof d==="string"&&/^(19|20)\d\d-\d\d-\d\d$/.test(d)&&Number.isFinite(Date.parse(d))&&new Date(d).toISOString().slice(0,10)===d;
const labelOK=s=>typeof s==="string"&&s.length<=60&&!/[\u0000-\u001f]/.test(s);
const cashOK=(v,zero=false)=>typeof v==="string"&&v.length<=18&&cents(v)>=(zero?0:1);
const record=(o,keys)=>!!o&&typeof o==="object"&&!Array.isArray(o)&&Object.keys(o).every(k=>keys.includes(k));
export function incomeError(v) {
  if (!record(v,["amount","parts","extra","extraDay","skipped"])||typeof v.skipped!=="boolean"
    || !cashOK(v.amount,true)||(!v.skipped&&!v.amount)||!cashOK(v.extra,true)||!dayOK(v.extraDay))
    return "Проверьте доходы. Если зарплаты нет, укажите 0.";
  if(v.skipped&&(v.amount||v.extra))return "Уберите суммы из пропущенного дохода.";
  if(!Array.isArray(v.parts)||!v.parts.length||v.parts.length>6||v.parts.some(p=>
    !record(p,["day","pct"])||!dayOK(p.day)||!Number.isInteger(p.pct)||p.pct<1)
    ||v.parts.reduce((n,p)=>n+p.pct,0)!==100)return "Доли должны быть положительными и в сумме давать 100%.";
  if(new Set(v.parts.map(p=>p.day)).size!==v.parts.length)return "Выберите разные дни выплат.";
  return "";
}
export function debtError(v) {
  if(!record(v,["name","bank","owner","amount","sum","start","next","end"])||
     !labelOK(v.name)||!v.name.trim()||!labelOK(v.bank)||!cashOK(v.amount)||!cashOK(v.sum))return "Проверьте название, сумму долга и ежемесячный платёж.";
  if(!dateOK(v.next)||!dateOK(v.end)||v.end<v.next||(v.start!==""&&(!dateOK(v.start)||v.start>v.next)))return "Проверьте даты получения, ближайшего и последнего платежей.";
  return "";
}
export function billError(v){
  if(!record(v,["name","cat","owner","sum","day","approx","meter"])||!labelOK(v.name)||!v.name.trim()
    ||!Number.isInteger(v.cat)||!services[v.cat]||!dayOK(v.day)||!cashOK(v.sum)
    ||typeof v.approx!=="boolean"||(v.meter!==0&&(v.cat!==0||!dayOK(v.meter))))return "Укажите название, сумму и дни оплаты.";
  return "";
}
export function goalError(g) {
  if(!record(g,["name","target","saved","sum","day"])||!labelOK(g.name)||!g.name.trim()
    ||!cashOK(g.sum)||!cashOK(g.saved,true)||!dayOK(g.day))return "Укажите цель, сумму ежемесячного перевода и день.";
  if(g.target!==""&&(!cashOK(g.target)||cents(g.target)<=cents(g.saved)))return "Сумма цели должна быть больше уже накопленной.";
  return "";
}
export function budgetError(p,shared){
  if(!record(p,["start","opening","lead","income","debts","bills","goal"])||typeof p.start!=="string"||
    !dateOK(p.start+"-01")||!cashOK(p.opening,true)||![-1,0,1,3,7].includes(p.lead)
    ||!Array.isArray(p.income)||p.income.length!==(shared?2:1)||!Array.isArray(p.debts)||!Array.isArray(p.bills))
    return "Проверьте месяц, начальную сумму и состав бюджета.";
  if(p.debts.length+p.bills.length>80)return "В одном плане можно указать до 80 регулярных платежей.";
  for(const [items,check] of [[p.income,incomeError],[p.debts,debtError],[p.bills,billError]]) {
    for(const v of items){
      const problem=check(v);
      if(problem)return problem;
      if(items!==p.income&&!(shared?[0,1,2]:[0]).includes(v.owner))return "Проверьте участника платежа.";
    }
  }
  return p.goal===null?"":goalError(p.goal);
}
// In storage member 0 is the first membership, on either device member 0 is the viewer.
export function reverseMembers(p){
  const swap=v=>({...v,owner:v.owner===2?2:1-v.owner});
  return {...p,income:[...p.income].reverse(),debts:p.debts.map(swap),bills:p.bills.map(swap)};
}
export function monthKey(start,offset){
  const [year,month]=start.split("-").map(Number);
  return new Date(Date.UTC(year,month-1+offset,1)).toISOString().slice(0,7);
}
export function distance(a,b){
  const index=d=>Number(d.slice(0,4))*12+Number(d.slice(5,7));
  return index(b)-index(a);
}
export function due(month,day) {
  const [y,m]=month.split("-").map(Number);
  return month+"-"+String(Math.min(day,new Date(Date.UTC(y,m,0)).getUTCDate())).padStart(2,"0");
}
export function goalPayment(g,index){
  const amount=cents(g.sum);
  return g.target?Math.max(0,Math.min(amount,cents(g.target)-cents(g.saved)-amount*index)):amount;
}
export function project(p,offset){
  const month=monthKey(p.start,offset),events=[];
  const add=(date,title,value,kind,owner,index,approx=false)=>events.push({date,title,value,kind,owner,index,approx});
  p.income.forEach((v,i)=>{
    if(v.skipped)return;
    const amounts=shares(v);
    v.parts.forEach(({day,pct},j)=>{if(amounts[j])add(due(month,day),"Зарплата · "+pct+"%",amounts[j],"income",i,i)});
    if(cents(v.extra))add(due(month,v.extraDay),"Другой доход",cents(v.extra),"income",i,i);
  });
  p.debts.forEach((v,i)=>{
    if(v.next.slice(0,7)>month||v.end.slice(0,7)<month)return;
    const final=v.end.startsWith(month);
    add(final?v.end:due(month,+v.next.slice(-2)),v.name+(final?" · последний платёж":""),-cents(v.sum),"debts",v.owner,i);
  });
  p.bills.forEach((v,i)=>{
    add(due(month,v.day),v.name,-cents(v.sum),"bills",v.owner,i,v.approx);
    if(v.meter)add(due(month,v.meter),"Передать показания · "+v.name,0,"bills",v.owner,i);
  });
  if(p.goal&&goalPayment(p.goal,offset)>0)add(due(month,p.goal.day),p.goal.name,-goalPayment(p.goal,offset),"goal",p.income.length===2?2:0,0);
  events.sort((a,b)=>a.date.localeCompare(b.date)||b.value-a.value);
  const sums={income:0,debts:0,bills:0,goal:0};
  let balance=0,low=0,gap="";
  events.forEach((e,i)=>{
    balance+=e.value; sums[e.kind]+=Math.abs(e.value);e.after=balance;
    if(e.date!==events[i+1]?.date&&balance<low){low=balance;gap=e.date}
  });
  return {month,events,sums,total:balance,low,gap};
}
export function openingAt(p,offset){
  // Carry the plan forward without iterating through every past daily ledger.
  const baseline=p.income.reduce((s,v)=>s+(v.skipped?0:cents(v.amount)+cents(v.extra)),0)
    -p.bills.reduce((s,v)=>s+cents(v.sum),0);
  let balance=cents(p.opening)+baseline*offset;
  for(const d of p.debts){
    const periods=Math.min(offset,distance(p.start,d.end)+1)-Math.max(0,distance(p.start,d.next));
    balance-=Math.max(0,periods)*cents(d.sum);
  }
  const g=p.goal;
  if(g)balance-=Math.min(offset*cents(g.sum),g.target?cents(g.target)-cents(g.saved):Infinity);
  return balance;
}

// Monthly series keep the original day. In February the first short month
// may need a single occurrence before a 29th/30th/31st can anchor the series.
export function calendarSeries(p,names){
  const events=[];
  function series(kind,title,amount,day,first=p.start,last=null){
    if(last&&first>last)return;
    const text=amount?title+" · "+(amount/100).toLocaleString("ru-RU")+" ₽":title;
    let date=due(first,day);
    while(+date.slice(-2)<day){
      events.push({kind,title:text,date,until:date});
      first=monthKey(first,1);
      if(last&&first>last)return;
      date=due(first,day);
    }
    events.push({kind,title:text,date,until:last?due(last,31):null});
  }
  p.income.forEach((v,i)=>{
    if(v.skipped)return;
    const title=names.length>1?" · "+Array.from(names[i]).slice(0,55).join(""):"";
    const amounts=shares(v);
    v.parts.forEach(({day},j)=>{if(amounts[j])series("salary","Зарплата"+title,amounts[j],day)});
    if(cents(v.extra))series("salary","Другой доход"+title,cents(v.extra),v.extraDay);
  });
  for(const d of p.debts){
    const first=d.next.slice(0,7),last=d.end.slice(0,7);
    if(last<p.start)continue;
    series("debt","Платёж · "+d.name,cents(d.sum),+d.next.slice(-2),first>p.start?first:p.start,monthKey(last,-1));
    series("debt","Последний платёж · "+d.name,cents(d.sum),+d.end.slice(-2),last,last);
  }
  for(const b of p.bills){
    series("bills",b.name+(b.approx?" · примерно":""),cents(b.sum),b.day);
    if(b.meter)series("bills","Передать показания · "+b.name,0,b.meter);
  }
  const g=p.goal;
  if(g){
    const full=cents(g.sum),rest=cents(g.target)-cents(g.saved);
    const limit=distance(p.start,"2100-12")+1;
    const months=g.target?Math.floor(rest/full):limit;
    const title="Накопления · "+g.name;
    if(months>0)series("bills",title,full,g.day,p.start,months<limit?monthKey(p.start,months-1):null);
    if(months<limit&&rest%full){
      const last=monthKey(p.start,months);
      series("bills",title,rest%full,g.day,last,last);
    }
  }
  // Distinguish identical payments without renumbering unrelated series on edit.
  const counts=new Map();
  return events.map(event=>{
    const key=JSON.stringify(event);
    const slot=counts.get(key)??0;
    counts.set(key,slot+1);
    return {...event,slot};
  });
}
