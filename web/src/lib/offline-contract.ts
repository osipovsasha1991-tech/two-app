export const calendar = "/api/calendar/events";
export const entries = "/api/couples/entries";
export const lists = "/api/couples/task-lists";
export const trips = "/api/couples/trips";
export const items = trips+"/items";
export const finance = "/api/couples/finance";
export const mediaCheck="/api/offline/media";
export const photos="/api/couples/photos";
export const albums="/api/couples/albums";
export const attachments=trips+"/attachments";
export const filesFor=(bookingId:string)=>attachments+"?bookingId="+encodeURIComponent(bookingId);
export const resources = [calendar,entries,lists,trips,items,finance,photos,albums,attachments];
export type MediaFile={slot:string;size:number;type:string;saved:number;source?:boolean};
export type Member = {user_id:string; display_name:string|null};
export type Body = Record<string,unknown>;
export type Method = "POST" | "PATCH" | "DELETE";
export type Operation = {
  key:string; path:string; method:Method; body:Body; id:string; version?:string;
  at:string; label:string; error?:string; conflict?:string;
  upload?:MediaFile & {name:string;attempted?:boolean};
  localAlbumId?:string;
};
export type Page = {payload:Body; versions:Record<string,string>; saved:number};
export type Space = {
  scope:string; membership:string; members:Member[];
  pages:Record<string,Page>; pending:Operation[]; aliases:Record<string,string>; revision?:number;
  social?:Record<string,{saved:number;data:Body}>;
  media?:Record<string,MediaFile>;
  filesEnabled?:boolean;chatEnabled?:boolean;
};

export function describeRequest(path:string, method:string, body:Body) {
  const url = new URL(path,"https://local.invalid");
  const resource=url.pathname;
  const params=url.searchParams;
  const read=(key:string)=>String(method==="DELETE" ? params.get(key)??"" : body[key]??"");
  const kind=read("kind");
  const type=read("type");
  const linking=resource===items && type==="task" && method==="POST" && body.mode!=="create";
  const create=method==="POST" && !linking;
  const id=linking ? read("taskId") : read("id");
  let group="";
  if (resource===entries) group="entries";
  if (resource===calendar) group="events";
  if (resource===lists) group="lists";
  if (resource===trips) group="trips";
  if (resource===photos) group="photos";
  if (resource===albums) group="albums";
  if (resource===attachments) group="attachments";
  if (resource===items) group=({task:"tasks",packing:"packing",itinerary:"itinerary",booking:"bookings"} as Record<string,string>)[type];
  if (resource===finance) group=({expense:"expenses",settlement:"settlements",budget:"budgets"} as Record<string,string>)[kind];
  return {resource,params,kind,type,group,create,id,linking};
}

export function calendarPath(month=new Date()) {
  const from = new Date(month.getFullYear(),month.getMonth()-1,1);
  const to = new Date(month.getFullYear(),month.getMonth()+7,1);
  return calendar+"?from="+encodeURIComponent(from.toISOString())+"&to="+encodeURIComponent(to.toISOString());
}

// A response lost after COMMIT can already contain the optimistic create.
// Refresh unrelated views while waiting for the receipt or a conflict choice.
export function affects(path:string,op:Operation) {
  const {resource,group,kind}=describeRequest(op.path,op.method,op.body);
  const view=new URL(path,"https://local.invalid");
  if(view.pathname===photos||view.pathname===albums) return resource===albums||resource===photos||resource===trips;
  if(view.pathname===attachments) return view.searchParams.get("bookingId")===
    (resource===attachments?new URL(op.path,view).searchParams.get("bookingId"):op.id);
  if(view.pathname===entries) {
    const filter=view.searchParams.get("kind");
    if(group==="tasks") return filter==="collection";
    return resource===entries && (!kind||filter===kind);
  }
  if(view.pathname===trips) return resource===trips||resource===items||group==="entries"&&(!kind||kind==="collection");
  if(view.pathname===calendar) return resource===calendar||resource===trips||group==="itinerary"||
    !!op.body.createCalendarEvent||op.body.action==="schedule-calendar"||op.body.action==="unlink-calendar";
  if(view.pathname===lists) return resource===lists||group==="tasks"||group==="entries"&&(!kind||kind==="collection");
  return view.pathname===resource;
}

export function references(operation:Operation) {
  const {body,path,id}=operation;
  const params=new URL(path,"https://local.invalid").searchParams;
  const details=body.details as Body | undefined;
  return [id,body.tripId,body.taskId,body.placeEntryId,details?.taskListId,params.get("tripId"),
    ...(path==="/api/circles"?[body.room,body.target,body.album,body.list,...(Array.isArray(body.photos)?body.photos:[])]:[]),
    body.albumId,body.calendarEventId,body.entryId,body.coverPhotoId,params.get("bookingId")];
}

// Remap identifiers only. A title, booking reference or note can also look like a UUID.
export function remap(operation:Operation, from:string, to:string):Operation {
  const url=new URL(operation.path,"https://local.invalid");
  const body={...operation.body};
  for (const key of ["id","tripId","taskId","placeEntryId","bookingId","albumId","entryId","calendarEventId","coverPhotoId"]) {
    if (body[key]===from) body[key]=to;
    if (url.searchParams.get(key)===from) url.searchParams.set(key,to);
  }
  if(operation.path==="/api/circles"){
    for(const field of ["room","target","album","list"])if(body[field]===from)body[field]=to;
    if(Array.isArray(body.photos))body.photos=body.photos.map(id=>id===from?to:id);
  }
  const details=body.details as Body | undefined;
  if (details?.taskListId===from) body.details={...details,taskListId:to};
  return {...operation,body,path:url.pathname+url.search,id:operation.id===from?to:operation.id};
}

export function mediaPath(op:Operation) {
  return (op.path.split("?")[0]===photos?photos:attachments)+"/"+op.id;
}

// Only confirmed downloads count towards this cache. Pending bodies live in
// the encrypted outbox and can never be evicted to make room for a preview.
export function cacheFile(space:Space,path:string,file?:MediaFile):Space {
  const media={...space.media};
  if(file) media[path]=file;
  else {
    delete media[path];
    delete media[path+"?variant=thumbnail"];
  }
  let total=0;
  for(const [url,item] of Object.entries(media).sort((a,b)=>b[1].saved-a[1].saved)) {
    if(total+item.size>128*1024*1024) delete media[url];
    else total+=item.size;
  }
  return {...space,media};
}

export function discard(space:Space,key:string) {
  const remove=new Set<string>();
  const pending=space.pending.filter(op=>{
    if(op.key!==key&&!references(op).some(r=>remove.has(String(r)))) return true;
    remove.add(op.id);
    if(op.localAlbumId) remove.add(op.localAlbumId);
    return false;
  });
  return {...space,pending};
}

// Revalidate cached rows as well as downloaded bytes. An old album or search
// page must not resurrect a photo that was made private by the other member.
export function mediaIds(space:Space) {
  const ids=new Set<string>();
  for(const path of Object.keys(space.media??{})) if(!path.startsWith("/api/circles?image="))ids.add(path.split("?")[0].split("/").at(-1)!);
  for(const page of Object.values(space.pages)) {
    for(const rows of [page.payload.photos,page.payload.attachments])
      if(Array.isArray(rows)) for(const row of rows) ids.add(row.id);
  }
  return [...ids];
}

export function forgetMedia(space:Space,ids:Set<string>):Space {
  const media={...space.media};
  for(const id of ids) {
    delete media[photos+"/"+id];
    delete media[photos+"/"+id+"?variant=thumbnail"];
    delete media[attachments+"/"+id];
  }
  const pages={...space.pages};
  for(const [path,page] of Object.entries(pages)) {
    const payload={...page.payload},versions={...page.versions};
    for(const key of ["photos","attachments"]) {
      const rows=payload[key];
      if(Array.isArray(rows)) payload[key]=rows.filter(item=>!ids.has(item.id));
    }
    const covers=payload.albums;
    if(Array.isArray(covers)) payload.albums=covers.map(a=>{
      const preview = typeof a.coverUrl==="string" ? a.coverUrl.split("?")[0].split("/").pop() : undefined;
      return ids.has(a.coverPhotoId) || (preview && ids.has(preview)) ? {...a,coverPhotoId:null,coverUrl:null} : a;
    });
    for(const id of ids) delete versions[id];
    pages[path]={...page,payload,versions};
  }
  return {...space,media,pages,revision:(space.revision??0)+1};
}
