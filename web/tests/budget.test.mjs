import test from "node:test";
import assert from "node:assert/strict";
import {markPayment,keepPayments,budgetError,calendarSeries,project,openingAt,reverseMembers,newBudget,shares,split,cents,monthKey} from "../src/lib/budget.mjs";
import {expandCalendarEvents} from "../src/lib/calendar-core.mjs";

function example(){
  const p=newBudget("2027-01",true);
  p.opening="35000";
  Object.assign(p.income[0],{amount:"120000",parts:[{day:5,pct:60},{day:20,pct:40}],skipped:false});
  Object.assign(p.income[1],{amount:"90000",parts:[{day:10,pct:50},{day:25,pct:50}],skipped:false});
  p.debts=[{name:"Автокредит",owner:0,bank:"",amount:"360000",sum:"24000",start:"",next:"2027-01-12",end:"2028-03-16"}];
  p.bills=[["Аренда","45000",3,4],["ЖКХ","6500",10,0],["Интернет","900",15,1],["Музыка","799",18,3]]
    .map(([name,sum,day,cat])=>({name,sum,day,cat,owner:2,meter:cat===0?23:0,approx:cat===0}));
  p.goal={name:"Отпуск",saved:"60000",target:"240000",sum:"30000",day:21};
  return p;
}
test("a bill before payday requires a cushion, moving it leaves the monthly plan intact",()=>{
  const p=example();assert.equal(budgetError(p,true),"");
  const m=project(p,0);
  assert.equal(m.total,10280100);assert.equal(m.gap,"2027-01-03");
  assert.equal(m.low+openingAt(p,0),-1000000);
  assert.equal(openingAt(p,1),13780100);
  p.bills[0].day=6;assert.equal(project(p,0).total,m.total);assert.equal(project(p,0).low,0);
});
test("each viewer sees their own salary first, shared outflows count once",()=>{
  const p=example(),other=reverseMembers(p);
  assert.equal(other.debts[0].owner,1);assert.equal(other.income[0].amount,"90000");
  assert.equal(project(other,0).total,project(p,0).total);
  assert.deepEqual(reverseMembers(other),p);
  assert.ok(budgetError(p,false));assert.ok(budgetError({...p,income:p.income.slice(0,1)},false));
  assert.equal(budgetError(newBudget("2027-01",false),false),"");
});
test("decimal splits conserve kopecks, including six unequal shares",()=>{
  for(let n=1;n<=6;n++){
    const a={parts:split(n),amount:"8 550,23"};
    assert.equal(shares(a).reduce((s,c)=>s+c,0),855023);
  }
  assert.ok(Number.isNaN(cents("-1")));assert.ok(Number.isNaN(cents("10.001")));
});
test("one early check only suppresses its own month, even with duplicates, meters, and a short February",()=>{
  const p=newBudget("2027-02",false);
  const item={name:"Интернет",cat:0,owner:0,sum:"900",day:31,approx:false,meter:12};
  p.bills=[item,{...item}];
  const change={kind:"bills",index:1,paid:true,month:p.start,markedOn:"2027-02-05"};
  const today=new Date("2027-02-05T05:00Z");
  const marked=markPayment(p,change,today);
  const events=calendarSeries(marked,[]);
  assert.deepEqual(events.filter(e=>e.paid.length).map(e=>[e.slot,e.paid]),[[1,["2027-02-28"]]]);
  assert.equal(project(p,0).total,project(marked,0).total);
  assert.equal(project(marked,0).events.filter(e=>e.paidOn).length,1);
  assert.equal(project(marked,1).events.some(e=>e.paidOn),false);
  assert.deepEqual(keepPayments({...marked,bills:[{...marked.bills[1],day:10,paidMonths:{}}]},marked).bills[0].paidMonths,{"2027-02":"2027-02-05"});
  assert.equal(calendarSeries(markPayment(marked,{...change,paid:false},today),[]).some(e=>e.paid.length),false);
  for(const invalid of [{month:"2026-12"},{kind:"goal"},{index:2},{paid:"yes"},{month:"2027-13"}])
    assert.equal(markPayment(marked,{...change,...invalid},today),null);
});
test("identical bills keep separate slots even after an unrelated payment is removed",()=>{
  const p=example();
  p.bills.push({...p.bills[2],owner:1});
  const matching=()=>calendarSeries(p,["A","B"]).filter(e=>e.title.startsWith("Интернет"));
  const before=matching();
  assert.deepEqual(before.map(e=>e.slot),[0,1]);
  p.bills.shift();
  assert.deepEqual(matching(),before);
});
test("reject invalid plans, unsupported data and hidden income",()=>{
  for(const f of [p=>p.income[0].skipped=true,p=>p.income[1].parts[0].pct=40,
    p=>p.income[0].parts[0].day=20,p=>p.goal.saved=p.goal.target,p=>p.start="2027-13",
    p=>p.bills[0].day=0,p=>p.bills[1].meter=32,p=>p.bills[2].meter=22,
    p=>p.debts[0].end="2026-01-01",p=>p.debts[0].next="2027-02-29",p=>p.lead=6,p=>p.unexpected=true]){
    const p=example();f(p);assert.ok(budgetError(p,true));
  }
});
test("calendar dates agree with daily balances over 18 months, including the final loan instalment and capped savings",()=>{
  const p=example();p.start="2027-02";p.bills[0].day=31;p.bills[1].meter=30;
  p.goal.target="232300";p.goal.day=31;p.income[1].extra="3500";p.income[1].extraDay=29;
  const events=calendarSeries(p,["Первый","Второй"]).map((e,i)=>({
    id:String(i),title:e.title,startsAt:e.date+"T00:00:00.000Z",allDay:true,timeZone:"UTC",
    recurrence:{frequency:"monthly",interval:1,until:e.until},exceptions:[],overrides:[]
  }));
  let running=cents(p.opening);
  for(let i=0;i<18;i++){
    const m=project(p,i);assert.equal(openingAt(p,i),running);running+=m.total;
    const expanded=expandCalendarEvents(events,m.month+"-01T00:00:00.000Z",monthKey(m.month,1)+"-01T00:00:00.000Z");
    assert.deepEqual(expanded.map(e=>e.occurrenceStart.slice(0,10)).sort(),m.events.map(e=>e.date));
  }
  assert.equal(project(p,5).sums.goal,2230000);assert.equal(project(p,6).sums.goal,0);
  assert.equal(project(p,13).events.find(e=>e.kind==="debts").date,"2028-03-16");
  assert.equal(project(p,14).sums.debts,0);
});
