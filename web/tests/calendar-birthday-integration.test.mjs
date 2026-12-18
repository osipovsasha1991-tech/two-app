import test from "node:test";
import assert from "node:assert/strict";
import {buildAutomaticCalendarEvents,expandCalendarEvents} from "../src/lib/calendar-core.mjs";
import {normalizeBirthday} from "../src/lib/close-birthdays.mjs";
import {buildNotificationDeliveryCandidates} from "../src/lib/notification-push-core.mjs";

test("manual and scheduled birthdays keep one date with and without a year and respect leap years",()=>{
  const children=[
    {id:"child",display_name:"Оля",birthday:"2024-02-29"},
    {id:"close",display_name:"Ира",birth_day:29,birth_month:2,birth_year:null},
    {id:"adult",display_name:"Инна",birth_day:29,birth_month:2,birth_year:2004}
  ];
  for (const [year,day] of [[2027,28],[2028,29]]) {
    const now=new Date(year+"-02-27T00:00:00Z");
    const events=buildAutomaticCalendarEvents({children},now,new Date(year+"-03-01"));
    assert.deepEqual(events.map(e=>e.startsAt),Array(3).fill(year+"-02-"+day+"T00:00:00.000Z"));
    assert.equal(events[1].title,"День рождения · Ира");
    assert.equal(events[2].title,"День рождения · Инна · "+(year-2004)+" года");
    for(const zone of ["Pacific/Kiritimati","America/Los_Angeles"]){
      const jobs=buildNotificationDeliveryCandidates({automaticEvents:events,now,settings:{timeZone:zone}});
      assert.equal(jobs.length,3);
      assert.equal(new Intl.DateTimeFormat("en-US",{day:"numeric",timeZone:zone}).format(new Date(jobs[1].scheduledAt)),String(day));
      assert.deepEqual(buildNotificationDeliveryCandidates({automaticEvents:events,now,settings:{timeZone:zone,birthdaysEnabled:false}}),[]);
    }
  }
  assert.throws(()=>normalizeBirthday({id:"a",name:"a".repeat(81),day:1,month:12,relation:"other"},"2026-01-01"));
});
test("private dates have a personal label for their owner in the calendar",()=>{
  const events=buildAutomaticCalendarEvents({
    birthdays:[{user_id:"self",birthday:"1999-02-01",birthday_visibility:"private"}],
    children:[{id:"private",birth_day:1,birth_month:2,birth_year:null,visibility:"private"},
      {id:"legacy",birthday:"2020-02-01",visibility:"partner"}]
  },new Date("2026-02-01"),new Date("2026-02-02"));
  assert.deepEqual(events.map(row=>[row.scope,row.visibility]),[
    ["personal","private"],["personal","private"],["couple","partner"]
  ]);
});
test("expanded calendar does not fan out or lose eligibility on an overridden day",()=>{
  const original="2027-01-02T10:00:00.000Z", actual="2027-01-04T21:00:00.000Z";
  const from=new Date("2027-01-01"),to=new Date("2027-01-06");
  const rows=expandCalendarEvents([{id:"a",title:"Ужин",startsAt:original,endsAt:"2027-01-02T11:00:00Z",
    recurrence:{frequency:"daily",interval:1},timeZone:"UTC",overrides:[{occurrenceStart:original,
      override:{startsAt:actual,endsAt:"2027-01-04T22:00:00Z"}}]}],from,to)
    .map(e=>({...e,canRemind:e.occurrenceStart===actual}));
  assert.equal(rows.length,4);
  assert.equal(rows.find(e=>e.canRemind).seriesOccurrenceStart,original);
  assert.deepEqual(expandCalendarEvents(rows,from,to),rows);
});
