import {randomBytes,randomUUID} from "node:crypto";
import {expect,test,type BrowserContext} from "@playwright/test";
import {api,registerAndVerify} from "./local-accounts";

const origin="https://two.test:13443";
const sink="http://push-sink:8765";
const devicePath="/api/notifications/push-subscription";
const remind="/api/calendar/remind",events="/api/calendar/events",dates="/api/couples/birthdays";
type Row=Record<string,string>;
const createDevice=async(ctx:BrowserContext,id:string=randomUUID())=>{
  const subscription={endpoint:sink+"/push/"+id,keys:{auth:randomBytes(16).toString("base64url"),p256dh:randomBytes(65).toString("base64url")}};
  await api(ctx,"POST",devicePath,{subscription});
  return id;
};
const received=async(id:string)=>await (await fetch(sink+"/partner/"+id)).json();
const tick=async(ctx:BrowserContext)=>{
  // The supervisor also owns a fast chat lane. 409 means this POST did not
  // run the full worker. Acknowledge a real, completed tick before inspecting devices.
  const deadline=Date.now()+15000;
  for (;;) {
    const response=await ctx.request.post(origin+"/api/internal/notification-delivery",{headers:{authorization:"Bearer "+process.env.NOTIFICATION_WORKER_SECRET}});
    if(response.status()!==409 || Date.now()>deadline) {
      expect(response.status()).toBe(200);
      expect((await response.json()).ok).toBe(true);
      return;
    }
    await new Promise(resolve=>setTimeout(resolve,200));
  }
};
const pair=async(a:BrowserContext,b:BrowserContext)=>{
  const space=await api(a,"POST","/api/couples/create",{name:"Двое"},201);
  await api(b,"POST","/api/couples/join",{token:new URL((space.data.invite as Row).link).pathname.split("/").at(-1)});
};
const dinner={scope:"couple",title:"Ужин вдвоём",startsAt:"2026-12-18T16:30:00.000Z",endsAt:"2026-12-18T18:00:00.000Z",
  category:"date",location:"Скрытый адрес",description:"Только в приложении",timeZone:"Europe/Moscow",
  recurrence:{frequency:"none",interval:1},allDay:false,reminders:[]};
async function save(ctx:BrowserContext,input:object={}) {
  const row=await api(ctx,"POST",events,{...dinner,...input},201);
  return (row.data.event as Row).id;
}
const contact={relation:"mother",name:"Ольга",day:7,month:1,year:null,visibility:"partner",showInCalendar:true,remindersEnabled:false};
const people=async(ctx:BrowserContext)=>(await api(ctx,"GET",dates)).data.people as Row[];
const calendar=async(ctx:BrowserContext)=>(await api(ctx,"GET",events+"?from=2026-12-01&to=2027-03-02")).data.events as Row[];
const send=(ctx:BrowserContext,eventId:string,occurrenceId=dinner.startsAt,status=202)=>
  api(ctx,"POST",remind,{eventId,occurrenceId,requestId:randomUUID()},status);
const click=async(ctx:BrowserContext,tag:string)=>(await api(ctx,"GET","/api/notifications?reminder="+tag)).data.target;

test("two local iPhone calendars import matching shared dates once",async({page,browser})=>{
  const a=page.context();
  const b=await browser.newContext({baseURL:origin,ignoreHTTPSErrors:true,serviceWorkers:"block"});
  try {
    await registerAndVerify(a,"Саша");
    await registerAndVerify(b,"Настя");
    await pair(a,b);
    const data=await Promise.all([a,b].map(async ctx=>(await api(ctx,"GET",events+"?from=2026-12-01&to=2027-01-02&apple=shared")).data));
    const add=async(ctx:BrowserContext,index:number,mode="couple",title="Ужин вдвоём")=>{
      const {userId,pairId,participants}=data[index];
      const items=[{uid:randomUUID(),title,start:dinner.startsAt,end:dinner.endsAt,allDay:false,timeZone:"Europe/Moscow"},
        {uid:randomUUID(),title:"Выходной",allDay:true,start:"2026-12-28T00:00:00.000Z",end:"2026-12-29T00:00:00.000Z",timeZone:"UTC"}];
      return (await api(ctx,"POST","/api/calendar/sync",{action:"import",userId,pairId,participants,mode,items})).data;
    };
    const [first,second]=await Promise.all([add(a,0),add(b,1,"couple","УЖИН   вдвоём")]);
    expect(Number(first.added)+Number(second.added)).toBe(2);
    expect(first.links).toEqual(second.links);
    expect((await add(b,1,"private")).added).toBe(2);
    expect((await add(a,0,"couple","Другое событие")).added).toBe(1);
    const snapshot=(await api(b,"GET",events+"?from=2026-12-01&to=2027-01-02&apple=shared")).data.items as Row[];
    expect(snapshot.filter(row=>row.title==="Выходной").map(row=>row.end)).toEqual(["2026-12-29T00:00:00.000Z"]);
  } finally { await b.close(); }
});

test("calendar partner: legacy child, two mothers, privacy, real push sink and calendar deep link",async({page,browser},info)=>{
  test.setTimeout(110000);
  const a=page.context();
  const b=await browser.newContext({baseURL:origin,ignoreHTTPSErrors:true,serviceWorkers:"block"});
  try {
    await registerAndVerify(a,"Саша");
    await registerAndVerify(b,"Настя");
    await pair(a,b);
    const child=(await api(a,"POST","/api/couples/milestones",{action:"child",date:"2020-02-29",name:"Лёва"},201)).data.child as Row;
    const viewer=(await api(b,"GET",dates)).data.viewer;
    const mother={...contact,relativeOfId:viewer,requestId:randomUUID()};
    const result=await api(b,"POST",dates,mother,201);
    expect((await api(b,"POST",dates,mother)).data.id).toBe(result.data.id);
    await api(b,"POST",dates,{...mother,day:31,month:2},400);
    const db=await api(a,"GET",dates);
    const id=await save(a);
    await send(a,id,dinner.startsAt,404);
    const da=await createDevice(a),db1=await createDevice(b);
    await api(b,"GET","/api/notifications",undefined,200,{"X-Two-Time-Zone":"Europe/Moscow"});
    await api(b,"POST","/api/notifications",{action:"partner-details",enabled:true});
    const compact=info.project.name==="webkit-compact-mobile";
    if(compact)await page.setViewportSize({width:320,height:780});
    const layout=async()=>expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
    await page.goto("/space?tab=profile&section=we");
    const panel=page.getByRole("region",{name:"Дни рождения"});
    await expect(panel).toContainText("Мама · Со стороны партнёра",{timeout:15000});
    await panel.getByRole("button",{name:"Добавить",exact:true}).click();
    const dialog=page.getByRole("dialog").last();
    await dialog.getByLabel("Имя",{exact:true}).fill("Ирина");
    await dialog.getByLabel("Кем приходится").selectOption("mother");
    await dialog.getByLabel("С чьей стороны").selectOption(String(db.data.viewer));
    await dialog.getByLabel("День",{exact:true}).fill("7");
    await dialog.getByLabel("Месяц",{exact:true}).fill("1");
    await layout();
    await dialog.screenshot({path:info.outputPath("birthday-form.png"),scale:"css"});
    await dialog.getByRole("button",{name:"Сохранить"}).click();
    await expect(panel).toContainText("Мама · С моей стороны");
    await expect(panel).toContainText("Лёва");
    await layout();
    await panel.evaluate(el=>el.scrollIntoView({block:"center",behavior:"instant"}));
    await panel.screenshot({path:info.outputPath("birthday-list.png"),scale:"css"});
    const mine=(await people(a)).find(p=>p.name==="Ирина")!;
    expect((await people(b)).filter(p=>p.relation==="mother")).toHaveLength(2);
    for (const relation of ["friend_m","friend_m","friend_f","brother","sister","other"]) {
      await api(a,"POST",dates,{...contact,name:"Саша",relation,requestId:randomUUID(),customLabel:"Крёстная"},201);
    }
    expect((await people(b)).filter(p=>p.relation==="friend_m")).toHaveLength(2);
    expect((await people(b)).find(p=>p.relation==="other")?.customLabel).toBe("Крёстная");
    expect(((await api(a,"GET","/api/couples/milestones")).data.children as Row[]).map(c=>c.id)).toEqual([child.id]);
    const date="2027-01-07T00:00:00.000Z";
    const auto="auto-birthday-"+mine.id+"-2027-01-07";
    const rows=await calendar(b);
    expect(rows.filter(e=>e.id===auto)).toHaveLength(1);
    expect(rows.find(e=>e.id===auto)?.title).toBe("День рождения · Ирина");
    expect(rows.find(e=>e.id.includes(child.id))?.occurrenceStart).toBe("2027-02-28T00:00:00.000Z");
    const milestones="/api/couples/milestones";
    const legacy={action:"child",kind:"custom",id:child.id,date:"2020-02-29",name:"Лёва",title:"",sensitive:false,showOnHome:false};
    const privateChild={...(await people(a)).find(p=>p.id===child.id),visibility:"private",
      relativeOfId:db.data.viewer,remindersEnabled:false,showInCalendar:false};
    await api(a,"PATCH",dates,privateChild);
    await api(a,"PATCH",milestones,legacy);
    expect((await people(a)).find(p=>p.id===child.id)).toMatchObject(privateChild);
    expect((await api(b,"GET",milestones)).data.children).toEqual([]);
    await api(b,"PATCH",milestones,{...legacy,showInCalendar:true},404);
    await api(a,"PATCH",milestones,{...legacy,showInCalendar:true});
    expect((await people(a)).find(p=>p.id===child.id)).toMatchObject({...privateChild,showInCalendar:true});
    await api(a,"PATCH",milestones,{...legacy,id:mine.id,showInCalendar:true},404);
    await api(a,"DELETE",milestones+"?type=child&id="+mine.id,undefined,404);
    expect((await people(a)).find(p=>p.id===mine.id)).toEqual(mine);
    await page.goto("/space?tab=calendar&event="+id+"&eventDate="+dinner.startsAt);
    const card=page.locator(".calendar-event-card").filter({hasText:dinner.title});
    await expect(card).toHaveCount(1,{timeout:15000});
    await card.scrollIntoViewIfNeeded();
    await layout();
    await card.screenshot({path:info.outputPath("calendar-event.png"),scale:"css"});
    const button=card.getByRole("button",{name:"Напомнить партнёру"});
    let lost="";
    await page.route("**/api/calendar/remind",async route=>{
      const key=route.request().postDataJSON().requestId;
      if (!lost) {
        lost=key;
        expect((await route.fetch()).status()).toBe(202);
        return route.abort("failed");
      }
      expect(key).toBe(lost);
      return route.continue();
    });
    if (info.project.use.hasTouch) await button.tap(); else await button.click();
    await expect(card).toContainText("Не удалось подтвердить отправку");
    await card.getByRole("button",{name:"Повторить"}).click();
    await expect(card).toContainText("Напоминание в очереди");
    await send(a,id,dinner.startsAt,429);
    await tick(a);
    await expect.poll(async()=> (await received(db1)).count).toBe(1);
    const payload=await received(db1);
    expect(payload.title).toBe("TWO · Напоминание о событии");
    expect(payload.body).toMatch(/Ужин вдвоём · 18 декабря 2026 г. в 19:30/u);
    expect(payload.url).toBe("/space?tab=calendar&reminder="+payload.tag);
    expect((await received(da)).count).toBe(0);
    expect(await click(a,payload.tag)).toBeNull();
    const other=await b.newPage();
    await other.goto(origin+payload.url);
    await expect(other.locator(".calendar-event-card").filter({hasText:dinner.title})).toBeVisible({timeout:15000});
    await expect(other).toHaveURL(new RegExp("event="+id));
    await send(b,id);
    await send(a,auto,date);
    await tick(b);
    const neutral=await received(da);
    expect(neutral.body).toBe("У вас новое напоминание.");
    const birthPush=await received(db1);
    expect(birthPush.count).toBe(2);
    expect(birthPush.body).toMatch(/^День рождения · Ирина · 7 января 2027 г., весь день$/u);
    expect(await click(b,birthPush.tag)).toMatchObject({event:auto,eventDate:date});
    await api(a,"PATCH",dates,{...mine,relativeOfId:null});
    expect(await click(b,birthPush.tag)).toMatchObject({event:auto,eventDate:date});
    const hidden=(await api(a,"POST",dates,{...contact,requestId:randomUUID(),name:"Вера"},201)).data.id;
    await send(a,"auto-birthday-"+hidden+"-2027-01-07",date);
    await api(a,"PATCH",dates,{...contact,id:hidden,name:"Вера",visibility:"private"});
    await tick(b);
    expect((await received(db1)).count).toBe(2);
    await api(a,"PATCH",dates,{...mine,visibility:"private"});
    expect((await calendar(a)).find(e=>e.id===auto)).toMatchObject({scope:"personal",visibility:"private",canRemind:false});
    expect((await people(b)).some(p=>p.id===mine.id)).toBe(false);
    expect((await calendar(b)).some(p=>p.id===auto)).toBe(false);
    expect(await click(b,birthPush.tag)).toBeNull();
    await send(a,auto,date,404);
    await other.goto(origin+birthPush.url);
    await expect(other.getByText("Событие больше недоступно.")).toBeVisible();
    await api(a,"DELETE",dates,{id:mine.id,relation:"mother"});
    expect((await people(a)).some(p=>p.id===mine.id)).toBe(false);
    await api(a,"DELETE",events+"?id="+id);
    expect(await click(b,payload.tag)).toBeNull();
    // Render only the actual synthetic payload. This is not a screenshot of iOS.
    await other.setContent('<main style="width:330px;font:15px system-ui;background:#f8f6f0;color:#153a2e;padding:22px;border-radius:20px"><small>Локальный Push Sink</small><h3></h3><div></div></main>');
    await other.locator("main").evaluate((el,p)=>{el.querySelector("h3")!.textContent=p.title;el.querySelector("div")!.textContent=p.body;},payload);
    await other.locator("main").screenshot({path:info.outputPath("push-preview.png")});
  } finally {await b.close();}
});

test("calendar partner concurrency, device leases, exceptions and membership replacement",async({page,browser})=>{
  test.setTimeout(180000);
  const a=page.context();
  const [a2,b,b2,c,d]=await Promise.all(Array.from({length:5},()=>browser.newContext({baseURL:origin,ignoreHTTPSErrors:true})));
  try {
    const aa=await registerAndVerify(a,"Анна");
    const bb=await registerAndVerify(b,"Борис");
    await registerAndVerify(c,"Катя");await registerAndVerify(d,"Денис");
    await pair(a,b);await pair(c,d);
    await api(a2,"POST","/api/auth/login",aa);await api(b2,"POST","/api/auth/login",bb);
    const devices=await Promise.all([a,a2,b,b2,c,d].map(ctx=>createDevice(ctx)));
    const counts=()=>Promise.all(devices.map(async id=>(await received(id)).count));
    const id=await save(a);
    const ref={eventId:id,occurrenceId:dinner.startsAt,requestId:randomUUID()};
    const raw=async(ctx:BrowserContext,data:object)=>(await ctx.request.post(origin+remind,{data,headers:{origin},timeout:60000})).status();
    expect(await raw(a,{...ref,recipientId:"forged"})).toBe(400);
    expect((await a.request.post(origin+remind,{data:ref,headers:{origin:"https://other.invalid"}})).status()).toBe(403);
    await send(c,id,dinner.startsAt,404);
    await send(a,await save(a,{scope:"personal"}),dinner.startsAt,404);
    const burst=await Promise.all(Array.from({length:60},(_,i)=>raw(i%2?a:a2,ref)));
    expect(burst.filter(n=>n===202)).toHaveLength(1);
    expect(burst.filter(n=>n===200)).toHaveLength(59);
    const second=await save(a,{title:"Встреча"});
    expect(await raw(a,{...ref,eventId:second})).toBe(409);
    const burst2=await Promise.all(Array.from({length:60},(_,i)=>raw(i%2?a:a2,{...ref,eventId:second,requestId:randomUUID()})));
    expect(burst2.filter(n=>n===202)).toHaveLength(1);
    expect(burst2.filter(n=>n===429)).toHaveLength(59);
    await send(b,id);
    await tick(a);
    await expect.poll(counts).toEqual([1,1,2,2,0,0]);
    const tag=(await received(devices[2])).tag;
    expect(await raw(a,ref)).toBe(200);
    const repeat=await save(a,{recurrence:{frequency:"daily",interval:1}});
    const later="2026-12-19T16:30:00.000Z";
    const moved="2026-12-20T13:30:00.000Z";
    await api(a,"PATCH",events,{...dinner,id:repeat,startsAt:moved,endsAt:"2026-12-20T14:00:00.000Z",editScope:"one",splitAt:later});
    await send(a,repeat,later,404);
    await send(a,repeat,later+"@"+moved);
    await tick(a);
    await expect.poll(counts).toEqual([1,1,3,3,0,0]);
    const movedTag=(await received(devices[3])).tag;
    expect(await click(b,movedTag)).toMatchObject({event:repeat,eventDate:moved,instance:later});
    await api(b,"DELETE",events+"?id="+repeat+"&scope=one&occurrenceStart="+later);
    expect(await click(b,movedTag)).toBeNull();
    await send(a,repeat,later+"@"+moved,404);
    const simulate=async(index:number,status:number)=>expect((await fetch(sink+"/simulate/"+status+"/"+devices[index],{method:"POST"})).status).toBe(204);
    await simulate(3,503);
    await send(a,repeat);
    await tick(a);
    await expect.poll(counts).toEqual([1,1,4,3,0,0]);
    await expect.poll(async()=>{await tick(a);return counts();},{intervals:[3000],timeout:48000}).toEqual([1,1,4,4,0,0]);
    expect(await raw(a,ref)).toBe(200);
    await simulate(0,404);await simulate(1,410);
    await send(b,second);await tick(b);
    for (const [index,ctx] of [a,a2].entries()) {
      expect((await api(ctx,"POST",devicePath,{action:"status",endpoint:sink+"/push/"+devices[index]})).data.registered).toBe(false);
    }
    await send(a,await save(a,{title:"Проверка сессии"}));
    await api(b2,"POST","/api/auth/logout",{});
    await createDevice(c,devices[2]);
    await tick(a);
    expect(await counts()).toEqual([1,1,4,4,0,0]);
    await createDevice(b,devices[2]);
    await send(a,await save(a,{title:"Старый состав"}));
    await api(b,"POST","/api/couples/leave",{});
    expect(await click(b,tag)).toBeNull();
    await api(c,"POST","/api/couples/leave",{});
    for(const next of [c,b]){
      const invite=await api(a,"POST","/api/couples/invite",{});
      await api(next,"POST","/api/couples/join",{token:new URL(String(invite.data.link)).pathname.split("/").at(-1)});
      expect(await click(next,tag)).toBeNull();
      expect(await raw(a,ref)).toBe(409);
      if(next===c)await api(c,"POST","/api/couples/leave",{});
    }
    await tick(a);
    expect(await counts()).toEqual([1,1,4,4,0,0]);
  }finally{await Promise.all([a2,b,b2,c,d].map(ctx=>ctx.close()));}
});
