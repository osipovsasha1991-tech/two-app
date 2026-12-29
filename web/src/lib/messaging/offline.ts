import type {MediaFile} from "../offline-contract";
import type {CardRef} from "@/app/space/smart-cards";
import type {Media} from "@/app/space/chat-media";
import {labels} from "./cards.mjs";

export type Chat={hint:string;id:string;partner:string|null;avatar:string|null;archived:boolean;closedAt:string;muted:boolean;unread:number;time:string;preview:string};
export type List={items:Chat[];state:string;nextBefore:string|null};
export type Msg={card?:CardRef;version:number;hidden?:boolean;deleted:boolean;replyId?:string;quote?:{mine:boolean;text:string};files:Media[];pinned?:boolean;reactions:{symbol:string;mine:boolean}[];id:string;seq:string;mine:boolean;createdAt:string;text:string;clientMessageId?:string};
export type Batch=Chat & {soundAllowed?:boolean;revision:string;changes:Msg[];pins?:Msg[];messages:Msg[];last:string;cursor:string;more:boolean;seen:string;peerDelivered:string;peerSeen:string;typing:boolean};

export type ChatFile=MediaFile & {name:string;id?:string;ready?:boolean};
export type Outgoing={
  conversation:string;clientMessageId:string;createdAt:string;text:string;
  replyId?:string;card?:CardRef;uploads:ChatFile[];attempted?:boolean;error?:string;
};
export type ChatSnapshot={
  scope:string;membership:string;pending:Outgoing[];current?:Chat;thread?:Batch;
};

const kinds={photo:"Фото",video:"Видео",voice:"Голосовое сообщение",document:"Документ"};
export function snippet(m:Msg) {
  return (m.card?labels[m.card.type as keyof typeof labels]:m.text)||kinds[m.files[0]?.kind]||"Вложение";
}

export function mergeRows(rows:Msg[],changes:Msg[],messages:Msg[]) {
  const changed=new Map(changes.map(m=>[m.id,m]));
  const all=new Map([...rows,...messages].map(m=>[m.id,m]));
  return [...all.values()].map(m=>{
    const latest=changed.get(m.id)??m;
    const original=latest.replyId?changed.get(latest.replyId):null;
    return original?{...latest,quote:original.deleted?undefined:{mine:original.mine,text:snippet(original).slice(0,100)}}:latest;
  }).sort((a,b)=>Number(BigInt(a.seq)-BigInt(b.seq)));
}

export function closeThread(old:ChatSnapshot,id:string):ChatSnapshot {
  return {...old,current:old.current?.id===id?undefined:old.current,thread:old.thread?.id===id?undefined:old.thread,
    pending:old.pending.map(p=>p.conversation===id?{...p,error:"Переписка закрыта. Сообщение не отправлено."}:p)};
}

// Keep only the active conversation. A fresh page replaces old history so
// that hidden, edited or deleted messages cannot return after a resync.
export function rememberBatch(old:ChatSnapshot,batch:Batch,initial:boolean):ChatSnapshot {
  if(batch.archived) return closeThread(old,batch.id);
  const previous=old.thread?.id===batch.id?old.thread:undefined;
  if(previous && (BigInt(batch.revision)<BigInt(previous.revision)||BigInt(batch.last)<BigInt(previous.last))) return old;
  const messages=mergeRows(initial?[]:previous?.messages??[],batch.changes??[],batch.messages).slice(-120);
  const latest=messages.at(-1);
  const {id,partner,avatar,archived,closedAt,muted,unread}=batch;
  const current={id,partner,avatar,archived,closedAt,muted,unread,hint:"",
    time:latest?.createdAt??old.current?.time??new Date().toISOString(),
    preview:latest&&!latest.deleted?snippet(latest).slice(0,100):""};
  const thread={...batch,messages,pins:batch.pins??previous?.pins??[],changes:[],more:false,typing:false};
  const received=new Set(batch.messages.filter(m=>m.mine).map(m=>m.clientMessageId));
  return {...old,current,thread,pending:old.pending.filter(p=>p.conversation!==id||!received.has(p.clientMessageId))};
}

export function acknowledgeMessage(old:ChatSnapshot,item:Outgoing,msg:Msg):ChatSnapshot {
  const pending=old.pending.filter(p=>p.clientMessageId!==item.clientMessageId);
  const thread=old.thread;
  if(!thread||thread.id!==item.conversation||thread.messages.some(m=>m.id===msg.id)) return {...old,pending};
  const messages=mergeRows(thread.messages,[],[msg]).slice(-120);
  const current=old.current&&messages.at(-1)?.id===msg.id?
    {...old.current,time:msg.createdAt,preview:snippet(msg).slice(0,100)}:old.current;
  return {...old,pending,current,thread:{...thread,messages,last:messages.at(-1)!.seq}};
}
