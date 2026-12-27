import { calendarCategoryLabel, calendarTimeZoneLabel, expandCalendarEvents } from "../calendar-core.mjs";
import {effectiveTripStatus} from "../trip-date-core.mjs";
import { formatCurrencyAmount } from "../finance-core.mjs";

export const labels = {
  event:"Событие календаря", task:"Задача", wish:"Желание", trip:"Путешествие",
  photo:"Фотография", album:"Альбом", place:"Место", recipe:"Рецепт",
  shopping:"Список покупок", expense:"Расход", goal:"Цель", habit:"Привычка",
  note:"Заметка", link:"Ссылка", media:"Книга или фильм", collection:"Коллекция"
};
const prefix="\0two:card:";
export function reference(value) {
  if(!value || typeof value!=="object" || Array.isArray(value) || value.v!==1 ||
    typeof value.type!=="string" || !Object.hasOwn(labels,value.type) ||
    typeof value.id!=="string" || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value.id) ||
    Object.keys(value).some(k=>!["v","type","id","anchor"].includes(k))) return null;
  const {type,id,anchor}=value;
  if(anchor!==undefined && (type!=="event" || typeof anchor!=="string" ||
    !Number.isFinite(Date.parse(anchor)) || new Date(anchor).toISOString()!==anchor))return null;
  return {v:1,type,id,...(anchor?{anchor}:{})};
}
export function encodeCard(ref,text){
  return prefix+JSON.stringify({ref,text});
}
export function unpack(raw) {
  if(!raw.startsWith(prefix))return {text:raw==="\0"?"":raw};
  try{
    const {ref,text}=JSON.parse(raw.slice(prefix.length));
    const card=reference(ref);
    if(card && typeof text==="string")return {card,text};
  }catch{}
  return {text:"Объект больше недоступен"};
}
export function safeLink(raw){
  try{
    const url=new URL(raw);
    if(url.protocol==="https:"&&!url.username&&!url.password)return url.href;
  }catch{}
}
const day=s=>s?String(s).slice(0,10).split("-").reverse().join("."):"";
const join=(...items)=>items.filter(Boolean).join(" · ");
const state={planned:"Запланировано",completed:"Завершено",archived:"В архиве",want:"В планах",received:"Исполнено",watching:"В процессе",watched:"Завершено",made:"Приготовили",visited:"Посетили"};
export function present(row,ref,now=Date.now()){
  if(!row||row.id!==ref.id||row.type!==ref.type)return null;
  const d=row.details??{};
  let title=row.title,info="",date,done=false,url;
  const image=row.image?"/api/couples/photos/"+row.image+(row.thumb?"?variant=thumbnail":""):undefined;
  switch(ref.type){
    case "event":{
      const repeat=row.recurrence?.frequency && row.recurrence.frequency!=="none";
      // pg supplies Date objects. Date.parse(Date) drops the milliseconds, missing
      // the entire two-millisecond lookup window for otherwise valid shared events.
      const base=new Date(row.startsAt).getTime();
      if(!Number.isFinite(base))return null;
      if(!repeat && ref.anchor && base!==Date.parse(ref.anchor))return null;
      const moved=row.overrides?.find(o=>o.occurrenceStart===ref.anchor)?.override.startsAt;
      const start=ref.anchor?Date.parse(moved||ref.anchor)-1:repeat?Math.max(base-1,now-1):base-1;
      const end=ref.anchor?start+2:repeat?start+370*86400000:start+2;
      const events=expandCalendarEvents([row],new Date(start),new Date(end),ref.anchor?500:1);
      const event=ref.anchor?events.find(e=>(e.seriesOccurrenceStart??e.occurrenceStart)===ref.anchor):
        events.sort((a,b)=>a.occurrenceStart.localeCompare(b.occurrenceStart))[0];
      if(!event)return null;
      if(repeat)ref={...ref,anchor:event.seriesOccurrenceStart};
      date=event.occurrenceStart;
      title=event.title;
      const zone=event.allDay?"UTC":event.timeZone||"UTC";
      const fmt=s=>new Date(s).toLocaleString("ru-RU",{timeZone:zone,dateStyle:"short",...(event.allDay?{}:{timeStyle:"short"})});
      const finish=event.occurrenceEnd;
      const status=Date.parse(date)>now?"Предстоит":Date.parse(finish||date)<=now?"Завершено":"Сейчас";
      const finishText=finish&&!event.allDay?fmt(finish):"";
      const until=finishText&&finishText.split(",")[0]===fmt(date).split(",")[0]?finishText.split(", ").at(-1):finishText;
      info=join(fmt(date)+(until?" — "+until:""),event.allDay?"Весь день":calendarTimeZoneLabel(zone,new Date(date)),
        event.location,calendarCategoryLabel(event.category),status);
      break;
    }
    case "task":
      done=!!row.completed_at||d.status==="done";
      info=join(day(d.dueDate)||"Без срока",row.assignee||"Вместе",
        d.priority==="high"?"Высокий приоритет":d.priority==="low"?"Низкий приоритет":"Обычный приоритет",
        done?"Выполнено":d.status==="in_progress"?"В работе":"Открыта");break;
    case "wish":info=join(row.price!=null&&formatCurrencyAmount(row.price,row.currency),state[row.status]);break;
    case "trip":info=join(row.country,row.cities?.join(", "),day(row.start)+" — "+day(row.finish),state[effectiveTripStatus({endsOn:row.finish,status:row.status},new Date(now).toISOString().slice(0,10))]);break;
    case "photo":case "album":info=join(day(row.start),day(row.finish));break;
    case "place":info=join(d.placeCategory,d.address,state[d.status]);url=safeLink(row.url);break;
    case "recipe":info=join(d.prepMinutes&&d.prepMinutes+" мин",d.servings&&"Порций: "+d.servings,state[d.status]);break;
    case "shopping":info="Куплено "+row.bought+" из "+row.total;break;
    case "expense":info=join(formatCurrencyAmount(row.amount,row.currency),day(row.start),"Долей: "+row.shares);break;
    case "goal":info=join(d.progress!=null?d.progress+"%":row.completed_at?"Выполнено":"В работе",day(d.dueDate));break;
    case "habit":info="Отметок: "+row.marks;break;
    case "note":info=Array.from(row.body||"").slice(0,110).join("");break;
    case "link":url=safeLink(row.url);if(!url)return null;info=join(d.linkCategory,url);break;
    case "media":info=state[d.mediaStatus]||"В коллекции";break;
    case "collection":info=d.customCategory||"Общая коллекция";break;
    default:return null;
  }
  return {ref,title:title||labels[ref.type],info,date,done,url,image:row.wish_image?"/api/profile/wishlist/image?itemId="+row.id:image};
}
