// Run only in the isolated local Playwright service. Switch the app container
// at each SWITCH line, retaining Caddy, its CA, the browser, DB and storage.
import {chromium, webkit} from "@playwright/test";
import {createHash, randomBytes, randomUUID} from "node:crypto";
import {setTimeout as delay} from "node:timers/promises";
import {connect} from "node:tls";
import sharp from "sharp";

const origin="https://two.test:13443", mail="http://mailpit:8025";
if (process.env.TWO_E2E_DOCKER!=="1" || process.env.TWO_E2E_APP_URL!==origin || process.env.TWO_E2E_MAILPIT_URL!==mail) throw Error("local only");
const engine=process.argv[2]==="webkit"?webkit:chromium;
let stage="start";
function check(ok){if(!ok)throw Error("check");}
function step(label){console.log("CHECK",label);stage=label;}
async function until(task,ms=30000){
  const end=Date.now()+ms;
  do {try{if(await task())return;}catch{}await delay(250);}while(Date.now()<end);
  throw Error("wait");
}
async function request(context,path,data,status=200){
  const res=await context.request.fetch(origin+path,{method:data?"POST":"GET",headers:{origin},data});
  if(res.status()!==status)throw Error("status-"+res.status());
  return res.headers()["content-type"]?.includes("json")?res.json():null;
}
async function register(ctx){
  const email="two-pwa-"+randomUUID()+"@example.invalid";
  await request(ctx,"/api/auth/register",{email,password:randomBytes(18).toString("base64url")+"!Aa7",displayName:"Проверка PWA"},202);
  let token;
  await until(async()=>{
    const messages=(await (await fetch(mail+"/api/v1/messages?limit=100")).json()).messages;
    const message=messages.find(item=>JSON.stringify(item).includes(email));
    if(!message)return false;
    const data=await (await fetch(mail+"/api/v1/message/"+message.ID)).json();
    token=JSON.stringify(data).match(/token=([a-f0-9]{64})/)?.[1];
    return !!token;
  });
  await request(ctx,"/api/auth/verify-email",{token});
}
async function server(){
  const res=await fetch(origin+"/sw.js",{method:"HEAD",signal:AbortSignal.timeout(3500)});
  if(!res.ok)throw Error("worker");
  return res.headers.get("x-two-build")||"legacy";
}
async function change(name,before){
  console.log("SWITCH",name);
  let id;
  await until(async()=>{id=await server();return id!==before;},300000);
  console.log("SERVER",id);
  return id;
}
const current=page=>page.evaluate(()=>document.documentElement.dataset.twoBuild||"legacy");
const wake=page=>page.evaluate(()=>document.dispatchEvent(new Event("visibilitychange")));
async function ready(page,id){
  await page.waitForFunction(target=>(document.documentElement.dataset.twoBuild||"legacy")===target &&
    !!navigator.serviceWorker.controller && !!document.querySelector("main.app-shell"),id,{timeout:35000,polling:300});
  check(!await page.getByText(/Вышла новая версия|Доступно обновление приложения/).count());
  check(!await page.getByRole("button",{name:"Обновить",exact:true}).count());
}
// Chromium's SW installer uses a separate certificate verifier. Trust only
// the leaf key validated via the stand's Caddy CA in this ephemeral process.
const pin=await new Promise((resolve,reject)=>{
  const socket=connect(13443,"two.test",{servername:"two.test"},()=>{
    const key=socket.getPeerX509Certificate().publicKey.export({type:"spki",format:"der"});
    socket.end();
    resolve(createHash("sha256").update(key).digest("base64"));
  });
  socket.on("error",reject);
});
const browser=await engine.launch({args:engine===chromium?["--ignore-certificate-errors-spki-list="+pin]:[]});
let watchdog=0;
const guard=setInterval(()=>{if(++watchdog>13){console.error("FAIL timeout",stage);process.exit(1);}},30000);
try {
  const options={serviceWorkers:"allow",locale:"ru-RU",timezoneId:"Europe/Moscow",viewport:{width:430,height:932}};
  const ctx=await browser.newContext(options);
  const partner=await browser.newContext(options);
  const errors=[];
  ctx.on("page",p=>p.on("pageerror",error=>{
    const type=["Error","TypeError","AbortError","NetworkError","SyntaxError"].includes(error.name)?error.name:"other";
    const kind=/fetch|network|load failed/i.test(error.message)?"network":/react/i.test(error.message)?"react":"other";
    console.log("OBS pageerror",stage,type,kind,error.stack?.match(/\b[a-f0-9]{10,}\.js:\d+:\d+/g)?.slice(0,2).join(" ")??"");
    errors.push(type);
  }));
  ctx.setDefaultTimeout(18000);
  const page=await ctx.newPage();
  const home=origin+"/space";
  const legacy=await server();
  step("install worker on sign-in screen");
  await page.goto(origin+"/auth",{waitUntil:"domcontentloaded"});
  await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
  step("synthetic accounts");
  await register(ctx);await register(partner);
  const space=await request(ctx,"/api/couples/create",{name:"Проверка PWA"},201);
  await request(partner,"/api/couples/join",{token:new URL(space.invite.link).pathname.split("/").at(-1)});
  const chats="/api/messaging/conversations";
  const {id}= (await request(ctx,chats+"/couple",{})).data;
  const {hint}=(await request(ctx,chats)).data.items.find(chat=>chat.id===id);
  check(!!hint);
  const push="/api/notifications/push-subscription";
  const subscription={endpoint:"http://push-sink:8765/push/"+randomUUID(),keys:{auth:randomBytes(16).toString("base64url"),p256dh:randomBytes(65).toString("base64url")}};
  await request(ctx,push,{subscription});
  const config=await request(ctx,push);
  // The isolated network cannot reach APNs/FCM. Only simulate the browser's
  // push provider. Use the actual worker, registration and subscription API.
  await ctx.addInitScript(({subscription,key,origin})=>{
    // Playwright also runs init scripts on the initial, insecure about:blank.
    if (location.origin !== origin) return;
    const bytes=Uint8Array.from(atob(key.replace(/-/g,"+").replace(/_/g,"/")),c=>c.charCodeAt(0));
    const sub={...subscription,options:{applicationServerKey:bytes.buffer},toJSON:()=>subscription,
      unsubscribe:async()=>{localStorage.setItem("test:removed","1");return true;}};
    class PushManager {
      getSubscription(){return Promise.resolve(localStorage.getItem("test:removed")?null:sub);}
      subscribe(){localStorage.setItem("test:created","1");return Promise.resolve(sub);}
    }
    Object.defineProperty(window,"PushManager",{configurable:true,value:PushManager});
    Object.defineProperty(ServiceWorkerRegistration.prototype,"pushManager",{configurable:true,value:new PushManager()});
    Object.defineProperty(window,"Notification",{configurable:true,value:{permission:"granted",
      requestPermission:async()=>{localStorage.setItem("test:prompt","1");return "granted";}}});
  },{subscription,key:config.publicKey,origin});
  const subscribed=async()=>check((await request(ctx,push,{action:"status",endpoint:subscription.endpoint})).registered);
  if(legacy==="legacy"){
    step("3.4.4 controlled document");
    check(await current(page)===legacy);
    await request(ctx,"/api/auth/me");
    step("3.4.4 registered");
    check(await page.evaluate(()=>navigator.serviceWorker.controller?.scriptURL===location.origin+"/sw.js"));
    await change("A",legacy);
    step("first reopen without clicking legacy update UI");
    await page.close();
  } else await page.close();
  const a=await server();
  check(a!=="legacy");
  const calendar=await ctx.newPage();
  await calendar.goto(home+"?tab=calendar",{waitUntil:"domcontentloaded"});
  step("3.4.10 calendar");
  await calendar.locator('[aria-controls="calendar-period"]').click();
  await calendar.locator("#calendar-year").waitFor();
  step("3.4.10 controller");
  await ready(calendar,a);
  step("leap day");
  await calendar.locator("#calendar-year").selectOption("2028");
  await calendar.waitForFunction(()=>document.querySelector("#calendar-year")?.value==="2028");
  await calendar.locator("#calendar-month").selectOption("1");
  await calendar.locator('button[aria-label^="29.02.2028"]').click();
  await calendar.evaluate(()=>localStorage.setItem("two.notificationHint.dismissed","1"));
  await subscribed();
  step("profile settings");
  const profile=await ctx.newPage();
  await profile.goto(home+"?tab=profile&settings=1",{waitUntil:"domcontentloaded"});
  await ready(profile,a);
  step("profile version");
  await profile.getByText("Версия приложения 3.4.10").waitFor();
  step("draft, active upload, shopping");
  const chat=await ctx.newPage();
  await chat.goto(home+"?tab=chats&conversation="+id,{waitUntil:"domcontentloaded"});
  await ready(chat,a);
  const draft=chat.getByLabel("Сообщение",{exact:true});
  await draft.fill("Проверка обновления");
  const list=(await request(ctx,"/api/couples/shopping-lists",{name:"Покупки PWA"},201)).list;
  const shopping=await ctx.newPage();
  await shopping.goto(home+"?tab=collection&module=shopping&shopping="+list.id,{waitUntil:"domcontentloaded"});
  await ready(shopping,a);
  await shopping.getByRole("heading",{name:list.name}).waitFor();
  await shopping.getByRole("button",{name:/Добавить товар/}).click();
  await shopping.locator('[role="dialog"] input').first().fill("Товар PWA");
  const photo=await ctx.newPage();
  await photo.goto(home+"?tab=memories",{waitUntil:"domcontentloaded"});
  await ready(photo,a);

  await photo.getByRole("button",{name:"Добавить фото",exact:true}).first().click();
  const bytes=await sharp({create:{width:120,height:120,channels:3,background:"#354"}}).png().toBuffer();
  await photo.locator("#couple-photo-file").setInputFiles({name:"update.png",mimeType:"image/png",buffer:bytes});
  // Hold the real signed upload at the XHR boundary until the switch.
  await photo.evaluate(()=>{
    const send=XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.send=function(data){
      window.resumePhoto=()=>send.call(this,data);
    };
  });
  await photo.getByRole("button",{name:"Загрузить фотографию",exact:true}).click();
  if(await photo.locator(".two-confirmation").count()) await photo.getByRole("button",{name:"Загрузить фото",exact:true}).click();
  await until(()=>photo.evaluate(()=>!!window.resumePhoto));
  const navigations=new Map();
  for(const p of [calendar,profile,shopping,photo,chat]){
    navigations.set(p,0);
    p.on("request",r=>{if(r.isNavigationRequest() && r.frame()===p.mainFrame())navigations.set(p,navigations.get(p)+1);});
  }
  await ctx.setOffline(true);
  const b=await change("B",a);
  step("offline retains A, then online and foreground");
  await wake(chat);
  check(await current(chat)===a && await draft.inputValue()==="Проверка обновления");
  await ctx.setOffline(false);
  await calendar.bringToFront();
  await wake(calendar);
  await ready(calendar,b);
  await calendar.locator('button[aria-label^="29.02.2028"][aria-pressed=true]').waitFor();
  await profile.bringToFront();
  await wake(profile);
  await ready(profile,b);
  await profile.getByText("Версия приложения 3.4.10").waitFor();
  check(await profile.evaluate(()=>localStorage.getItem("two.notificationHint.dismissed")==="1"));
  await subscribed();
  step("photo survives B until commit");
  await photo.bringToFront();await wake(photo);
  await delay(2000);
  check(await current(photo)===a && navigations.get(photo)===0);
  const received=photo.waitForResponse(r=>r.url().endsWith("/api/couples/photos")&&r.request().method()==="POST"&&r.request().postDataJSON().action==="complete");
  await photo.evaluate(()=>window.resumePhoto());
  check((await received).ok());
  await ready(photo,b);
  await photo.locator('[data-space-tab="memories"] img').first().waitFor();
  step("draft deferred, send, same conversation");
  await chat.bringToFront();await wake(chat);
  await delay(2000);
  check(await draft.inputValue()==="Проверка обновления" && navigations.get(chat)===0);
  await chat.getByRole("button",{name:"Отправить",exact:true}).click();
  await ready(chat,b);
  await chat.getByText("Проверка обновления",{exact:true}).first().waitFor();
  check(chat.url().includes("conversation="+id));
  step("shopping editor deferred, list retained");
  await shopping.bringToFront();await wake(shopping);
  check(navigations.get(shopping)===0);
  await shopping.locator('[role="dialog"] form button:not([type=button])').last().click();
  await ready(shopping,b);
  await shopping.getByText("Товар PWA",{exact:true}).first().waitFor();
  check(shopping.url().includes("shopping="+list.id));
  await delay(2200);
  for (const n of navigations.values())check(n===1);
  step("push routes, no private cache");
  const start=new Date(Date.now()+3*86400000);
  start.setUTCMinutes(0,0,0);
  const ev=(await request(ctx,"/api/calendar/events",{scope:"couple",title:"Встреча PWA",startsAt:start.toISOString(),category:"other",timeZone:"Europe/Moscow",recurrence:{frequency:"none",interval:1},allDay:false,reminders:[60]},201)).event;
  const tag="two-"+createHash("sha256").update("calendar:"+ev.id+":"+start.toISOString()+":60").digest("hex").slice(0,24);
  const click=await ctx.newPage();
  await click.goto(home+"?tab=calendar&reminder="+tag);
  await click.locator(".calendar-selected-day").getByText("Встреча PWA",{exact:true}).waitFor();
  await click.goto(home+"?tab=chats&push="+hint);
  await click.getByLabel("Сообщение",{exact:true}).waitFor();
  check(click.url().includes("conversation="+id));
  check(await click.evaluate(async()=>{
    const cache=await caches.open("two-public-static-v4");
    return (await cache.keys()).every(r=>!/^\/(api|space)/.test(new URL(r.url).pathname));
  }));
  for (const p of [chat,photo,shopping,calendar,profile])await p.close();
  step("rollback B to A");
  const reverted=await change("A",b);
  check(reverted===a);
  await wake(click);
  await ready(click,a);
  await click.getByLabel("Сообщение",{exact:true}).waitFor();
  await subscribed();
  check(await click.evaluate(()=>["removed","created","prompt"].every(name=>!localStorage.getItem("test:"+name))));
  step("rollback A to legacy");
  check(await change("legacy",a)==="legacy");
  await wake(click);
  step("rollback legacy shell");
  await click.waitForFunction(()=>!document.documentElement.dataset.twoBuild);
  step("rollback legacy navigation");
  await ready(click,"legacy");
  step("rollback legacy session");
  await request(ctx,"/api/auth/me");
  step("rollback legacy worker");
  check(await click.evaluate(()=>navigator.serviceWorker.controller?.scriptURL===location.origin+"/sw.js"));
  await click.getByLabel("Сообщение",{exact:true}).waitFor();
  step("browser exceptions");
  check(!errors.length);
  console.log("PASS PWA transitions");
  await ctx.close();
} catch(e) {
  console.error("FAIL",stage, /^status-\d+$/.test(e.message)?e.message:e.name);
  if(e.name==="TimeoutError")console.log("OBS",e.message.match(/(?:locator|page)\.\w+/)?.[0]??"unknown",
    /intercepts pointer/.test(e.message)?"covered":"unavailable");
  process.exitCode=1;
} finally { clearInterval(guard);await browser.close(); if(process.exitCode)process.exit(1); }
