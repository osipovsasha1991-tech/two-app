import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {randomUUID} from "node:crypto";
import ts from "typescript";

const root=new URL("../src/lib/",import.meta.url);
async function moduleUrl(name,imports={}) {
  let js=ts.transpile(await readFile(new URL(name+".ts",root),"utf8"),
    {module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022});
  for(const [key,value] of Object.entries(imports)) js=js.replace("./"+key,value);
  return "data:text/javascript;base64,"+Buffer.from(js).toString("base64");
}
const contract=await moduleUrl("offline-contract");
const {entries,finance,calendar,lists,trips,items,photos,albums,filesFor,mediaPath,discard,cacheFile}=await import(contract);
const {project,validate,acknowledge}=await import(await moduleUrl("offline-view",{
  "offline-contract":contract,...Object.fromEntries(["calendar","collection","finance"].map(name=>{
    const file=name+"-core.mjs";
    return [file,new URL(file,root).href];
  }))
}));
const social=await import(await moduleUrl("social-offline",{
  "offline-contract":contract,"circle-math.mjs":new URL("circle-math.mjs",root).href,
  "contact-input.mjs":new URL("contact-input.mjs",root).href
}));
const user=randomUUID(),partner=randomUUID();
const space=(...pending)=>({scope:user+":"+randomUUID(),membership:"active",
  members:[{user_id:user},{user_id:partner}],aliases:{},pages:{},pending});
const op=(path,body,method="POST",id=randomUUID())=>({path,body,method,id,key:randomUUID(),at:"2026-03-01T10:00:00Z"});
const page=(payload)=>({payload,versions:{},saved:Date.now()});

test("guest room rights and media expire together, account-bound actions retain their recipients",()=>{
  const {circles,roomKey,rememberSocial,enqueueSocial,canShow,socialView}=social;
  const room=randomUUID(),seat=randomUUID(),p=randomUUID();
  const row={id:room,seat,answer:"yes",version:3,access:"a"};
  const detail={photos:[{id:p}],members:[{id:seat},{id:partner}],notes:[],guests:[],debts:[]};
  const img=circles+"?image="+p;
  const initial=cacheFile(rememberSocial(space(),roomKey(room),{account:user,rooms:[row],current:room,detail}),img,{saved:Date.now(),size:42});
  assert.ok(canShow(initial,img));
  const post=op(circles,{room,version:3,action:"post",type:"message",body:"Где встречаемся?"});
  const queued=enqueueSocial(initial,post);
  assert.deepEqual(queued.pending[0].body.participants,[seat,partner]);
  assert.equal(socialView(queued,roomKey(room)).detail.notes[0].text,"Где встречаемся?");
  assert.equal(socialView(initial,roomKey(room)).detail.notes.length,0);
  const revoked=rememberSocial(queued,circles,{account:user,rooms:[]});
  assert.equal(revoked.media[img],undefined);
  assert.equal(socialView(revoked,roomKey(room)),undefined);
  const expired=structuredClone(initial);
  expired.social[roomKey(room)].saved-=13*3600000;
  assert.equal(socialView(expired,roomKey(room)),undefined);
  assert.ok(!canShow(expired,img));
});

test("local invitations and dependent tasks survive replay without duplicating the room",()=>{
  const {circles,roomKey,rememberSocial,enqueueSocial,socialView,ackSocial}=social;
  const first=op(circles,{action:"create",kind:"list",title:"Пикник"});
  first.id=first.key;
  const second=op(circles,{action:"post",type:"item",body:"Плед",room:first.key,version:1});
  const local=enqueueSocial(enqueueSocial(rememberSocial(space(),circles,{account:user,rooms:[]}),first),second);
  assert.equal(socialView(local,roomKey(first.key)).detail.notes.length,1);
  const id=randomUUID();
  const accepted=ackSocial(local,first,{account:user,rooms:[{id,version:1,seat:user}],current:id,
    detail:{photos:[],members:[],notes:[],guests:[],debts:[]}});
  assert.equal(accepted.pending[0].body.room,id);
  assert.equal(socialView(accepted,roomKey(first.key)).detail.notes[0].text,"Плед");
  assert.equal(socialView(accepted,circles).rooms.length,1);
  assert.equal(discard(local,first.key).pending.length,0);
});

test("offline finance keeps decimal splits, trip filters and budget usage through edits and acknowledgements",()=>{
  const journey=op(trips,{title:"Сочи",cities:[],startsOn:"2026-03-01",endsOn:"2026-03-06"});
  const tripId=journey.id;
  const budget=op(finance,{kind:"budget",name:"Отпуск",amount:"110",currency:"RUB",tripId,startsOn:"2026-03-01",endsOn:"2026-03-06"});
  const payment=op(finance,{kind:"expense",amount:"105.0001",title:tripId,currency:"RUB",category:"Такси",paidBy:user,paidOn:"2026-03-01",splitMethod:"equal",tripId});
  const edit=op(finance,{...payment.body,id:payment.id,amount:"95.2501"},"PATCH",payment.id);
  const packing=op(items,{tripId,type:"packing",title:"Книга",quantity:"1"});
  const total=finance+"?period=all";
  const s=space(journey,budget,payment,edit,packing);
  s.pages[trips]=page(project(s,trips,[]));
  s.pages[total]=page(project(s,total,[]));
  const local=project(s,total);
  assert.deepEqual(local.spending,[{amount:"95.2501",currency:"RUB"}]);
  assert.equal(local.budgets[0].usage.remaining,"14.7499");
  assert.deepEqual(local.expenses[0].splits.map(r=>r.amount),["47.6251","47.625"]);
  assert.doesNotThrow(()=>JSON.stringify(local));
  const serverId=randomUUID();
  let next=acknowledge(s,journey,serverId,"v1");
  assert.equal(next.pending[1].body.title,tripId);
  assert.ok(next.pending.every(p=>p.body.tripId===serverId));
  assert.equal(project(next,trips).packing[0].tripId,serverId);
  next=acknowledge(next,next.pending[0],randomUUID(),"v2");
  const paid=randomUUID();
  next=acknowledge(next,next.pending[0],paid,"v3");
  assert.equal(next.pending[0].version,"v3");
  const byTrip=finance+"?tripId="+serverId+"&period=all";
  assert.equal(project(next,byTrip).budgets[0].usage.spent,"95.2501");
  assert.equal(project(next,byTrip).expenses[0].id,paid);
  next.pending.push(op(finance+"?kind=expense&id="+paid,{},"DELETE",paid));
  assert.equal(project(next,total).budgets[0].usage.spent,"0");
  assert.deepEqual(project(next,total).expenses,[]);
  assert.throws(()=>validate(s,{...payment,body:{...payment.body,splitMethod:"percent",distribution:{[user]:40,[partner]:50}}}),/100%/);
});

test("offline recurrence keeps the anchor when editing one instance and cutting future dates",()=>{
  const range=calendar+"?from=2026-03-01&to=2026-03-05";
  const event=op(calendar,{title:"Обед",startsAt:"2026-03-01T10:00:00.000Z",scope:"couple",recurrence:{frequency:"daily",interval:1}});
  const s=space(event);
  const rows=project(s,range).events;
  assert.equal(rows.length,4);
  const splitAt=rows[1].occurrenceStart;
  s.pending.push(op(calendar,{...event.body,title:"Встреча",startsAt:"2026-03-02T13:00:00Z",editScope:"one",splitAt},"PATCH",event.id));
  const edited=project(s,range).events;
  assert.equal(edited.length,4);
  assert.equal(edited.find(r=>r.title==="Встреча").seriesOccurrenceStart,splitAt);
  s.pending.push(op(calendar+"?id="+event.id+"&scope=future&occurrenceStart="+rows[2].occurrenceStart,{},"DELETE",event.id));
  assert.equal(project(s,range).events.length,2);
  assert.throws(()=>validate(s,{...event,body:{...event.body,url:"javascript:alert(1)"}}),/HTTP/);
});

test("offline lists, tasks, checklists and habit completions survive replay without changing the source",()=>{
  const list=op(lists,{name:"Дома"});
  const task=op(entries,{kind:"collection",collectionCategory:"task",title:"Полив",details:{taskListId:list.id,checklist:[{text:"Розы",done:false}]}});
  const toggle=op(entries,{id:task.id,action:"toggle-checklist",index:0},"PATCH",task.id);
  const habit=op(entries,{kind:"habit",title:"Зарядка"});
  const done=op(entries,{id:habit.id,action:"toggle-habit-completion",completionDate:"2026-03-01"},"PATCH",habit.id);
  const s=space(list,task,toggle,habit,done);
  s.pages[entries+"?kind=collection"]=page({entries:[]});
  s.pages[lists]=page({lists:[]});
  const next=acknowledge(s,list,randomUUID(),"v1");
  const tasks=project(next,entries+"?kind=collection&category=task").entries;
  assert.equal(tasks.length,1);
  assert.equal(project(next,lists).lists[0].taskCount,1);
  assert.equal(project(next,lists).lists[0].completedCount,1);
  assert.equal(tasks[0].taskListId,next.aliases[list.id]);
  assert.ok(tasks[0].details.checklist[0].done);
  assert.equal(task.body.details.checklist[0].done,false);
  assert.equal(project(next,entries+"?kind=habit").habitCompletions[0].userId,user);
  next.pending.push({...done,key:randomUUID()});
  assert.equal(project(next,entries+"?kind=habit").habitCompletions.length,0);
});

const file=(name,type)=>({slot:randomUUID(),size:2400,type,name,saved:Date.now()});
test("trip, album and booking aliases move encrypted media and dependent edits to the server IDs",()=>{
  const journey={...op(trips,{title:"На море",cities:[],startsOn:"2027-06-02",endsOn:"2027-06-10"}),localAlbumId:randomUUID()};
  const booking=op(items,{type:"booking",tripId:journey.id,title:"Поезд"});
  const ticket={...op(filesFor(booking.id),{}),upload:file("ticket.pdf","application/pdf")};
  const image={...op(photos,{albumId:journey.localAlbumId,visibility:"shared",caption:"У моря"}),upload:file("sea.png","image/png")};
  const edit=op(photos,{id:image.id,isFavorite:true},"PATCH",image.id);
  let s=space(journey,booking,ticket,image,edit);
  for(const path of [trips,albums,photos,ticket.path]) s.pages[path]=page(project(s,path,[]));
  const lookup=(album)=>project(s,photos+"?albumId="+album).photos;
  assert.equal(lookup(journey.localAlbumId)[0].isFavorite,true);
  assert.equal(project(s,albums).albums[0].photoCount,1);
  assert.equal(project(s,ticket.path).attachments[0].fileName,"ticket.pdf");
  assert.deepEqual(discard(s,journey.key).pending,[]);
  assert.deepEqual(discard(s,booking.key).pending,[journey,image,edit]);
  const tripId=randomUUID(), albumId=randomUUID(),bookingId=randomUUID(),attachmentId=randomUUID();
  s=acknowledge(s,journey,tripId,"t1",albumId);
  assert.equal(s.pending[2].body.albumId,albumId);
  assert.equal(project(s,trips).trips[0].albumId,albumId);
  s=acknowledge(s,s.pending[0],bookingId,"b1");
  assert.equal(s.pending[0].path,filesFor(bookingId));
  s=acknowledge(s,s.pending[0],attachmentId,"a1");
  assert.equal(project(s,filesFor(bookingId)).attachments[0].id,attachmentId);
  assert.equal(s.media[mediaPath({...ticket,id:attachmentId})].slot,ticket.upload.slot);
  s=acknowledge(s,s.pending[0],image.id,"p1");
  assert.equal(s.pending[0].version,"p1");
  assert.equal(lookup(albumId)[0].isFavorite,true);
  assert.equal(s.media[mediaPath(image)].slot,image.upload.slot);
  const remove=op(photos+"?id="+image.id,{},"DELETE",image.id);
  s=acknowledge(s,s.pending[0],image.id,"p2");
  s=acknowledge(s,remove,image.id);
  assert.equal(s.media[mediaPath(image)],undefined);
  assert.equal(lookup(albumId).length,0);
});

test("media cache evicts old confirmed copies without dropping pending uploads",()=>{
  const upload={...op(photos,{visibility:"private"}),upload:file("a.jpg","image/jpeg")};
  let s=space(upload);
  for(let i=0;i<5;i++) s=cacheFile(s,photos+"/"+i,{...file("b.jpg","image/jpeg"),size:40*1024*1024,saved:i});
  assert.equal(Object.keys(s.media).length,3);
  assert.equal(s.media[photos+"/0"],undefined);
  assert.equal(s.pending[0].upload.slot,upload.upload.slot);
  assert.equal(project(s,photos+"?scope=shared").photos.length,0);
  assert.equal(project(s,photos+"?scope=private").photos[0].id,upload.id);
});
