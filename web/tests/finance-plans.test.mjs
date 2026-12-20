import test from "node:test";
import assert from "node:assert/strict";
import {preparePlan} from "../src/lib/finance-plan.ts";
import {expandCalendarEvents} from "../src/lib/calendar-core.mjs";

const salary = {kind:"salary",amount:"90 000,01",payments:[
  {date:"2027-01-15",amount:"30000,01"},{date:"2027-01-31",amount:"60000"}
]};
function occurrences(input){
  const {plan,events}=preparePlan(input);
  return expandCalendarEvents(events.map((e,i)=>({
    id:String(i),title:e.title,startsAt:e.date+"T00:00:00.000Z",allDay:true,timeZone:"UTC",
    recurrence:{frequency:"monthly",interval:1,until:plan.until||null}
  })),new Date("2027-02-01Z"),new Date("2027-03-01Z")).map(e=>e.occurrenceStart.slice(0,10)).sort();
}
test("salary checks each kopeck and rolls month end to February 28",()=>{
  assert.deepEqual(occurrences(salary),["2027-02-15","2027-02-28"]);
  assert.match(preparePlan({...salary,amount:"90000"}).error,/Сверх/);
  assert.match(preparePlan({...salary,amount:"91000"}).error,/Осталось/);
  assert.ok(preparePlan({...salary,payments:Array(2).fill(salary.payments[0])}).error);
});
test("debt includes final payment only through the specified date",()=>{
  const debt={kind:"debt",name:"Кредит",bank:"Банк",amount:"90000",borrowed:"2026-12-10",
    until:"2027-02-15",payments:[salary.payments[0]]};
  assert.deepEqual(occurrences(debt),["2027-02-15"]);
  assert.deepEqual(occurrences({...debt,until:"2027-02-14"}),[]);
  assert.ok(preparePlan({...debt,borrowed:"2027-02-01"}).error);
});
test("utility meters have a separate schedule, phone and internet only have payments",()=>{
  const bill={kind:"bills",service:"ЖКХ",amount:"1234",meters:"2027-01-22",payments:[{date:"2027-01-10"}]};
  assert.deepEqual(occurrences(bill),["2027-02-10","2027-02-22"]);
  for(const service of ["Интернет","Телефон"]) assert.deepEqual(occurrences({...bill,service}),["2027-02-10"]);
  assert.ok(preparePlan({...bill,meters:"2027-02-29"}).error);
  assert.ok(preparePlan({...bill,amount:"1.001"}).error);
});
