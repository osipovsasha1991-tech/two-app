import test from "node:test";
import assert from "node:assert/strict";
import { calendarFile, exportKind, exportTimes, incoming, matchCalendarImports, selectedGroups, defaults } from "../src/lib/apple-calendar.mjs";
import { readCalendar } from "../src/lib/ical-import.mjs";
import ICAL from "ical.js";

const event={scope:"couple",visibility:"partner",category:"other"};
test("Apple projection denies personal, hidden, unknown automatic and unselected finance items",()=>{
  const sources=new Set();
  assert.equal(exportKind(event,sources),"shared");
  for(const patch of [{scope:"personal"},{visibility:"private"},{hidden:true},{automatic:true,id:"auto-date-x"}])
    assert.equal(exportKind({...event,...patch},sources),null);
  for(const kind of ["salary","debt","bills"]){
    assert.equal(exportKind({...event,financeKind:kind},sources),kind);
    assert.ok(!defaults.includes(kind));
  }
  assert.equal(selectedGroups(["shared","personal"]),null);
  assert.equal(selectedGroups(["__proto__"]),null);
});
const date="2027-03-15T00:00:00.000Z";
test("second iPhone reuses an existing shared date without overwriting separate events",()=>{
  const original={id:"one",matchable:true,title:"  Встреча  дома ",day:false,starts:date,ends:null,place:"Москва"};
  const phone={...original,id:"two",title:"встреча дома",ends:"2027-03-15T01:00:00.000Z"};
  const match=(row,options=[original])=>matchCalendarImports([row],options)[0].id;
  assert.equal(match(phone),"one");
  assert.equal(match({...phone,day:true,ends:"2027-03-15T23:59:59.999Z"},[{...original,day:true}]),"one");
  for(const change of [{day:true},{starts:"2027-03-16T00:00:00Z"},{ends:"2027-03-15T02:00:00Z"},
    {place:"Казань"},{title:"Встреча в офисе"}]) assert.equal(match({...phone,...change}),"two");
  assert.equal(match(phone,[{...original,matchable:false}]),"two");
  assert.equal(match(phone,[original,{...original,id:"ambiguous"}]),"two");
  assert.equal(match(phone,[original,{...phone,title:"changed"}]),"two");
  assert.deepEqual(matchCalendarImports([phone,original],[original]).map(row=>row.id),["two","one"]);
});
const item={key:"abc",title:"Встреча; с Анной, "+ "я".repeat(75)+"\r\nBEGIN:VEVENT",allDay:true,start:date,end:"2027-03-16T00:00:00.000Z"};
test("UTF-8 line folding, escaping, stable UID, no return loops",()=>{
  const file=calendarFile([item]);
  assert.ok(file.split("\r\n").every(line=>Buffer.byteLength(line)<=75));
  const events=new ICAL.Component(ICAL.parse(file)).getAllSubcomponents("vevent");
  assert.equal(events.length,1);
  assert.equal(events[0].getFirstPropertyValue("summary"),item.title.replace("\r\n","\n"));
  assert.equal(events[0].getFirstPropertyValue("uid"),"two-abc@only-two.ru");
  assert.equal(readCalendar(file,"2027","2028","UTC").items.length,0);
});
test("all-day inclusive and exclusive ends yield identical dates",()=>{
  for(const occurrenceEnd of ["2027-03-15T23:59:59.999Z",item.end,null]){
    assert.deepEqual(exportTimes({allDay:true,occurrenceStart:date,occurrenceEnd}),{start:date,end:item.end});
  }
  assert.equal(incoming({...item,uid:"x"},"couple").endsAt,"2027-03-15T23:59:59.999Z");
});
test("iPhone all-day events with an inclusive end survive the loss of the time component",()=>{
  const source={...item,uid:"a".repeat(64),timeZone:"UTC",end:date,location:"Кафе"};
  for (const mode of ["couple","private","busy"]) {
    const saved=incoming(source,mode);
    assert.ok(saved);
    assert.equal(saved.allDay,true);
    assert.equal(saved.startsAt,date);
    assert.equal(saved.endsAt,"2027-03-15T23:59:59.999Z");
    assert.equal(saved.location,mode==="busy"?null:"Кафе");
    assert.deepEqual(saved,incoming({...source,end:item.end},mode));
    assert.deepEqual(exportTimes({...saved,occurrenceStart:saved.startsAt,occurrenceEnd:saved.endsAt}),
      {start:date,end:item.end});
  }
  const leap="2028-02-29T00:00:00.000Z";
  assert.equal(incoming({...source,start:leap,end:leap},"couple").endsAt,"2028-02-29T23:59:59.999Z");
  assert.equal(incoming({...source,end:"2027-03-18T00:00:00.000Z"},"couple").endsAt,"2027-03-17T23:59:59.999Z");
  for (const patch of [{allDay:false},{uid:"file"},{timeZone:"Europe/Moscow"},{start:item.end},
    {start:"2027-02-30T00:00:00.000Z",end:"2027-02-30T00:00:00.000Z"},
    {start:"2027-03-15T00:00:00.001Z",end:"2027-03-15T00:00:00.001Z"}]) {
    assert.equal(incoming({...source,...patch},"couple"),null);
  }
});
test("busy mode discards both location and title and rejects inverted dates",()=>{
  const source={...item,uid:"external",location:"Hidden"};
  const result=incoming(source,"busy");
  assert.equal(result.title,"Занято");assert.equal(result.location,null);
  assert.equal(incoming({...source,end:date},"private"),null);
  assert.equal(incoming(source,"unknown"),null);
});
test("iPhone fixed offsets preserve the instant and fit the database time zone constraint",()=>{
  const source={uid:"local",title:"Встреча",start:"2026-12-25T18:00:00.000Z",end:"2026-12-25T19:00:00.000Z",allDay:false};
  for (const [timeZone,local] of [
    ["GMT+0300","21:00"],["GMT-0800","10:00"],["GMT+05:30","23:30"],["GMT-0330","14:30"],
    ["+03:00","21:00"],["GMT+0000","18:00"],["Europe/Moscow","21:00"],
  ]) {
    const saved=incoming({...source,timeZone},"couple");
    assert.ok(saved,timeZone);
    assert.equal(saved.startsAt,source.start);
    assert.equal(saved.endsAt,source.end);
    assert.match(saved.timeZone,/^[A-Za-z0-9._+-]+(?:\/[A-Za-z0-9._+-]+)*$/u);
    const clock=new Intl.DateTimeFormat("en-GB",{timeZone:saved.timeZone,hour:"2-digit",minute:"2-digit"});
    assert.equal(clock.format(new Date(saved.startsAt)),local,timeZone);
  }
  for (const timeZone of ["GMT+2360","GMT+1460","Unknown/City","GMT+03:00\n",42]) {
    assert.equal(incoming({...source,timeZone},"couple"),null);
  }
  assert.equal(incoming({...item,uid:"whole",timeZone:"GMT+0300"},"couple").timeZone,"UTC");
});
test("recurrence, DST, exception and cancellation in an Apple file",()=>{
  const source=["BEGIN:VCALENDAR","VERSION:2.0","BEGIN:VEVENT","UID:x","SUMMARY:Прогулка",
    "DTSTART;TZID=Europe/Berlin:20270320T100000","DTEND;TZID=Europe/Berlin:20270320T110000",
    "RRULE:FREQ=WEEKLY;COUNT=4","EXDATE;TZID=Europe/Berlin:20270327T100000","END:VEVENT",
    "BEGIN:VEVENT","UID:x","RECURRENCE-ID;TZID=Europe/Berlin:20270410T100000",
    "DTSTART;TZID=Europe/Berlin:20270410T100000","STATUS:CANCELLED","END:VEVENT","END:VCALENDAR"].join("\r\n");
  const {items}=readCalendar(source,"2027","2028","UTC");
  assert.deepEqual(items.map(i=>i.start),["2027-03-20T09:00:00.000Z","2027-04-03T08:00:00.000Z"]);
});
