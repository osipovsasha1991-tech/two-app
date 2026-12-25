import { readCalendar } from "../../lib/ical-import.mjs";
self.onmessage = ({data})=>{
  try {
    self.postMessage(readCalendar(data.source,data.from,data.to,data.zone));
  } catch {
    self.postMessage({error:"Не удалось разобрать файл. Проверьте формат .ics или выберите меньший период."});
  }
};
