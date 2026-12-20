import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { buildVehicleEvents, normalizeVehicle } from "../src/lib/vehicle-core.mjs";
import { buildAutomaticCalendarEvents } from "../src/lib/calendar-core.mjs";
import { buildNotificationCandidates } from "../src/lib/notification-core.mjs";
import { buildNotificationDeliveryCandidates } from "../src/lib/notification-push-core.mjs";
const car = { id:"a",make:"Toyota",model:"Camry",scope:"personal",nickname:" Бусинка ",osago:null,kasko:null,
  service:{ date:"2028-01-02",cost:null },serviceDays:30 };
const person = {id:"b",display_name:"Тест",birth_day:2,birth_month:1,birth_year:null,reminder_days:30,visibility:"private"};
const from = "2027-12-01", to = "2028-02-01";

test("nicknames, limits and the dependent vehicle catalog",async()=>{
  assert.equal(normalizeVehicle(car).nickname,"Бусинка");
  for (const serviceDays of [-1,31,1.3,"7"]) assert.throws(()=>normalizeVehicle({...car,serviceDays}),RangeError);
  const makes=JSON.parse(await readFile(new URL("../src/lib/car-catalog.json",import.meta.url),"utf8"));
  assert.ok(Object.keys(makes).length>=429 && Object.values(makes).flat().length>=4980);
  assert.ok(makes.Toyota.includes("Camry") && !makes.Kia.includes("Camry"));
  for (const [make,models] of Object.entries(makes)) for (const model of models) normalizeVehicle({...car,make,model});
});

test("December range includes January advance reminders, once, in the correct local timezone",()=>{
  for (const build of [
    end=>buildVehicleEvents([car],from,end),
    end=>buildAutomaticCalendarEvents({children:[person]},from,end)
  ]) {
    const early=build("2028-01-01");
    assert.equal(early.length,1);
    assert.equal(early[0].startsAt,"2027-12-03T00:00:00.000Z");
    assert.equal(early[0].visibility,"private");
    const automaticEvents = build(to);
    assert.equal(automaticEvents.length,2);
    const input={automaticEvents,settings:{timeZone:"Europe/Moscow"},now:new Date("2027-12-02T21:00:00Z")};
    const jobs=buildNotificationDeliveryCandidates(input);
    assert.deepEqual(jobs.map(j=>j.scheduledAt),["2027-12-03T06:00:00.000Z"]);
    assert.equal(buildNotificationCandidates(input).length,1);
    assert.equal(buildNotificationCandidates({...input,now:new Date("2027-12-02T20:59:59Z")}).length,0);
  }
});
test("zero lead never duplicates an event and February 29 is projected before subtracting days",()=>{
  const rows=buildVehicleEvents([{...car,serviceDays:0}],from,to);
  assert.equal(rows.length,1);
  assert.equal(buildAutomaticCalendarEvents({children:[{...person,reminder_days:0}]},from,to).length,1);
  const leap=buildAutomaticCalendarEvents({children:[{...person,birth_day:29,birth_month:2,reminder_days:1}]},"2027-02-01","2027-03-01");
  assert.deepEqual(leap.map(e=>e.startsAt.slice(0,10)).sort(),["2027-02-27","2027-02-28"]);
});

test("each 0–30 day lead produces one delivery per birthday, policy and service, even across New Year",()=>{
  const policy={startDate:"2027-01-03",endDate:car.service.date,cost:null};
  for(let lead=0;lead<=30;lead++) {
    const vehicle={...car,osago:policy,kasko:policy,osagoDays:lead,kaskoDays:lead,serviceDays:lead};
    const automaticEvents=[
      ...buildVehicleEvents([vehicle],from,to),
      ...buildAutomaticCalendarEvents({children:[{...person,reminder_days:lead}]},from,to),
    ];
    const due=new Date(Date.UTC(2028,0,2-lead)).toISOString().slice(0,10);
    assert.equal(automaticEvents.length,lead===0 ? 4 : 8);
    assert.equal(automaticEvents.filter(e=>e.startsAt.startsWith(due)).length,4);
    const jobs=buildNotificationDeliveryCandidates({
      automaticEvents,settings:{timeZone:"Europe/Moscow"},now:new Date(due+"T00:00:00Z"),
    });
    assert.equal(jobs.length,4);
    assert.equal(new Set(jobs.map(j=>j.deliveryKey)).size,4);
    assert.ok(jobs.every(j=>j.scheduledAt===due+"T06:00:00.000Z"));
  }
});
