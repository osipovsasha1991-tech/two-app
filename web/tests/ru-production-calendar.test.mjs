import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { russianCalendarDay } from "../src/lib/ru-production-calendar.mjs";
import { buildAutomaticCalendarEvents } from "../src/lib/calendar-core.mjs";
import { buildNotificationCandidates } from "../src/lib/notification-core.mjs";
import { buildNotificationDeliveryCandidates } from "../src/lib/notification-push-core.mjs";

const holidays = "01-01 01-02 01-03 01-04 01-05 01-06 01-07 01-08 02-23 03-08 05-01 05-09 06-12 11-04".split(" ");
for (const year of [2026,2027]) {
  test("RF five-day week "+year+" has exactly the approved exceptions",()=>{
    const dates={holiday:[],transfer:[],working:[]};
    for(let d=0;d<365;d++){
      const key=new Date(Date.UTC(year,0,1+d)).toISOString().slice(0,10);
      const day=russianCalendarDay(key);
      if(!day)continue;
      dates[day.kind].push(key.slice(5));
      assert.ok(day.label);
      const options={now:new Date(key+"T08:00Z"),settings:{timeZone:"Europe/Moscow",eventsEnabled:true,anniversariesEnabled:true}};
      assert.deepEqual(buildNotificationCandidates(options),[]);
      assert.deepEqual(buildNotificationDeliveryCandidates(options),[]);
    }
    assert.deepEqual(dates.holiday,holidays);
    assert.deepEqual(dates.transfer,year===2026?["01-09","03-09","05-11","12-31"]:["02-22","05-03","05-10","06-14","11-05","12-31"]);
    assert.deepEqual(dates.working,year===2026?[]:["02-20"]);
    assert.equal(russianCalendarDay(year+"-01-07").label,"Рождество Христово");
  });
}

test("year boundary and calendar-only import prevent home, API and worker integration",async()=>{
  assert.equal(russianCalendarDay("2025-12-31"),null);
  assert.equal(russianCalendarDay("2026-12-31").kind,"transfer");
  assert.equal(russianCalendarDay("2027-01-01").kind,"holiday");
  assert.equal(russianCalendarDay("2028-01-01"),null);
  for(const surface of ["home","calendar"])
    assert.deepEqual(buildAutomaticCalendarEvents({},"2026-01-01","2028-01-01",surface),[]);
  const root=new URL("../src/",import.meta.url);
  const imports=[];
  for(const file of await readdir(root,{recursive:true})){
    if(!/\.(?:mjs|tsx?|js)$/.test(file))continue;
    const source=await readFile(new URL(file.replaceAll("\\","/"),root),"utf8");
    if(source.includes("ru-production-calendar.mjs"))imports.push(file.replaceAll("\\","/"));
  }
  assert.deepEqual(imports,["app/space/calendar-view.tsx"]);
});
