import {expandCalendarEvents, normalizeCalendarEvent} from "./calendar-core.mjs";
import {normalizeCollectionDetails,normalizeSharedEntryDetails} from "./collection-core.mjs";
import {buildExpenseSplits,calculateBalances,budgetUsage,formatMoneyUnits,normalizeCurrency,parseMoneyUnits} from "./finance-core.mjs";
import {photos,albums,attachments,cacheFile,mediaPath,calendar,entries,lists,finance,trips,items,describeRequest,remap,affects,type Space,type Body,type Operation} from "./offline-contract";

type Row=Body & {id:string};
type Ledger=Parameters<typeof calculateBalances>;
type Expense=Ledger[0][number] & Row & {paidOn:string;category:string};
type Settlement=NonNullable<Ledger[1]>[number] & Row & {settledOn:string};
type Budget=Row & {startsOn:string;endsOn:string;amount:string;category?:string;spent:string};
type Data=Record<string,Row[]>;
const parse=(path:string)=>new URL(path,"https://local.invalid");
const units=(value:unknown)=>parseMoneyUnits(String(value))??BigInt(0);
const allFinance=finance+"?period=all";

function payment(space:Space,op:Operation,group:string) {
  const b=op.body;
  const amount=units(b.amount);
  const currency=normalizeCurrency(b.currency);
  if (!currency || amount<=0) throw Error("Проверьте сумму и валюту.");
  const payment={...b,id:op.id,currency,amount:formatMoneyUnits(amount)};
  if (group!=="expenses") return payment;
  type Split=Parameters<typeof buildExpenseSplits>[0];
  const result=buildExpenseSplits({amount:payment.amount,method:b.splitMethod as Split["method"],
    paidBy:String(b.paidBy),members:space.members.map(m=>({id:m.user_id})),distribution:b.distribution as Split["distribution"]});
  if ("error" in result) throw Error(result.error);
  return {...payment,splits:result.splits};
}

export function validate(space:Space,op:Operation) {
  const {group}=describeRequest(op.path,op.method,op.body);
  if (op.method==="DELETE") return;
  const b=op.body;
  if (group==="events") {
    const {error}=normalizeCalendarEvent(b);
    if (error) throw Error(error);
  }
  if (group==="entries" && b.details) {
    const result=b.kind==="collection" ? normalizeCollectionDetails(String(b.collectionCategory),b.details)
      : normalizeSharedEntryDetails(b.kind as "note"|"goal"|"habit",b.details);
    if (result.error) throw Error(result.error);
  }
  if (["expenses","settlements","budgets"].includes(group)) payment(space,op,group);
}

function matches(b:Budget,e?:Expense) {
  return e && e.currency===b.currency && (!b.tripId||b.tripId===e.tripId) &&
    e.paidOn>=b.startsOn && e.paidOn<=b.endsOn &&
    (!b.category||e.category.toLowerCase()===b.category.toLowerCase()) ? units(e.amount) : BigInt(0);
}

function ledger(space:Space,data:Data,params:URLSearchParams,ops:Operation[]) {
  const period=params.get("period")??"month";
  const trip=params.get("tripId");
  const prefix=new Date().toISOString().slice(0,period==="month"?7:period==="year"?4:0);
  const include=(row:Row)=>!trip || trip===row.tripId;
  let expenses=data.expenses as Expense[];
  let settlements=data.settlements as Settlement[];
  let budgets=data.budgets as Budget[];
  const known=new Map((space.pages[allFinance]?.payload.expenses as Expense[]??[]).map(e=>[e.id,e]));
  for (const op of ops) {
    const {resource,group}=describeRequest(op.path,op.method,op.body);
    if (resource!==finance) continue;
    const next=op.method==="DELETE"?null:payment(space,op,group);
    if (group==="expenses") {
      const before=expenses.find(r=>r.id===op.id)??known.get(op.id);
      const after=next as Expense|null;
      expenses=expenses.filter(e=>e.id!==op.id);
      known.delete(op.id);
      if (after) { expenses.unshift(after); known.set(op.id,after); }
      budgets=budgets.map(b=>({...b,spent:formatMoneyUnits(units(b.spent)-matches(b,before)+matches(b,after??undefined))}));
    } else if (group==="budgets") {
      const previous=budgets.find(r=>r.id===op.id);
      budgets=budgets.filter(b=>b.id!==op.id);
      if (next) {
        const budget={...previous,...next} as Budget;
        budget.spent=formatMoneyUnits([...known.values()].reduce((v,e)=>v+matches(budget,e),BigInt(0)));
        budgets.unshift(budget);
      }
    } else {
      settlements=settlements.filter(s=>s.id!==op.id);
      if (next) settlements.unshift(next as Settlement);
    }
  }
  expenses=expenses.filter(e=>include(e)&&e.paidOn.startsWith(prefix)).sort((a,b)=>b.paidOn.localeCompare(a.paidOn));
  settlements=settlements.filter(s=>s.settledOn.startsWith(prefix));
  const totals=new Map<string,bigint>();
  for (const e of expenses) totals.set(e.currency,(totals.get(e.currency)??BigInt(0))+units(e.amount));
  return {...data,period,expenses,settlements,budgets:budgets.filter(include).map(b=>({...b,usage:budgetUsage(b.amount,b.spent)})),
    balances:calculateBalances(expenses,settlements).map(({userId,currency,amount})=>({userId,currency,amount})),
    spending:Array.from(totals,([currency,n])=>({currency,amount:formatMoneyUnits(n)}))};
}

function eventRows(rows:Row[],op:Operation,params:URLSearchParams,actor:string) {
  const del=op.method==="DELETE", b=op.body, query=parse(op.path).searchParams;
  const scope=del?query.get("scope"):b.editScope;
  const anchor=String(del?query.get("occurrenceStart"):b.splitAt);
  const keep=rows.filter(e=>{
    if(e.id!==op.id) return true;
    const start=String(e.seriesOccurrenceStart??e.occurrenceStart);
    return scope==="one"?start!==anchor:scope==="future"&&start<anchor;
  });
  if(del) return keep;
  const {event}=normalizeCalendarEvent(b);
  const next={...event,id:op.id,ownerUserId:actor,scope:b.scope,visibility:b.visibility,
    canEdit:true,canRemind:false,recurrence:scope==="one"?{frequency:"none",interval:1}:event?.recurrence};
  const expanded=expandCalendarEvents([next],params.get("from"),params.get("to"));
  return keep.concat(expanded.map(e=>scope==="one"?{...e,recurrence:event?.recurrence,hasOccurrenceOverride:true,
    seriesOccurrenceStart:anchor,occurrenceId:op.id+":"+anchor}:e));
}

// Show linked records immediately. Their actual calendar IDs are assigned
// inside the domain transaction, so edit them through their source until sync.
function linkedEvents(space:Space,url:URL,data:Data,ops:Operation[]) {
  const paths=[trips,entries+"?kind=collection"];
  const from=url.searchParams.get("from"),to=url.searchParams.get("to");
  for(const path of paths) {
    const changes=ops.filter(op=>affects(calendar,op)&&affects(path,op));
    if(!changes.length) continue;
    const source=project(space,path,ops) as Data;
    for(const op of changes) {
      const {group}=describeRequest(op.path,op.method,op.body);
      if(!["entries","trips","itinerary"].includes(group)) continue;
      const row=source[group]?.find(r=>r.id===op.id);
      const match=(e:Row)=>group==="trips"?e.tripId===op.id:group==="entries"?e.linkedEntryId===op.id:
        e.id===(row?.calendarEventId??op.id)||e.localItemId===op.id;
      if(group==="entries"&&op.body.action==="unlink-calendar") {
        data.events=data.events.map(e=>match(e)?{...e,linkedEntryId:null,linkedEntryTitle:null}:e);
        continue;
      }
      if(!row&&op.method!=="DELETE") continue;
      data.events=data.events.filter(e=>!match(e));
      if(!row) continue;
      const trip=group==="trips",point=group==="itinerary";
      const startsAt=trip?row.startsOn+"T00:00:00Z":point?row.tripDate+"T"+(row.startsAt||"00:00")+"Z":row.calendarEventStartsAt;
      if(!startsAt||!Number.isFinite(Date.parse(String(startsAt)))) continue;
      const duration=point&&row.startsAt?3600000:86400000;
      const endsAt=group==="entries"?null:new Date(Date.parse(trip?row.endsOn+"T00:00:00Z":String(startsAt))+duration).toISOString();
      const event={id:row.calendarEventId??op.id,title:row.title,description:row.description??"",startsAt,endsAt,
        allDay:trip||point&&!row.startsAt,timeZone:row.timeZone??"UTC",scope:"couple",visibility:"partner",
        category:trip?"trip":point?"trip-itinerary":row.collectionCategory,location:row.location,canEdit:false,
        tripId:trip?row.id:point?row.tripId:null,localItemId:row.id,linkedEntryId:group==="entries"?row.id:null,
        linkedEntryTitle:group==="entries"?row.title:null,recurrence:{frequency:"none",interval:1},reminders:[]};
      data.events.push(...expandCalendarEvents([event],from,to));
    }
  }
}

function entryAction(data:Data,row:Row,op:Operation,userId:string) {
  const b=op.body, details={...(row.details as Body)};
  if(b.action==="toggle-habit-completion") {
    const logs=data.habitCompletions??[];
    const rest=logs.filter(l=>l.habitId!==op.id || l.userId!==userId || l.completionDate!==b.completionDate);
    if(rest.length===logs.length) rest.push({id:op.key,habitId:op.id,userId,completionDate:b.completionDate});
    data.habitCompletions=rest;
  }
  if (b.action==="rate-media") {
    const ratings={...(details.ratings as Body)};
    if (b.rating===null) delete ratings[userId]; else ratings[userId]=b.rating;
    details.ratings=ratings;
  }
  if (b.action==="toggle-checklist") {
    const checklist=(details.checklist as Body[]??[]).map((item,i)=>i===b.index?{...item,done:!item.done}:item);
    details.checklist=checklist;
    details.status=checklist.every(item=>item.done)?"done":checklist.some(item=>item.done)?"in_progress":"open";
    row.completedAt=details.status==="done"?op.at:null;
  }
  if (b.action==="unlink-calendar") { row.calendarEventId=null; row.calendarEventStartsAt=null; }
  if (b.action==="schedule-calendar" || b.createCalendarEvent) {
    row.calendarEventId??=op.key;
    row.calendarEventStartsAt=b.startsAt;
  }
  row.details=details;
  row.taskListId=details.taskListId??row.taskListId;
}

function apply(data:Data,url:URL,op:Operation,userId:string) {
  const {resource,group,create,linking}=describeRequest(op.path,op.method,op.body);
  const {pathname,searchParams:params}=url;
  const del=op.method==="DELETE", b=op.body;
  if (resource===calendar && pathname===calendar) {
    data.events=eventRows(data.events,op,params,userId);
    return;
  }
  const tripTask=group==="tasks"&&pathname===entries;
  const entryTask=group==="entries"&&pathname===trips;
  if(!tripTask&&!entryTask&&pathname!==(resource===items?trips:resource)) return;
  const key=tripTask?"entries":entryTask?"tasks":group;
  const rows=data[key];
  if (!rows) return;
  const index=rows.findIndex(r=>r.id===op.id);
  const previous=rows[index];
  if(!previous&&!create&&!linking) return;
  if(entryTask&&!previous&&b.collectionCategory!=="task") return;
  const row:Row={createdAt:op.at,completedAt:null,createdBy:userId,...previous,...b,id:op.id};
  if (group==="tasks") {
    row.kind="collection";row.collectionCategory="task";
    row.details={...(previous?.details as Body),...b};
    if(del) row.tripId=null;
  }
  if (pathname===entries && (params.get("kind")!==row.kind ||
    (params.has("category")&&params.get("category")!==row.collectionCategory))) {
    if (previous) rows.splice(index,1);
    return;
  }
  if (del&&group!=="tasks") {
    if (previous) rows.splice(index,1);
    if (group==="trips") for(const k of ["itinerary","bookings","packing","tasks"]) data[k]=data[k].filter(r=>r.tripId!==op.id);
    return;
  }
  if (b.completed!==undefined) row.completedAt=b.completed?op.at:null;
  if (key==="entries") entryAction(data,row,op,userId);
  if (key==="packing") row.ready??=false;
  if (key==="itinerary") row.completed??=false;
  if (key==="lists") {row.taskCount??=0; row.completedCount??=0;}
  if (key==="trips") {
    if(op.localAlbumId) row.albumId=op.localAlbumId;
    row.status=b.action==="archive"?"archived":b.action==="restore"?"planned":row.status??"planned";
    for(const k of ["itineraryCount","bookingCount","packingCount","taskCount","completedTaskCount"]) row[k]??=0;
  }
  if (previous) rows[index]=row; else rows.unshift(row);
  if (previous&&(b.direction||b.move)) {
    const step=(b.direction??b.move)==="up"?-1:1;
    let other=index+step;
    while(rows[other]&&(rows[other].tripId!==row.tripId||rows[other].tripDate!==row.tripDate||
      rows[other].collectionCategory!==row.collectionCategory)) other+=step;
    if(rows[other]) {
      [row.sortOrder,rows[other].sortOrder]=[rows[other].sortOrder,row.sortOrder];
      [rows[index],rows[other]]=[rows[other],row];
    }
  }
}

function base(space:Space,path:string) {
  const {pathname,searchParams:p}=parse(path);
  const cached=space.pages[path]?.payload;
  if(cached) return cached;
  if(pathname===calendar) {
    const byId=new Map<string,Row>();
    for(const [key,page] of Object.entries(space.pages)) if(key.startsWith(calendar+"?"))
      for(const row of page.payload.events as Row[]) byId.set(String(row.occurrenceId??row.id),row);
    return {events:expandCalendarEvents([...byId.values()],p.get("from"),p.get("to"))};
  }
  if(pathname===entries) {
    const source=space.pages[entries+"?kind="+p.get("kind")]?.payload;
    return {entries:((source?.entries??[]) as Row[]).filter(r=>!p.has("category")||r.collectionCategory===p.get("category")),habitCompletions:source?.habitCompletions??[]};
  }
  if(pathname===lists) return {lists:[]};
  if(pathname===trips) return {trips:[],tasks:[],itinerary:[],bookings:[],packing:[]};
  return space.pages[allFinance]?.payload??{expenses:[],settlements:[],budgets:[],categories:[],
    members:space.members.map(m=>({userId:m.user_id,displayName:m.display_name}))};
}

function gallery(space:Space,url:URL,ops:Operation[],exact:boolean):Body {
  const {pathname,searchParams:params}=url;
  const path=pathname+url.search;
  const page=space.pages[path]?.payload;
  const records=new Map<string,Row>();
  const albumRows=structuredClone(space.pages[albums]?.payload.albums??[]) as Row[];
  const byAlbum=new Map(albumRows.map(a=>[a.id,a]));
  const files=structuredClone(page?.attachments??[]) as Row[];
  if(pathname===attachments) {
    for(const op of ops) {
      if(!affects(path,op)) continue;
      const i=files.findIndex(r=>r.id===op.id);
      if(i>=0) files.splice(i,1);
      if(op.upload) files.push({id:op.id,fileName:op.upload.name,contentType:op.upload.type,
        byteSize:String(op.upload.size),createdAt:op.at});
    }
    return {attachments:files};
  }
  // Online pages retain the server's cursor. Offline searches use all
  // previously opened pages, preferring the newest metadata for each ID.
  for(const [key,p] of Object.entries(space.pages).sort((a,b)=>a[1].saved-b[1].saved)) {
    if(parse(key).pathname!==photos || (exact&&pathname===photos&&key!==path)) continue;
    for(const photo of p.payload.photos as Row[]) records.set(photo.id,structuredClone(photo));
  }
  const link=(row:Row,id:string,add:boolean)=>{
    const ids=new Set(row.albumIds as string[]);
    if(!id||ids.has(id)===add) return;
    if(add) ids.add(id); else ids.delete(id);
    row.albumIds=[...ids];
    if(!add&&row.albumId===id) row.albumId=null;
    const album=byAlbum.get(id);
    if(album) album.photoCount=Math.max(0,Number(album.photoCount)+(add?1:-1));
    row.tripIds=[...ids].map(key=>byAlbum.get(key)?.tripId).filter(Boolean);
  };
  for(const op of ops) {
    const b=op.body, id=op.id,del=op.method==="DELETE";
    const {resource}=describeRequest(op.path,op.method,b);
    if(resource===trips&&op.localAlbumId) {
      byAlbum.set(op.localAlbumId,{...b,id:op.localAlbumId,tripId:id,tripTitle:b.title,
        visibility:"shared",isMine:true,photoCount:0});
    }
    if(resource===albums) {
      if(del) {
        byAlbum.delete(id);
        for(const row of records.values()) link(row,id,false);
      } else {
        const album:Row={photoCount:0,isMine:true,...byAlbum.get(id),...b,id};
        if(b.coverPhotoId!==undefined) album.coverUrl=b.coverPhotoId?photos+"/"+b.coverPhotoId+"?variant=thumbnail":null;
        byAlbum.set(id,album);
      }
    }
    if(resource!==photos) continue;
    if(op.upload) {
      if(params.has("cursor")) continue;
      const row={...b,id,createdAt:op.at,isMine:true,isFavorite:false,sortOrder:0,
        albumIds:[],tripIds:[],calendarLinks:b.calendarEventId?[{eventId:b.calendarEventId,occurrenceStart:b.occurrenceStart}]:[],
        url:photos+"/"+id,thumbnailUrl:photos+"/"+id+"?variant=thumbnail",contentType:op.upload.type};
      if(b.albumId) link(row,String(b.albumId),true);
      records.set(id,row);
      continue;
    }
    const row=records.get(id);
    if(!row) continue;
    if(del||b.action==="visibility") {
      for(const old of row.albumIds as string[]) link(row,old,false);
      for(const album of byAlbum.values()) if(album.coverPhotoId===id) {album.coverPhotoId=null;album.coverUrl=null;}
      if(del) records.delete(id);
      else row.visibility=b.visibility;
    } else if(b.action==="album-link") link(row,String(b.albumId),b.operation==="add");
    else if(b.action==="move") {
      const siblings=[...records.values()].filter(r=>(r.albumIds as string[]).includes(String(b.albumId)))
        .sort((a,b)=>Number(a.albumSortOrder??a.sortOrder)-Number(b.albumSortOrder??b.sortOrder));
      const other=siblings[siblings.indexOf(row)+(b.direction==="up"?-1:1)];
      if(other) [row.albumSortOrder,other.albumSortOrder]=[other.albumSortOrder,row.albumSortOrder];
    } else Object.assign(row,b);
  }
  if(pathname===albums) return {albums:[...byAlbum.values()]};
  const visible=[...records.values()].filter(r=>
    (!params.has("albumId")||(r.albumIds as string[]).includes(params.get("albumId")!)||r.albumId===params.get("albumId"))&&
    (!params.has("scope")||params.get("scope")===r.visibility)&&
    (!params.has("photoId")||params.get("photoId")===r.id)&&
    (!params.has("tripOnly")||(r.tripIds as string[]).length)&&
    (!params.has("favorite")||r.isFavorite));
  return {photos:visible,nextCursor:exact?page?.nextCursor??null:null};
}

export function project(space:Space,path:string,ops=space.pending,exact=false):Body {
  const url=parse(path);
  if([photos,albums,attachments].includes(url.pathname)) return gallery(space,url,ops,exact);
  const data=structuredClone(base(space,path)) as Data;
  if(url.pathname===finance) return ledger(space,data,url.searchParams,ops);
  for(const op of ops) apply(data,url,op,space.scope.split(":")[0]);
  if(url.pathname===calendar) linkedEvents(space,url,data,ops);
  if(url.pathname===lists && ops.length) {
    // Apply deltas to server counts. A task feed may be paginated.
    const tasks=entries+"?kind=collection&category=task";
    const before=base(space,tasks).entries as Row[];
    const after=project(space,tasks,ops).entries as Row[];
    for(const list of data.lists) {
      const count=(rows:Row[],done=false)=>rows.filter(r=>r.taskListId===list.id&&
        (!done||r.completedAt||(r.details as Body)?.status==="done")).length;
      list.taskCount=Number(list.taskCount)+count(after)-count(before);
      list.completedCount=Number(list.completedCount)+count(after,true)-count(before,true);
    }
  }
  if(url.pathname===trips) for(const trip of data.trips) {
    const count=(key:string)=>data[key].filter(r=>r.tripId===trip.id).length;
    Object.assign(trip,{itineraryCount:count("itinerary"),bookingCount:count("bookings"),packingCount:count("packing"),
      taskCount:count("tasks"),completedTaskCount:data.tasks.filter(t=>t.tripId===trip.id&&t.completedAt).length});
  }
  return data;
}

export function acknowledge(space:Space,op:Operation,id:string,version?:string,albumId?:string):Space {
  const saved=remap(op,op.id,id);
  if(albumId) saved.localAlbumId=albumId;
  const pages={...space.pages};
  const now=Date.now();
  for(const [path,page] of Object.entries(space.pages)) {
    const url=parse(path);
    for(const key of ["tripId","albumId","bookingId"]) {
      if(url.searchParams.get(key)===op.id) url.searchParams.set(key,id);
      if(albumId&&url.searchParams.get(key)===op.localAlbumId) url.searchParams.set(key,albumId);
    }
    if(url.pathname+url.search===path&&!affects(path,op)) continue;
    const versions={...page.versions};
    const payload=project(space,path,[saved],true);
    if(version && (versions[id]||Object.values(payload).some(a=>Array.isArray(a)&&a.some(r=>r.id===id)))) versions[id]=version;
    if(!version) delete versions[id];
    delete pages[path];
    pages[url.pathname+url.search]={payload,versions,saved:Math.min(page.saved,now-900000)};
  }
  const pending=space.pending.filter(p=>p.key!==op.key).map(p=>{
    let next=remap(p,op.id,id);
    if(op.localAlbumId&&albumId) next=remap(next,op.localAlbumId,albumId);
    return next.id===id?{...next,version}:next;
  });
  const aliases=op.id===id?{...space.aliases}:{...space.aliases,[op.id]:id};
  if(op.localAlbumId&&albumId) aliases[op.localAlbumId]=albumId;
  if(op.upload) {
    const {slot,size,type}=op.upload;
    space=cacheFile(space,mediaPath(saved),{slot,size,type,saved:Date.now(),source:type!=="application/pdf"});
  }
  if(op.method==="DELETE") {
    const {group}=describeRequest(op.path,op.method,op.body);
    if(group==="photos"||group==="attachments") space=cacheFile(space,mediaPath(saved));
  }
  return {...space,pages,pending,aliases,revision:(space.revision??0)+1};
}
