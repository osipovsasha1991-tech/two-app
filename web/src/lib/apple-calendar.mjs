import { getCalendarEventDayRange, normalizeCalendarEvent } from "./calendar-core.mjs";

export const groups = {
  shared:"Совместные события", trip:"Путешествия", birthday:"Дни рождения",
  vehicle:"Автомобиль", salary:"Зарплата", debt:"Долги", bills:"Обязательные расходы"
};
export const defaults = ["shared","trip","birthday","vehicle"];
export const financial = kind => ["salary","debt","bills"].includes(kind);
export function selectedGroups(value) {
  return Array.isArray(value) && value.length && value.length <= Object.keys(groups).length &&
    value.every(key=>typeof key==="string" && Object.hasOwn(groups,key)) ? [...new Set(value)] : null;
}

export function exportKind(event, sharedSources) {
  if (event.scope!=="couple" || event.visibility!=="partner" || event.advance || event.hidden) return null;
  if (event.automatic) {
    if (event.vehicleId && event.category==="vehicle") return "vehicle";
    const source=/^auto-(?:date|birthday)-[0-9a-f-]{36}/u.exec(event.id)?.[0];
    if (!source || !sharedSources.has(source)) return null;
  }
  if (event.financeKind) return financial(event.financeKind) ? event.financeKind : null;
  if (event.tripId || event.category==="trip") return "trip";
  return event.category==="birthday" ? "birthday" : "shared";
}

export function exportTimes(event) {
  const start = event.occurrenceStart;
  if (!event.allDay) return {start, end:event.occurrenceEnd && event.occurrenceEnd>start ?
    event.occurrenceEnd : new Date(Date.parse(start)+3600000).toISOString()};
  const range = getCalendarEventDayRange(event);
  return {start:range.startDate+"T00:00:00.000Z",
    end:new Date(Date.parse(range.endDate+"T00:00:00Z")+86400000).toISOString()};
}

// EventKit IDs can differ on two local devices. A match is only a fallback
// for an unambiguous shared event in the same pair, never for a busy block.
export function matchCalendarImports(rows, existing) {
  const normalize = value => (value ?? "").normalize("NFC").trim().replace(/\s+/gu," ").toLowerCase();
  function key(row) {
    const start = new Date(row.starts).toISOString();
    const end = row.ends ? new Date(row.ends).toISOString() : null;
    const times = exportTimes({occurrenceStart:start,occurrenceEnd:end,allDay:row.day});
    return JSON.stringify([normalize(row.title),row.day,times.start,times.end]);
  }
  const byID = new Set(existing.map(row=>row.id));
  const candidates = new Map();
  for (const row of existing) {
    if (!row.matchable) continue;
    const signature = key(row);
    candidates.set(signature,candidates.has(signature) ? null : row);
  }
  const used = new Set(rows.filter(row=>byID.has(row.id)).map(row=>row.id));
  return rows.map(row=>{
    if (byID.has(row.id)) return row;
    const other = candidates.get(key(row));
    if (!other || used.has(other.id) ||
        (normalize(row.place) && normalize(other.place) && normalize(row.place)!==normalize(other.place))) return row;
    used.add(other.id);
    return {...row,id:other.id};
  });
}

function escapeText(value) {
  return String(value).replaceAll("\\","\\\\").replace(/\r\n?|\n/gu,"\\n").replace(/[,;]/gu,"\\$&");
}
function fold(line) {
  let out="", bytes=0;
  const encoder=new TextEncoder();
  for (const char of line) {
    const size=encoder.encode(char).length;
    if (bytes+size>75) { out+="\r\n "; bytes=1; }
    out+=char;
    bytes+=size;
  }
  return out;
}
const stamp = value => value.replace(/[-:]/gu,"").replace(/\.\d{3}Z$/u,"Z");
export function calendarFile(items, now=new Date()) {
  const lines=["BEGIN:VCALENDAR","VERSION:2.0","PRODID:-//Only TWO//Shared Calendar//RU",
    "CALSCALE:GREGORIAN","X-WR-CALNAME:TWO · Общий","X-APPLE-CALENDAR-COLOR:#24513D"];
  for (const item of items) {
    const date = value => item.allDay ? ";VALUE=DATE:"+stamp(value.slice(0,10)) : ":"+stamp(value);
    lines.push("BEGIN:VEVENT","UID:two-"+item.key+"@only-two.ru","DTSTAMP:"+stamp(now.toISOString()),
      "DTSTART"+date(item.start),"DTEND"+date(item.end),"SUMMARY:"+escapeText(item.title));
    if(item.location) lines.push("LOCATION:"+escapeText(item.location));
    lines.push("END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return lines.map(fold).join("\r\n")+"\r\n";
}

// Foundation emits fixed offsets as GMT+0300. The dates already contain UTC
// instants, so only normalize the zone metadata, never shift the dates again.
function appleTimeZone(zone) {
  if (typeof zone !== "string") return zone;
  const offset = /^(?:GMT|UTC)?([+-])(\d{2}):?([0-5]\d)$/u.exec(zone);
  if (!offset) return zone;
  const [, sign, hours, minutes] = offset;
  if (minutes === "00") {
    if (hours === "00") return "UTC";
    // IANA Etc/GMT names use the opposite sign to ISO 8601.
    if (Number(hours) <= (sign === "+" ? 14 : 12)) return "Etc/GMT" + (sign === "+" ? "-" : "+") + Number(hours);
  }
  // Intl accepts compact offsets. The database constraint forbids colons.
  return sign + hours + minutes;
}

export function incoming(item, mode) {
  if (!item || typeof item.uid!=="string" || !item.uid.trim() || item.uid.length>512 ||
      /[\r\n\0]/u.test(item.uid) || /@only-two\.ru$/iu.test(item.uid) ||
      !["private","couple","busy"].includes(mode) || typeof item.allDay!=="boolean") return null;
  const {start,end,allDay}=item;
  if (![start,end].every(s=>typeof s==="string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/u.test(s)
    && Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0,19)===s.slice(0,19) &&
    (!allDay || s.slice(11,19)==="00:00:00"))) return null;
  // iOS builds 13–14 drop the time from EventKit's inclusive 23:59:59 end.
  // Only repair the native single-day form. ICS and newer clients use an exclusive end.
  const legacyDay=allDay && start===end && start.endsWith("T00:00:00.000Z") &&
    item.timeZone==="UTC" && /^[a-f0-9]{64}$/u.test(item.uid);
  const endMs=Date.parse(end)+(legacyDay ? 86400000 : 0);
  if (Date.parse(start)>=endMs) return null;
  const {event}=normalizeCalendarEvent({
    title:mode==="busy"?"Занято":item.title,location:mode==="busy"?null:item.location,
    startsAt:start, endsAt:allDay ? new Date(endMs-1).toISOString() : end,
    timeZone:allDay?"UTC":appleTimeZone(item.timeZone||"UTC"), allDay,category:"other"
  });
  return event ?? null;
}
