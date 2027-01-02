import {remap,type Body,type Space,type Operation} from "./offline-contract";
import {settlements} from "./circle-math.mjs";
import {contactProfile} from "./contact-input.mjs";
import type {Board,Room,Detail,Options,Note} from "../app/space/circles";
import type {Book} from "../app/space/friends";

export const contacts="/api/contacts", circles="/api/circles", sources=circles+"?options=1";
export const roomKey=(id:string)=>circles+"?room="+id;
export const isSocial=(path:string)=>[contacts,circles].includes(path.split("?")[0]);
const guest=circles+"?image=";
const valid=(saved:number)=>saved<=Date.now()+60000&&Date.now()-saved<12*3600000;
function read<T>(space:Space,key:string):T|undefined {
  const page=space.social?.[key];
  if(page&&valid(page.saved))return structuredClone(page.data) as T;
}

export function canShow(space:Space,path:string){
  const id=new URLSearchParams(path.split("?")[1]).get("image");
  return !!id&&read<Board>(space,circles)?.rooms.some(r=>r.answer==="yes"&&read<Detail>(space,roomKey(r.id))?.photos.some(p=>p.id===id));
}

function prune(space:Space,social:NonNullable<Space["social"]>){
  const allowed=new Set<string>();
  const media={...space.media};
  for(const [key,page] of Object.entries(social)){
    if(!valid(page.saved)){delete social[key];continue}
    if(key.startsWith(roomKey("")))for(const p of (page.data as Detail).photos)allowed.add(p.id);
  }
  for(const path of Object.keys(media))if(path.startsWith(guest)&&!allowed.has(path.slice(guest.length).split("&")[0]))delete media[path];
  return {...space,social,media};
}

export function rememberSocial(space:Space,path:string,value?:Body,op?:Operation){
  const social={...space.social}, saved=Date.now();
  if(!value)delete social[path];
  else if(path===contacts){
    const data={...value};
    delete data.code;delete data.preview;delete data.confirmed;
    social[path]={data,saved};
    if(op&&["block","remove"].includes(String(op.body.action))){
      for(const key of Object.keys(social))if(key.startsWith(circles))delete social[key];
    }
  }else if(path.startsWith(sources))social[path]={data:value,saved};
  else{
    const {account,rooms,current,detail}=value as Board;
    for(const r of (social[circles]?.data as Board|undefined)?.rooms??[]){
      const next=rooms.find(n=>n.id===r.id);
      if(!next||next.seat!==r.seat||next.version!==r.version||next.answer!==r.answer||
         next.chatting!==r.chatting||next.access!==r.access)delete social[roomKey(r.id)];
    }
    if(current&&detail)social[roomKey(current)]={data:detail,saved};
    social[circles]={data:{account,rooms},saved};
  }
  const extra=Object.keys(social).filter(k=>![contacts,circles,sources].includes(k)).sort((a,b)=>social[b].saved-social[a].saved);
  for(const k of extra.slice(40))delete social[k];
  return prune(space,social);
}

function directory(space:Space){
  const book=read<Book>(space,contacts);
  if(!book)return;
  for(const op of space.pending){
    if(op.path!==contacts||op.error)continue;
    const b=op.body;
    const row=book.contacts.find(p=>p.id===b.id);
    switch(b.action){
      case "save":
        book.profile=contactProfile(b.profile) as Book["profile"];
        if(book.profile?.inbox==="closed"){
          book.hasLink=false;delete book.code;
          book.contacts=book.contacts.filter(p=>p.kind!=="incoming");
        }
        break;
      case "issue":book.hasLink=true;book.code=String(b.localCode);break;
      case "revoke":book.hasLink=false;delete book.code;break;
      case "pair":if(row)row.sharePair=!!b.enabled;break;
      case "accept":if(row)row.kind="friend";break;
      case "remove":case "block":case "cancel":case "decline":
        book.contacts=book.contacts.filter(p=>p.id!==b.id);break;
      case "unblock":book.blocked=book.blocked.filter(p=>p.id!==b.id);break;
    }
  }
  return book;
}

const empty=():Detail=>({guests:[],members:[],photos:[],debts:[],notes:[]});
function plans(space:Space,id?:string){
  const board=read<Board>(space,circles);
  if(!board)return;
  let detail=id?read<Detail>(space,roomKey(id)):undefined;
  for(const op of space.pending){
    if(op.path!==circles||op.error)continue;
    const b=op.body;
    if(b.action==="create"){
      const options=read<Options>(space,sources);
      const guests=options?.friends.filter(p=>Array.isArray(b.guests)&&b.guests.includes(p.id)).map(p=>({...p,answer:"waiting",votes:[]}))??[];
      const dates=(b.dates??[]) as string[];
      board.rooms.unshift({id:op.key,kind:b.kind as Room["kind"],seat:op.key,title:b.kind==="direct"?guests[0]?.name||"Чат":String(b.title),
        organizer:"Вы",owner:true,version:1,dates,votes:dates,answer:"yes",unread:false,chatting:true,place:String(b.place??""),
        additions:!!b.additions,future:!!b.future});
      if(id===op.key)detail={...empty(),guests,members:[{id:op.key,name:"Вы",chatting:true}]};
      continue;
    }
    const r=board.rooms.find(r=>r.id===b.room);
    if(!r)continue;
    const d=id===r.id?detail:undefined;
    switch(b.action){
      case "cancel":board.rooms=board.rooms.filter(v=>v!==r);break;
      case "read":r.unread=false;break;
      case "freeze":r.future=false;break;
      case "answer":case "vote":
        r.answer=String(b.answer??"yes");r.votes=(b.dates??[]) as string[];
        if(r.answer!=="yes"){r.chatting=false;if(d)detail=empty()}
        break;
      case "move":
        r.version++;r.dates=b.dates as string[];r.place=String(b.place??"");
        if(d){d.members=d.members.filter(m=>m.id===r.seat);d.guests.forEach(p=>{p.answer="waiting";p.votes=[]})}
        break;
      case "chat":
        r.chatting=!!b.enabled;
        if(d){
          const self=d.members.find(p=>p.id===r.seat);
          if(self)self.chatting=r.chatting;
          if(!r.chatting)d.notes=d.notes.filter(n=>n.kind!=="message");
        }
        break;
      case "revoke":if(d){
        d.guests=d.guests.filter(p=>p.id!==b.target);d.members=d.members.filter(p=>p.id!==b.target);
        d.photos=d.photos.filter(p=>p.author!==b.target);
      }break;
      case "unshare":if(d)d.photos=d.photos.filter(p=>p.id!==b.target);break;
      case "erase":if(d)d.notes=d.notes.filter(n=>n.id!==b.target);break;
      case "mark":{
        const n=d?.notes.find(n=>n.id===b.target);
        if(n)n.marks=[...n.marks.filter(v=>v!==r.seat),...b.enabled?[r.seat]:[]];
        break;
      }
      case "post":
        if(d&&!d.notes.some(n=>n.id===op.key))d.notes.push({id:op.key,author:r.seat,kind:String(b.type),text:String(b.body),
          time:op.at,marks:[],amount:b.amount,payer:r.seat,units:b.units} as Note);
        break;
    }
    if(d&&(b.action==="erase"||b.type==="expense"))d.debts=settlements(d.notes.filter(n=>n.kind==="expense"));
  }
  if(id){
    if(!detail||!board.rooms.some(r=>r.id===id))return;
    board.current=id;board.detail=detail;
  }
  return board;
}

export function socialView(space:Space,path:string):Body|undefined{
  if(path===contacts)return directory(space);
  if(path.startsWith(sources)){
    const data=read<Options>(space,path),book=directory(space);
    if(data&&book&&space.pending.some(op=>op.path===contacts)){
      data.ready=!!book.profile;
      data.friends=[...data.friends.filter(p=>p.ownPartner),...book.contacts.filter(p=>p.kind==="friend")];
    }
    return data;
  }
  const room=new URLSearchParams(path.split("?")[1]).get("room");
  return plans(space,room?space.aliases[room]??room:undefined);
}

export function enqueueSocial(space:Space,op:Operation){
  if(space.pending.some(p=>p.key===op.key))return space;
  const b=op.body;
  if(b.action==="save"){
    if(!contactProfile(b.profile))throw Error("Проверьте имя и настройки карточки.");
    b.previous=directory(space)?.profile??null;
  }
  if(b.action==="issue")b.localCode=Array.from(crypto.getRandomValues(new Uint8Array(32)),v=>v.toString(16).padStart(2,"0")).join("");
  if(b.all===true){
    const album=read<Options>(space,sources+"&album="+b.album);
    if(!album)throw Error("Сначала откройте альбом с интернетом.");
    b.albumSnapshot=album.images.map(p=>p.id);
  }
  if(typeof b.room==="string"){
    const board=plans(space,b.room);
    const room=board?.rooms.find(r=>r.id===b.room);
    if(!room||room.version!==b.version)throw Error("План изменился. Откройте его заново.");
    if(room.seat!==room.id){
      b.seat=room.seat;
      if(b.action==="post"||b.action==="photos")b.participants=board?.detail?.members.map(m=>m.id);
    }
    if(b.action==="answer"||b.action==="vote")b.before=room.answer;
  }
  return {...space,pending:[...space.pending,op]};
}

export function ackSocial(space:Space,op:Operation,data:Body){
  const current=op.body.action==="create"?String(data.current??""):"";
  const pending=space.pending.filter(p=>p.key!==op.key);
  return rememberSocial({...space,revision:(space.revision??0)+1,
    aliases:current?{...space.aliases,[op.key]:current}:space.aliases,
    pending:current?pending.map(p=>remap(p,op.key,current)):pending},op.path,data,op);
}
