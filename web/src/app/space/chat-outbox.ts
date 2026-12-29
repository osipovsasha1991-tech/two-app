import {acknowledgeMessage,closeThread,rememberBatch,type ChatSnapshot,type Batch,type Msg,type Chat,type Outgoing,type ChatFile} from "@/lib/messaging/offline";
import {chatApi,MessagingFailure} from "@/lib/messaging/transport";
import {chatStorage,readFileBlob,requireSelected,sealFile,type PreparedFile} from "./shopping-storage";

type LocalFile={file:File;id?:string};
type Draft=Omit<Outgoing,"createdAt"|"uploads">;
const same=(a:Outgoing,b:Outgoing)=>a.clientMessageId===b.clientMessageId;
const transient=(error:unknown)=>!(error instanceof MessagingFailure)||
  error.status>=500||[408,429].includes(error.status);
const messageFor=(error:MessagingFailure)=>{
  if(error.message==="quota")return "Недостаточно места для вложений.";
  if(error.message==="archived")return "Переписка закрыта.";
  if(error.message==="idempotency_conflict")return "Сообщение уже изменено. Проверьте переписку.";
  if(error.status===404)return "Переписка или исходное сообщение больше недоступны.";
  return "Проверьте текст, формат и размер вложений.";
};

// The conversation ID is fixed at submit time. Never resolve a recipient
// by looking up the current partner during a retry.
export class ChatOutbox {
  snapshot?:ChatSnapshot;
  sending?:string;
  waiting=false;
  private onSent?:(conversation:string,message:Msg)=>void;
  listen(callback:(conversation:string,message:Msg)=>void) {
    this.onSent=callback;
    return ()=>{if(this.onSent===callback)this.onSent=undefined;};
  }
  private channel?:BroadcastChannel;
  private controller=new AbortController();
  private timer?:number;
  private retryAt=0;
  private delay=1000;
  private running=false;
  private again=false;
  private account:string;

  constructor(private selector:string,readonly scope:string,readonly membership:string,
    private render:()=>void,private lock:()=>void,private failure:()=>void,private reachable:()=>boolean,
    private reconnect:()=>void) {
    this.account=scope.split(":")[0];
  }

  private check() {
    this.controller.signal.throwIfAborted();
    requireSelected(this.selector);
  }
  async start() {
    this.check();
    this.snapshot=await chatStorage(this.selector,old=>
      old?.scope===this.scope&&old.membership===this.membership?old:{scope:this.scope,membership:this.membership,pending:[]});
    this.check();
    if(typeof BroadcastChannel==="function"){
      this.channel=new BroadcastChannel("two-chat:"+this.selector);
      this.channel.onmessage=()=>void this.reload().then(()=>this.wake()).catch(this.failed);
    }
    this.render();
    this.wake();
  }
  stop() {
    this.controller.abort();
    this.channel?.close();
    clearTimeout(this.timer);
    this.snapshot=undefined;
  }
  private failed=()=>{
    if(!this.controller.signal.aborted)this.failure();
  };
  private async reload() {
    this.check();
    const snapshot=await chatStorage(this.selector);
    this.check();
    if(snapshot?.scope!==this.scope||snapshot.membership!==this.membership)return this.lock();
    this.snapshot=snapshot;
    this.render();
  }
  private async update(change:(old:ChatSnapshot)=>ChatSnapshot,files?:PreparedFile[],notify=false) {
    this.check();
    const result=await chatStorage(this.selector,old=>{
      this.check();
      if(old?.scope!==this.scope||old.membership!==this.membership)throw Error("scope changed");
      return change(old);
    },files);
    this.check();
    this.snapshot=result;
    if(notify)this.channel?.postMessage("refresh");
    this.render();
  }

  // Polling can observe the old conversation closing before the network retry.
  // Leave the encrypted queue untouched until the account is verified again.
  private hasPending(id:string) {
    return this.snapshot?.pending.some(item=>item.conversation===id);
  }
  rememberList(current?:Chat) {
    const old=this.snapshot?.current;
    if(old && old.id!==current?.id && this.hasPending(old.id))return this.lock();
    if(JSON.stringify(old)===JSON.stringify(current))return;
    return this.update(s=>{
      const next=s.current&&s.current.id!==current?.id?closeThread(s,s.current.id):s;
      return {...next,current};
    }).catch(this.failed);
  }
  remember(batch:Batch,initial:boolean) {
    if(batch.archived&&this.hasPending(batch.id))return this.lock();
    if(!initial&&!batch.archived&&!batch.messages.length&&!batch.changes?.length&&!batch.pins)return;
    return this.update(old=>rememberBatch(old,batch,initial)).catch(this.failed);
  }
  close(id:string) {
    if(this.hasPending(id))return this.lock();
    void this.update(old=>closeThread(old,id),undefined,true).catch(this.failed);
  }

  async enqueue(draft:Draft,attachments:LocalFile[]=[]) {
    const files:PreparedFile[]=[],uploads:ChatFile[]=[];
    for(const {file,id} of attachments) {
      this.check();
      const sealed=await sealFile(this.selector,file,file.type.split(";")[0]);
      files.push(sealed);
      uploads.push({...sealed.file,name:file.name,id,ready:!!id});
    }
    const outgoing:Outgoing={...draft,uploads,createdAt:new Date().toISOString()};
    await this.update(old=>{
      if(old.pending.some(p=>same(p,outgoing)))return old;
      return {...old,pending:[...old.pending,outgoing]};
    },files,true);
    this.wake();
  }
  async resolve(item:Outgoing,retry:boolean) {
    try{
      await this.update(old=>({...old,pending:old.pending.flatMap(p=>{
        if(!same(item,p)||p.attempted&&!p.error)return [p];
        return retry?[{...p,error:undefined}]:[];
      })}),undefined,true);
      this.wake();
    }catch{this.failed();}
  }

  wake=()=>{
    if(this.controller.signal.aborted||!this.reachable()||!this.snapshot?.pending.some(p=>!p.error))return;
    if(this.running){this.again=true;return;}
    if(this.retryAt>Date.now())return;
    this.running=true;
    void navigator.locks.request("two-chat:send:"+this.selector,{signal:this.controller.signal},async()=>{
      while(!this.controller.signal.aborted&&this.reachable()) {
        await this.reload();
        const item=this.snapshot?.pending.find(p=>!p.error);
        if(!item)break;
        this.sending=item.clientMessageId;
        this.waiting=false;
        try{
          if(!item.attempted)await this.replace(item,{attempted:true});
          if(!this.snapshot?.pending.some(p=>same(p,item)&&!p.error))continue;
          const message=await this.deliver(item);
          await this.update(old=>acknowledgeMessage(old,item,message),undefined,true);
          this.onSent?.(item.conversation,message);
          this.delay=1000;
        }catch(error){
          if(this.controller.signal.aborted)return;
          if(error instanceof MessagingFailure&&(error.status===401||error.message==="archived"))return this.lock();
          if(error instanceof MessagingFailure&&!transient(error)) {
            await this.replace(item,{error:messageFor(error)},true);
            continue;
          }
          this.waiting=true;
          const wait=error instanceof MessagingFailure?error.wait:0;
          this.delay=Math.min(this.delay*2,60000);
          this.retryAt=Date.now()+(wait||this.delay);
          clearTimeout(this.timer);
          this.timer=window.setTimeout(()=>{this.retryAt=0;this.reconnect();},wait||this.delay);
          break;
        }finally{
          this.sending=undefined;
          this.render();
        }
      }
    }).catch(this.failed).finally(()=>{
      this.running=false;
      if(this.again){this.again=false;this.wake();}
    });
  };

  private replace(item:Outgoing,patch:Partial<Outgoing>,notify=false) {
    return this.update(old=>({...old,pending:old.pending.map(p=>same(p,item)?{...p,...patch}:p)}),undefined,notify);
  }

  private async deliver(item:Outgoing) {
    const {conversation,clientMessageId,text,replyId,card}=item;
    const route="conversations/"+conversation;
    const signal=this.controller.signal;
    const send=async(path:string,data:object)=>{
      this.check();
      return chatApi<{id:string;message:Msg}>(this.account,route+"/"+path,data,signal);
    };
    const uploads=item.uploads.map(file=>({...file}));
    for(const [offlinePosition,file] of uploads.entries()){
      if(file.ready)continue;
      const blob=await readFileBlob(this.selector,file);
      if(!blob)throw new MessagingFailure(400,"missing_file");
      if(!file.id) {
        const {id}=await send("uploads",{clientMessageId,offlinePosition,name:file.name,mime:file.type,size:file.size});
        file.id=id;
        // A PUT can be retried on the same reservation, even after a restart.
        await this.replace(item,{uploads});
      }
      this.check();
      const result=await fetch("/api/messaging/"+route+"/files/"+file.id,{
        method:"PUT",body:blob,headers:{"X-Two-Account":this.account},cache:"no-store",
        signal:AbortSignal.any([signal,AbortSignal.timeout(90000)])
      });
      if(!result.ok){
        if(result.status===404){
          await send("cancel",{id:file.id});
          file.id=undefined;
          await this.replace(item,{uploads});
          throw Error("expired reservation");
        }
        throw new MessagingFailure(result.status,"file",Number(result.headers.get("Retry-After"))*1000);
      }
      file.ready=true;
      await this.replace(item,{uploads});
    }
    try{
      const {message}=await send("messages",{clientMessageId,text,replyId,card,files:uploads.map(f=>f.id)});
      if(!message?.mine||message.clientMessageId!==clientMessageId)throw Error("missing acknowledgement");
      return message;
    } catch(error) {
      if(error instanceof MessagingFailure&&error.message==="upload_incomplete"){
        // A definitive rejection means the message transaction rolled back.
        // On a lost response keep the exact IDs for server deduplication.
        for(const file of uploads)if(file.id)await send("cancel",{id:file.id});
        await this.replace(item,{uploads:uploads.map(f=>({...f,id:undefined,ready:false}))});
        throw Error("renew attachments");
      }
      throw error;
    }
  }
}
