import {ackSocial,canShow,circles,contacts,enqueueSocial,isSocial,rememberSocial,roomKey,socialView,sources} from "@/lib/social-offline";
import {ChatOutbox} from "./chat-outbox";
import type {ChatSnapshot} from "@/lib/messaging/offline";
import {
  calendar, calendarPath, entries, lists, trips, finance, resources, describeRequest,
  photos, albums, attachments, mediaCheck, mediaIds, forgetMedia, cacheFile, discard, mediaPath, remap, references, affects, type Body, type Space, type Operation, type Method, type Page
} from "@/lib/offline-contract";
import {acknowledge,project,validate} from "@/lib/offline-view";
import {imageContentType} from "@/lib/image-upload-client.mjs";
import {transfer,type TransferProgress} from "./offline-transfer";
import {chatStorage,readFileBlob,sealFile,type PreparedFile,requireSelected,selectedShopping,selectorFor,spaceStorage,shoppingStorage} from "./shopping-storage";

const endpoint="/api/offline";
const closed="Сеанс или состав пары изменился. Откройте TWO заново.";
const unavailable="Не удалось сохранить изменения на устройстве. Проверьте свободное место.";
const response=(body:Body,status=200)=>Response.json(body,{status});
const fail=(error:string,status=400)=>response({error},status);
const labels:Record<string,string>={photos:"Фото",albums:"Альбом",attachments:"Вложение",events:"Календарь",entries:"Коллекция",lists:"Задачи",
  expenses:"Расход",budgets:"Бюджет",settlements:"Расчёт",trips:"Поездка",
  tasks:"Задача",itinerary:"Маршрут",bookings:"Бронь",packing:"Вещи"};

export type OfflineState={
  socialPending?:boolean;chat?:ChatSnapshot;chatLoading?:boolean;
  scope?:string;members:Space["members"];pending:number;problem?:Operation;
  filesEnabled?:boolean;mediaRevision:number;progress?:TransferProgress;uploads:string[];
  message?:string;disconnected:boolean;locked:boolean;
};

async function server(path:string,headers:Record<string,string>,operation?:Operation) {
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),operation?12000:6000);
  try {
    const reply=await fetch(endpoint+path,{cache:"no-store",headers,signal:controller.signal,
      ...(operation?{method:"POST",body:JSON.stringify(operation)}:{})});
    if (reply.status>=500 || reply.status===429 || reply.status===408) throw Error("retry");
    const body=await reply.json();
    return {body,status:reply.status,ok:reply.ok};
  } finally {clearTimeout(timer);}
}

function resolveIds(space:Space,op:Operation) {
  for (const id of references(op)) if(typeof id==="string"&&space.aliases[id]) op=remap(op,id,space.aliases[id]);
  return op;
}

function localResult(space:Space,op:Operation):Body {
  const row={...op.body,id:op.id};
  const result:Body={success:true,id:op.id,photo:row,album:row,trip:row,item:row,entry:row,list:row,event:row,task:row};
  if(op.body.action==="transfer-ingredients") result.queued=true;
  if(op.body.action==="toggle-habit-completion") {
    const logs=project(space,entries+"?kind=habit").habitCompletions as Body[];
    result.completed=logs.some(r=>r.habitId===op.id&&r.completionDate===op.body.completionDate&&r.userId===space.scope.split(":")[0]);
  }
  return result;
}

export class OfflineClient {
  chat?:ChatOutbox;
  private selector="";
  private controller=new AbortController();
  private mediaRevision=0;
  private progressValue?:TransferProgress;
  private space?:Space;
  private ready?:Promise<void>;
  private stopped=false;
  private locked=false;
  private disconnected=false;
  private message?:string;
  private timer?:number;
  private delay=2000;
  private fileRetries=new Map<string,{delay:number;timer?:number}>();
  private channel?:BroadcastChannel;
  private publish?:(state:OfflineState)=>void;
  private refresh?:()=>void;
  private reads=new Map<string,Promise<Response>>();
  constructor(private account?:string,private resumeOnly=false) {}

  private render() {
    if(this.stopped) return;
    const space=this.locked?undefined:this.space;
    this.publish?.({socialPending:space?.pending.some(p=>isSocial(p.path)),chatLoading:space?.chatEnabled&&!this.chat?.snapshot&&!this.message,
      chat:space?this.chat?.snapshot:undefined,mediaRevision:this.mediaRevision,filesEnabled:!!space?.filesEnabled,progress:space?this.progressValue:undefined,
      uploads:space?.pending.filter(p=>p.upload).map(p=>p.id)??[],scope:space?.scope,members:space?.members??[],pending:space?.pending.length??0,
      problem:space?.pending.find(o=>o.error),disconnected:this.disconnected,message:this.message,locked:this.locked});
  }
  private lock=()=>{
    this.locked=true;
    this.chat?.stop();
    this.chat=undefined;
    this.controller.abort();
    this.clearFileRetries();
    clearTimeout(this.timer);
    this.space=undefined;
    this.message=closed;
    this.render();
  };
  private check() {
    if(this.stopped||this.locked||!this.space) throw Error(closed);
    requireSelected(this.selector);
    return this.space;
  }
  private async update(change?:(space:Space)=>Space,write?:PreparedFile) {
    const current=this.check();
    const next=await spaceStorage(this.selector,old=>{
      if(!old||old.membership!==current.membership||old.scope!==current.scope) throw Error(closed);
      return change?change(old):old;
    },write);
    this.check();
    this.space=next;
    this.render();
    return next!;
  }
  private headers() {
    const s=this.check();
    return {"Content-Type":"application/json","X-Two-Scope":s.scope,"X-Two-Membership":s.membership};
  }
  private retry=()=>{
    if(this.stopped||this.locked) return;
    this.disconnected=true;
    this.render();
    clearTimeout(this.timer);
    this.timer=window.setTimeout(this.wake,this.delay);
    this.delay=Math.min(60000,this.delay*2);
  };
  private connected() {
    this.disconnected=false;
    this.delay=2000;
    this.message=undefined;
    this.render();
  }
  async chatFor(account:string) {
    await this.init();
    if(this.locked||this.stopped||this.space&&this.space.scope.split(":")[0]!==account)throw Error(closed);
    return this.chat;
  }

  private init() {
    return this.ready??=this.open().then(async()=>{
      if(this.stopped||this.locked)return;
      const space=this.space;
      if(this.chat&&(this.chat.membership!==space?.membership||!space?.chatEnabled)) {
        this.chat.stop();this.chat=undefined;
      }
      if(!space?.chatEnabled||this.chat)return;
      this.chat=new ChatOutbox(this.selector,space.scope,space.membership,()=>this.render(),this.lock,this.failure,()=>!this.disconnected,this.wake);
      try{await this.chat.start();}catch{
        this.chat?.stop();this.chat=undefined;
        if(!this.stopped)this.failure();
      }
    }).catch(()=>{
      if(this.selector&&this.selector!==selectedShopping()) return this.lock();
      this.message="Хранилище устройства недоступно. Для сохранения нужен интернет.";
      this.space=undefined;
      this.render();
    });
  }
  private async open() {
    if(!navigator.locks || !crypto.subtle || !("indexedDB" in window)) {
      this.message="В этом браузере изменения доступны только с интернетом.";
      this.render();
      return;
    }
    const selector=selectedShopping();
    if(selector&&(!this.account||selector===await selectorFor(this.account))) {
      this.selector=selector;
      this.space=await spaceStorage(selector);
      if(this.space && (await selectorFor(this.space.scope)!==selector || selectedShopping()!==selector)) return this.lock();
    }
    if(this.stopped||this.locked||(!this.account&&!this.space)) return;
    let result;
    // WebKit can report no Internet on networks where TWO is reachable.
    // Probe the scoped service before resuming the queue.
    try { result=await server("",{}); }
    catch { this.retry(); return; }
    if(this.stopped||this.locked) return;
    const {scope,membership,members,supported,filesEnabled,chatEnabled}=result.body;
    if(result.status===401||result.status===403) {
      if(this.selector===selectedShopping()) document.cookie="two_shopping=; Max-Age=0; Path=/";
      return this.lock();
    }
    if(!supported) {
      this.disconnected=false;
      if(this.space?.pending.length) { this.message="Сервер пока не готов к синхронизации."; this.retry(); }
      else { this.space=undefined; this.message=supported===false?"Для этих разделов пока нужен интернет.":undefined; this.render(); }
      return;
    }
    if(scope!==(this.account??this.space?.scope)) return this.lock();
    this.selector=await selectorFor(scope);
    const chat=await chatStorage(this.selector);
    this.space=await spaceStorage(this.selector,old=>{
      if(old && old.membership===membership) return {...old,members,filesEnabled,chatEnabled};
      if(old&&(old.pending.length||chat?.pending.length&&chat.membership!==membership))return old;
      return {scope,membership,members,filesEnabled,chatEnabled,pages:{},pending:[],aliases:{}};
    });
    if(this.space?.membership!==membership) {
      if(!this.account||this.resumeOnly) return this.lock();
      if(!window.confirm("Состав пары изменился. Старые правки нельзя отправить в новую пару. Удалить эти правки с устройства и открыть обновлённые разделы?")) return this.lock();
      this.space=await spaceStorage(this.selector,()=>({scope,membership,members,filesEnabled,chatEnabled,pages:{},pending:[],aliases:{}}));
    }
    this.connected();
    if(!this.resumeOnly) await this.recheckMedia();
  }

  private async recheckMedia() {
    const current=this.check();
    if(!current.filesEnabled||!current.scope.split(":")[1]) return;
    const ids=mediaIds(current);
    const removed=new Set<string>();
    for(let i=0;i<ids.length;i+=80) {
      const batch=ids.slice(i,i+80);
      let reply;
      try {
        reply=await server("?path="+encodeURIComponent(mediaCheck),{...this.headers(),"X-Two-Media":batch.join(",")});
      } catch {this.retry();return;}
      if(reply.status===401||reply.status===403) return this.lock();
      if(!reply.ok||!Array.isArray(reply.body.ids)) return;
      const allowed=new Set(reply.body.ids);
      for(const id of batch) if(!allowed.has(id)) removed.add(id);
    }
    if(!removed.size) return;
    this.mediaRevision++;
    await this.update(old=>forgetMedia(old,removed));
    this.channel?.postMessage("space:"+this.selector);
  }
  private wake=()=>{
    if(this.stopped||this.locked) return;
    if(this.selector&&this.space&&this.selector!==selectedShopping()) return this.lock();
    clearTimeout(this.timer);
    void (async()=>{
      // A retry can follow a network failure without any browser connectivity event.
      if(!this.space || this.disconnected || this.chat?.snapshot?.pending.length) this.ready=undefined;
      else if(!this.resumeOnly) await this.recheckMedia();
      await this.init();
      if(this.stopped||!this.space||this.locked||this.disconnected) return;
      this.chat?.wake();
      await this.sync();
      if(!this.disconnected&&!this.locked) {
        this.refresh?.();
        window.dispatchEvent(new Event("two:social-refresh"));
        if(!this.resumeOnly) void this.prepare();
      }
    })().catch(this.failure);
  };
  private failure=()=>{
    if(this.selector&&this.selector!==selectedShopping()) return this.lock();
    this.message=unavailable;
    this.render();
  };
  start(publish?:(state:OfflineState)=>void,refresh?:()=>void) {
    this.stopped=false;
    if(this.controller.signal.aborted) this.controller=new AbortController();
    this.publish=publish;this.refresh=refresh;
    const events=new AbortController(), options={signal:events.signal};
    if(typeof BroadcastChannel==="function") {
      this.channel=new BroadcastChannel("two-shopping");
      this.channel.onmessage=({data})=>{
        if(data==="exit") this.lock();
        if(data==="space:"+this.selector && this.space)
          void this.update().then(()=>this.refresh?.()).catch(this.failure);
      };
    }
    window.addEventListener("two:shopping-exit",this.lock,options);
    window.addEventListener("offline",this.retry,options);
    window.addEventListener("online",()=>{this.clearFileRetries();this.wake();},options);
    window.addEventListener("pageshow",e=>{if(e.persisted)this.wake();},options);
    document.addEventListener("visibilitychange",()=>{if(!document.hidden)this.wake();},options);
    void this.init().then(async()=>{
      // A child loader can initialize the client before the provider subscribes,
      // including the synchronous fallback when Web Locks are unavailable.
      this.render();
      if(this.stopped||this.locked||!this.space) return;
      if(!this.disconnected) {
        if(this.space.pending.length) { await this.sync(); this.refresh?.(); }
        if(!this.resumeOnly) await this.prepare();
      }
    }).catch(this.failure);
    return ()=>{ this.stopped=true; this.chat?.stop();this.chat=undefined;this.ready=undefined;this.clearFileRetries(); this.controller.abort(); events.abort(); this.channel?.close(); clearTimeout(this.timer); };
  }
  private async prepare() {
    for(const key of [contacts,circles,sources]){
      if(this.stopped||this.locked||this.disconnected||!this.space)return;
      if(key===circles||Date.now()-(this.space.social?.[key]?.saved??0)>900000)await this.request(key);
    }
    const paths=[calendarPath()];
    if(this.space?.scope.split(":")[1]) paths.push(entries+"?kind=collection",entries+"?kind=note",
      entries+"?kind=goal",entries+"?kind=habit",lists,trips,finance+"?period=all",finance+"?period=month");
    if(this.space?.filesEnabled&&this.space.scope.split(":")[1]) paths.push(albums,photos);
    for(const path of paths) {
      if(this.stopped||this.locked||this.disconnected||!this.space) return;
      if(this.space.pending.some(op=>affects(path,op))) continue;
      if(Date.now()-(this.space.pages[path]?.saved??0)>900000) await this.request(path);
    }
  }

  private async read(path:string):Promise<Response> {
    const space=this.check();
    const url=new URL(path,location.origin);
    const parents:string[]=[];
    for(const key of ["tripId","albumId","bookingId","photoId"]) {
      const value=url.searchParams.get(key);
      if(!value) continue;
      const id=this.resolveId(value);
      url.searchParams.set(key,id);
      parents.push(id);
    }
    path=url.pathname+url.search;
    // A lost POST response may already be visible in a fresh GET. Finish
    // replay first so an optimistic create cannot appear twice.
    const dirty=(s:Space)=>s.pending.some(op=>affects(path,op)||parents.includes(op.id)||!!op.localAlbumId&&parents.includes(op.localAlbumId));
    if(!this.disconnected&&!dirty(space)) {
      const started=Date.now();
      let reply;
      try { reply=await server("?path="+encodeURIComponent(path),this.headers()); }
      catch {this.retry();}
      if(reply) {
        const {body,status,ok}=reply;
        if(status===401||status===403) {this.lock();return fail(closed,403);}
        if(!ok) return response(body,status);
        if(body.scope!==space.scope||body.membership!==space.membership) {this.lock();return fail(closed,403);}
        const page:Page={payload:body.payload,versions:body.versions,saved:started};
        await this.update(old=>{
          if(dirty(old)||(old.revision??0)!==(space.revision??0)||(old.pages[path]?.saved??0)>started) return old;
          const pages={...old.pages,[path]:page};
          // Bound month windows and individual trip filters, retaining core snapshots.
          for(const prefix of [calendar+"?",finance+"?tripId=",photos+"?",attachments+"?"]) {
            const keys=Object.keys(pages).filter(k=>k.startsWith(prefix)).sort((a,b)=>pages[b].saved-pages[a].saved);
            for(const key of keys.slice(12)) if(!old.pending.some(o=>affects(key,o))) delete pages[key];
          }
          return {...old,pages};
        });
        this.connected();
      }
    }
    const current=this.check();
    return response(project(current,path,current.pending,!this.disconnected&&!dirty(current)));
  }
  private progress=(value?:TransferProgress)=>{
    this.progressValue=value;
    this.render();
  };

  resolveId=(id:string)=>this.space?.aliases[id]??id;

  // Return false only for legacy online-only sessions. Once the outbox is
  // active, failing to persist must keep the original file in the form.
  enqueueFile=async(path:string,file:File,body:Body={},id:string=crypto.randomUUID())=>{
    await this.init();
    if(this.locked||this.stopped) throw Error(closed);
    if(!this.space?.filesEnabled) {
      if(this.disconnected) throw Error("Сначала откройте TWO с интернетом.");
      return false;
    }
    const photo=path===photos;
    const type=!photo&&/\.pdf$/i.test(file.name)?"application/pdf":imageContentType(file);
    if(!type||file.size<1||file.size>(photo?40:20)*1024*1024) throw Error("Проверьте размер и формат файла.");
    if(photo&&body.visibility==="shared"&&body.confirmShare!==true) throw Error("Подтвердите общий доступ.");
    try {
      this.check();
      const sealed=await sealFile(this.selector,file,type);
      const upload={...sealed.file,name:file.name};
      const op:Operation={id,key:crypto.randomUUID(),path,body,method:"POST",upload,
        at:new Date().toISOString(),label:(photo?"Фото · ":"Вложение · ")+file.name.slice(0,80)};
      await this.update(old=>{
        const next=resolveIds(old,op);
        const pages={...old.pages};
        if(!pages[next.path]) pages[next.path]={payload:project(old,next.path,[]),versions:{},saved:0};
        return {...old,pages,pending:[...old.pending,next]};
      },sealed);
    } catch {throw Error(this.locked?closed:unavailable);}
    this.channel?.postMessage("space:"+this.selector);
    if(!this.disconnected) void this.sync().then(()=>this.refresh?.()).catch(this.failure);
    return true;
  };

  private downloads=new Map<string,Promise<Blob|undefined>>();
  asset=(path:string)=>{
    const task=this.downloads.get(path);
    if(task) return task;
    const run=this.withDownloadSlot(path).finally(()=>this.downloads.delete(path));
    this.downloads.set(path,run);
    return run;
  };

  // A booking can contain many 20 MB documents. Bound simultaneous
  // downloads and encryption buffers on mobile devices.
  private activeDownloads=0;
  private waiting:Array<()=>void>=[];
  private async withDownloadSlot(path:string) {
    if(this.activeDownloads>=3) await new Promise<void>(resolve=>this.waiting.push(resolve));
    else this.activeDownloads++;
    try {return await this.loadAsset(path);}
    finally {
      const next=this.waiting.shift();
      if(next) next(); else this.activeDownloads--;
    }
  }

  private async loadAsset(path:string) {
    await this.init();
    const s=this.check();
    const guest=path.startsWith(circles+"?image=");
    if(guest&&!canShow(s,path))return;
    const full=guest?path.split("&")[0]:path.split("?")[0];
    const pending=s.pending.find(p=>p.upload&&mediaPath(p)===full);
    if(pending?.upload) return readFileBlob(this.selector,pending.upload);
    const cached=s.media?.[path]??s.media?.[full];
    if(this.disconnected) return cached?readFileBlob(this.selector,cached):undefined;
    if(!guest&&cached&&!cached.source) {
      const existing=await readFileBlob(this.selector,cached);
      if(existing) return existing;
    }
    let reply:Response;
    try {
      reply=await fetch(guest?path:endpoint+"?path="+encodeURIComponent(path),{headers:this.headers(),cache:"no-store",
        signal:AbortSignal.any([this.controller.signal,AbortSignal.timeout(60000)]),redirect:"error"});
    } catch {
      return cached?readFileBlob(this.selector,cached):undefined;
    }
    if(reply.status===401||reply.status===403) { this.lock(); return; }
    if(reply.status===404) {
      await this.update(old=>guest?cacheFile(cacheFile(old,full),full+"&full=1"):cacheFile(old,full));
      return;
    }
    if(!reply.ok) return cached?readFileBlob(this.selector,cached):undefined;
    const blob=await reply.blob();
    const photo=guest||path.startsWith(photos+"/");
    if(!blob.size||blob.size>(photo?40:20)*1024*1024||
      !(imageContentType(blob)||!photo&&blob.type==="application/pdf")) return;
    this.check();
    if(guest&&!canShow(this.check(),path))return;
    try {
      const sealed=await sealFile(this.selector,blob,blob.type);
      await this.update(old=>old.revision===s.revision&&(!guest||canShow(old,path))?cacheFile(old,path,sealed.file):old,sealed);
    } catch {
      this.check();
      this.message="Не удалось сохранить копию файла для просмотра без сети.";
      this.render();
    }
    return blob;
  }

  private clearFileRetries() {
    for(const entry of this.fileRetries.values()) clearTimeout(entry.timer);
    this.fileRetries.clear();
  }

  // A slow storage service must not prevent unrelated calendar and finance
  // edits from syncing. Keep only the upload and its dependents waiting.
  private retryFile(key:string) {
    const delay=Math.min(300000,(this.fileRetries.get(key)?.delay??1000)*2);
    const timer=window.setTimeout(()=>{
      this.fileRetries.set(key,{delay});
      this.wake();
    },delay);
    this.fileRetries.set(key,{delay,timer});
  }

  private async socialNetwork(path:string,op?:Operation){
    const reply=await fetch(path,{cache:"no-store",headers:{...this.headers(),...(op?{"X-Two-Operation":op.key}:{})},
      signal:AbortSignal.any([this.controller.signal,AbortSignal.timeout(op?15000:7000)]),
      ...(op?{method:"POST",body:JSON.stringify(op.body)}:{})});
    if(reply.status>=500||reply.status===408||reply.status===429)throw Error("retry");
    const data=await reply.json();
    if(reply.ok){
      const arrays=path===contacts?["contacts","blocked"]:path.startsWith(sources)?["friends","images","lists","albums","wishes"]:["rooms"];
      if(!data||arrays.some(k=>!Array.isArray(data[k]))||op&&data.confirmed!==op.key)throw Error("retry");
      if(data.account!==this.check().scope.split(":")[0]){this.lock();throw Error(closed)}
    }
    return {body:data,status:reply.status,ok:reply.ok};
  }

  private async social(path:string,method:string,body:Body,init?:RequestInit){
    const space=this.check(),account=space.scope.split(":")[0];
    if(method==="GET"){
      const id=new URLSearchParams(path.split("?")[1]).get("room");
      if(id)path=roomKey(this.resolveId(id));
      if(!this.disconnected&&!space.pending.some(p=>p.key===id&&p.body.action==="create")){
        const started=Date.now();
        const reply=await this.socialNetwork(path).catch(()=>{this.retry();return undefined});
        if(reply){
          const {body:data,status,ok}=reply;
          if(status===401||status===403){this.lock();return fail(closed,403)}
          if(!ok){
            if(status===404&&id)await this.update(old=>rememberSocial(old,path));
            return response(data,status);
          }
          await this.update(old=>{
            const key=id?circles:path;
            if(old.revision!==space.revision||(old.social?.[key]?.saved??0)>started&&!id)return old;
            return rememberSocial(old,path,data);
          });
        }
      }
      const cached=socialView(this.check(),path);
      return cached?response(cached):fail("Сначала откройте этот раздел с интернетом.",404);
    }
    if(body.account!==account)return fail(closed,403);
    if(body.action==="lookup"){
      if(this.disconnected)return fail("Чтобы проверить получателя, подключитесь к интернету.");
      try{return await fetch(path,init)}catch{this.retry();return fail("Не удалось проверить получателя без сети.")}
    }
    const key=typeof body.request==="string"?body.request:crypto.randomUUID();
    const op:Operation={id:key,key,path,method:"POST",body:{...body,request:key},at:new Date().toISOString(),
      label:path===contacts?"Друзья и контакты":body.type==="message"?"Сообщение друзьям":"В кругу друзей"};
    try{
      await this.update(old=>enqueueSocial(old,resolveIds(old,op)));
    }catch(error){
      return fail(error instanceof Error&&/^(Проверьте|Сначала|План изменился)/.test(error.message)?error.message:unavailable);
    }
    this.channel?.postMessage("space:"+this.selector);
    if(!this.disconnected){
      const result=await this.sync(key);
      if(result)return result;
    }
    const next=this.check();
    const room=body.action==="create"?key:body.action==="cancel"?null:body.room;
    const view=socialView(next,room?roomKey(String(room)):path);
    return view?response({...view,queued:next.pending.some(p=>p.key===key)}):fail("Откройте раздел заново.");
  }

  private async sync(waiting?:string) {
    if(this.disconnected||this.locked||!this.space) return;
    return navigator.locks.request("two-space:sync:"+this.selector,async()=>{
      let result:Response|undefined;
      let modified=false;
      try {
        while(!this.stopped&&!this.locked&&!this.disconnected) {
          const space=await this.update();
          const blocked=new Set<string>();
          const op=space.pending.find(o=>{
            if(o.error||o.path===contacts&&blocked.has(contacts)||this.fileRetries.get(o.key)?.timer!==undefined||references(o).some(r=>blocked.has(String(r)))) {
              blocked.add(o.id);
              if(o.path===circles&&o.body.room)blocked.add(String(o.body.room));
              if(o.path===contacts)blocked.add(contacts);
              if(o.localAlbumId) blocked.add(o.localAlbumId);
              return false;
            }
            return true;
          });
          if(!op) break;
          let reply;
          try {
            if(op.upload) {
              if(!space.filesEnabled) throw Error("offline protocol unavailable");
              const marked=await this.update(old=>({...old,pending:old.pending.map(p=>p.key===op.key&&p.upload?
                {...p,upload:{...p.upload,attempted:true}}:p)}));
              const current=marked.pending.find(p=>p.key===op.key);
              if(!current) continue;
              reply=await transfer(this.selector,current,this.headers(),this.progress,this.controller.signal);
            } else if(isSocial(op.path)) reply=await this.socialNetwork(op.path,op);
            else reply=await server("",this.headers(),op);
          }
          catch {
            if(this.stopped||this.locked) break;
            if(op.upload&&!this.disconnected) {this.retryFile(op.key);continue;}
            this.retry();
            break;
          }
          this.fileRetries.delete(op.key);
          const {body,status,ok}=reply;
          if(status===401||body.locked) { this.lock(); return fail(closed,status); }
          this.check();
          modified=true;
          if(!ok) {
            const immediate=waiting===op.key&&(status===400||isSocial(op.path));
            await this.update(old=>({...old,pending:old.pending.flatMap(p=>p.key!==op.key?[p]:immediate?[]:
              [{...p,error:body.error||"Проверьте запись.",conflict:body.conflict}])}));
            if(immediate) result=response(body,status);
            continue;
          }
          if(isSocial(op.path)){
            await this.update(old=>ackSocial(old,op,body));
            if(waiting===op.key)result=response(body);
            if(op.body.action==="copy")window.dispatchEvent(new Event("two:shopping-refresh"));
            this.connected();
            continue;
          }
          const next=await this.update(old=>acknowledge(old,op,body.id,body.version,body.albumId));
          if(op.body.action==="transfer-ingredients") window.dispatchEvent(new Event("two:shopping-refresh"));
          if(waiting===op.key) result=response(body.result??localResult(next,{...op,id:body.id}));
          this.connected();
          if(op.path===albums&&op.id!==body.id&&new URLSearchParams(location.search).get("album")===op.id) {
            const url=new URL(location.href);
            url.searchParams.set("album",body.id);
            history.replaceState({...history.state,twoPhotoAlbumId:body.id},"",url);
          }
          if(op.id!==body.id&&new URLSearchParams(location.search).get("trip")===op.id) {
            const url=new URL(location.href);
            url.searchParams.set("trip",body.id);
            history.replaceState({...history.state,twoTripId:body.id},"",url);
            window.dispatchEvent(new PopStateEvent("popstate",{state:history.state}));
          }
        }
      } finally {
        if(modified&&!this.stopped) this.channel?.postMessage("space:"+this.selector);
      }
      return result;
    });
  }

  resolve=async(op:Operation,mine:boolean)=>{
    if(!mine&&!window.confirm("Отменить это изменение и зависимые правки на устройстве?")) return;
    try {
      await this.update(old=>{
        if(!old.pending.some(p=>p.key===op.key&&p.error)) return old;
        if(!mine) return discard(old,op.key);
        const pending=old.pending.map(p=>p.key!==op.key?p:p.upload?
          {...p,error:undefined}:{...p,key:crypto.randomUUID(),version:p.conflict,error:undefined,conflict:undefined});
        return {...old,pending};
      });
      this.channel?.postMessage("space:"+this.selector);
      this.wake();
    } catch {this.failure();}
  };

  request=async(path:string,init?:RequestInit):Promise<Response>=>{
    const method=init?.method??"GET";
    const body:Body=init?.body?JSON.parse(String(init.body)):{};
    const {resource,params,group,kind,id,create}=describeRequest(path,method,body);
    const direct=()=>{
      if(resource!==attachments) return fetch(path,init);
      const legacy=method==="GET"?trips+"/bookings/"+params.get("bookingId")+"/attachments":attachments+"/"+id;
      return fetch(legacy,init);
    };
    if(!isSocial(resource)&&!resources.includes(resource)&&resource!=="/api/couples/shopping-lists") return direct();
    if(kind==="memory"||params.get("kind")==="memory") return direct();
    try {
      await this.init();
      if(this.locked||this.stopped) return fail(closed,403);
      if(!this.space) return !this.disconnected?direct():fail("Сначала откройте раздел с интернетом.");
      if(isSocial(resource))return await this.social(path,method,body,init);
      if((method==="POST"&&resource===photos)||!this.space.filesEnabled&&[photos,albums,attachments].includes(resource)) return direct();
      if(resource==="/api/couples/shopping-lists") {
        if(!this.disconnected) return direct();
        const shopping=await shoppingStorage(this.selector);
        return response({lists:shopping?.rows.filter(r=>!("listId" in r))??[]});
      }
      if(method==="GET") {
        const running=this.reads.get(path);
        if(running) return (await running).clone();
        const promise=this.read(path);
        this.reads.set(path,promise);
        try {return (await promise).clone();} finally {this.reads.delete(path);}
      }
      if(body.action==="clear-shopping-completed") return direct();
      const op:Operation={key:crypto.randomUUID(),path,method:method as Method,body,id:create?crypto.randomUUID():id,
        label:labels[group]+(body.title||body.name?" · "+String(body.title??body.name).slice(0,60):""),at:new Date().toISOString()};
      if(resource===trips&&create) op.localAlbumId=crypto.randomUUID();
      try { validate(this.check(),op); }
      catch(error) {return fail(error instanceof Error?error.message:"Проверьте данные.");}
      const saved=await this.update(old=>{
        const next=resolveIds(old,op);
        const upload=old.pending.find(p=>p.id===next.id&&p.upload&&!p.upload.attempted);
        if(upload&&method==="DELETE") return discard(old,upload.key);
        if(upload&&resource===photos&&body.action==="visibility") {
          const meta={...upload.body,visibility:body.visibility,confirmShare:body.confirmShare,albumId:null};
          return {...old,pending:old.pending.map(p=>p.key===upload.key?{...p,body:meta}:p)};
        }
        next.version=Object.values(old.pages).sort((a,b)=>b.saved-a.saved).find(p=>p.versions[next.id])?.versions[next.id];
        const pages={...old.pages};
        const base=resource===albums?albums:resource===entries?entries+"?kind="+kind:resource===finance?finance+"?period=all":
          resource===calendar?calendarPath():resource===lists?lists:trips;
        if(op.localAlbumId&&!pages[albums]) pages[albums]={payload:{albums:[]},versions:{},saved:0};
        if(!pages[base]&&create) pages[base]={payload:project(old,base,[]),versions:{},saved:0};
        return {...old,pages,pending:[...old.pending,next]};
      });
      if(!saved.pending.some(p=>p.key===op.key)) {
        this.channel?.postMessage("space:"+this.selector);
        return response({success:true});
      }
      const result=localResult(saved,saved.pending.at(-1)!);
      if(this.disconnected) this.channel?.postMessage("space:"+this.selector);
      if(saved.pending.some(p=>p.upload&&!p.error)) {
        void this.sync().then(()=>this.refresh?.()).catch(this.failure);
        return response(result);
      }
      const ack=await this.sync(op.key);
      if(ack) return ack;
      if(this.locked) return fail(closed,403);
      return response(this.space.aliases[op.id]?localResult(this.space,resolveIds(this.space,op)):result);
    } catch {
      this.failure();
      return fail(this.locked?closed:unavailable,503);
    }
  };
}
