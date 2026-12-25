import ICAL from "ical.js";
import { zonedLocalDateTimeToIso, isValidIanaTimeZone } from "./calendar-core.mjs";

function instant(time, zone) {
  const local=time.toString();
  if (time.isDate) return local.slice(0,10)+"T00:00:00.000Z";
  if (time.zone.tzid!=="floating") return time.toJSDate().toISOString();
  const iso=zonedLocalDateTimeToIso(local.slice(0,10),local.slice(11,16),zone);
  if (!iso) throw Error("date");
  return new Date(Date.parse(iso)+time.second*1000).toISOString();
}

export function readCalendar(source,from,to,localZone) {
  if (source.length>2_000_000 || !/^BEGIN:VCALENDAR/im.test(source)) throw Error("file");
  const calendar=new ICAL.Component(ICAL.parse(source.trim()));
  if (calendar.name!=="vcalendar" || calendar.getFirstPropertyValue("method")==="CANCEL") throw Error("file");
  const items=[], seen=new Set(), overrides=new Map();
  let skipped=0, steps=0;
  const rows=calendar.getAllSubcomponents("vevent");
  for (const component of rows) {
    if (!component.hasProperty("recurrence-id")) continue;
    const uid=component.getFirstPropertyValue("uid");
    if (!overrides.has(uid)) overrides.set(uid,[]);
    overrides.get(uid).push(component);
  }
  for (const component of rows) {
    if (component.hasProperty("recurrence-id")) continue;
    const uid=component.getFirstPropertyValue("uid");
    if (!uid || /@only-two\.ru$/iu.test(uid) || component.getFirstPropertyValue("status")==="CANCELLED" ||
        String(component.getFirstPropertyValue("url")||"").startsWith("https://only-two.ru/space?tab=calendar#two-")) {
      skipped++; continue;
    }
    const event=new ICAL.Event(component,{exceptions:overrides.get(uid)??[]});
    const iterator=event.iterator();
    for (let cursor=iterator.next();cursor;cursor=iterator.next()) {
      if (++steps>30000 || items.length>=2000) throw Error("limit");
      if (cursor.toString().slice(0,10)>to.slice(0,10)) break;
      const {item,startDate,endDate}=event.getOccurrenceDetails(cursor);
      if (item.component.getFirstPropertyValue("status")==="CANCELLED") continue;
      const zone=item.component.getFirstProperty("dtstart")?.getParameter("tzid") || startDate.zone.tzid;
      const timeZone=startDate.isDate || zone==="UTC" ? "UTC" : zone==="floating" ? localZone :
        isValidIanaTimeZone(zone) ? zone : startDate.zone.tzid!=="floating" ? "UTC" : null;
      if (!timeZone) { skipped++; continue; }
      const start=instant(startDate,timeZone);
      if (start<from || start>=to) continue;
      const id=event.isRecurring() ? uid+"#"+cursor.toString() : uid;
      if (seen.has(id)) continue;
      seen.add(id);
      let end=instant(endDate,timeZone);
      if(end<=start) end=new Date(Date.parse(start)+(startDate.isDate?86400000:3600000)).toISOString();
      items.push({uid:id,title:(item.summary||"Событие").trim().slice(0,180) || "Событие",
        location:item.location?.slice(0,240)||null,start,end,timeZone,allDay:startDate.isDate});
    }
  }
  return {items:items.sort((a,b)=>a.start.localeCompare(b.start)),skipped};
}
