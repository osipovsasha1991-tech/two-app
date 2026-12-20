import { api, registerAndVerify, waitForMailToken } from "./local-accounts";
import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test, type BrowserContext, type Locator, type Page } from "@playwright/test";
import sharp from "sharp";
import { closeDialogAndWaitForHistory } from "./dialog-history";

const appOrigin = process.env.TWO_E2E_APP_URL;
const mailpitOrigin = process.env.TWO_E2E_MAILPIT_URL;
const workerSecret = process.env.NOTIFICATION_WORKER_SECRET;

if (!appOrigin || !mailpitOrigin || !workerSecret) {
  throw new Error("Local E2E application, Mailpit, and worker settings are required.");
}

type JsonRecord = Record<string, unknown>;

// These scenarios explicitly exercise the classic counter and two-column layout.
async function selectClassicLayout(page: Page) {
  await page.goto(appOrigin + "/space?tab=profile&settings=1");
  await page.locator('input[name="home-design"][value="classic"]').check();
}

async function activateBottomNav(page: Page, button: Locator, projectName: string) {
  await button.scrollIntoViewIfNeeded();
  if (projectName === "chromium-desktop") {
    await button.click();
  } else {
    const bounds = await button.boundingBox();
    expect(bounds).toBeTruthy();
    await page.touchscreen.tap(bounds!.x + bounds!.width / 2, bounds!.y + bounds!.height / 2);
  }
  await expect(button).toHaveAttribute("aria-current", "page");
}

function asRecord(value: unknown): JsonRecord {
  return value && typeof value === "object" && !Array.isArray(value) ? value as JsonRecord : {};
}

async function checkLayout(page: Page, tab: string) {
  const viewport = page.viewportSize()!;
  for (const width of [320, 375, 390, 430, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    await expect.poll(() => page.evaluate((tab) => {
      const panel = document.querySelector<HTMLElement>(`[data-space-tab="${tab}"]`)!;
      const nav = document.querySelector(".bottom-nav")!.getBoundingClientRect();
      const root = document.documentElement;
      return {
        width: root.scrollWidth,
        compact: [...panel.querySelectorAll(".home-feature-grid, .home-actions-grid, .home-content-grid")].every((grid) =>
          (innerWidth < 1024 || getComputedStyle(grid).alignItems === "start") &&
          parseFloat(getComputedStyle(grid).rowGap) <= 16 && [...grid.children].every((card) => getComputedStyle(card).marginTop === "0px")),
        clear: panel.getBoundingClientRect().bottom + scrollY <= root.scrollHeight - nav.height + 1,
        targets: [...document.querySelectorAll(".bottom-nav button")].filter((b) => b.clientWidth >= 44 && b.clientHeight >= 44).length,
      };
    }, tab), { message: `${tab} at ${width}px` }).toEqual({ width, compact: true, clear: true, targets: 6 });
  }
  await page.setViewportSize(viewport);
}

async function uploadPhoto(context: BrowserContext, options: {
  albumId: string;
  visibility?: "shared" | "private";
  confirmShare?: boolean;
  bytes: Buffer;
  name: string;
}) {
  const request = await api(context, "POST", "/api/couples/photos", {
    action: "upload",
    contentType: "image/png",
    albumId: options.albumId,
    ...(options.visibility ? { visibility: options.visibility } : {}),
    ...(options.confirmShare ? { confirmShare: true } : {}),
  }, 200);
  const upload = request.data as { id: string; url: string; fields: Record<string, string>; visibility: string };
  expect(typeof upload.id).toBe("string");
  expect(upload.visibility).toBe(options.visibility ?? "shared");

  const form = new FormData();
  for (const [key, value] of Object.entries(upload.fields)) form.append(key, value);
  const blobBytes = new ArrayBuffer(options.bytes.byteLength);
  new Uint8Array(blobBytes).set(options.bytes);
  form.append("file", new Blob([blobBytes], { type: "image/png" }), options.name);
  const stored = await fetch(upload.url, { method: "POST", body: form, redirect: "error", signal: AbortSignal.timeout(20_000) });
  expect([200, 201, 204]).toContain(stored.status);

  await api(context, "POST", "/api/couples/photos", { action: "complete", id: upload.id, caption: options.name }, 201);
  return upload.id;
}

// Simulate only platform APIs. Auth, registration, session checks and delivery use the local stack.
test("notification recovery, permissions, device-only dismissal and PWA update", async ({page,browser},testInfo)=>{
  test.setTimeout(120000);
  const a=page.context();
  const account=await registerAndVerify(a,"Тест уведомлений");
  await api(a,"POST","/api/couples/create",{name:"Тест устройства"},201);
  const mobile=testInfo.project.name!=="chromium-desktop";
  const path="/api/notifications/push-subscription";
  const device="http://push-sink:8765/push/"+randomUUID();
  const home=appOrigin+"/space";
  const hint=page.getByRole("complementary",{name:"Подсказка об уведомлениях"});
  const panel=page.getByRole("region",{name:"Диагностика устройства"});
  const restore=panel.getByRole("button",{name:"Восстановить уведомления"});
  const verify=panel.getByRole("button",{name:"Отправить тестовое уведомление"});
  const restored="Подключение уведомлений восстановлено. Отправьте тестовое уведомление, чтобы проверить доставку";
  const status=async(ctx:BrowserContext,endpoint:string)=>(await api(ctx,"POST",path,{action:"status",endpoint})).data;
  async function platform(tab:Page, endpoint:string){
    await tab.addInitScript(({endpoint,mobile,keys})=>{
      const stored=(key:string)=>localStorage.getItem("test:"+key);
      const put=(key:string,value:string)=>localStorage.setItem("test:"+key,value);
      const count=(key:string)=>put(key,String(Number(stored(key))+1));
      const define=(obj:object,key:string,value:unknown)=>Object.defineProperty(obj,key,{configurable:true,value});
      if(mobile){
        define(navigator,"userAgent","Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)");
        define(navigator,"standalone",true);
      }
      define(window,"Notification",{
        get permission(){return stored("permission")||"default";},
        requestPermission(){
          if(!navigator.userActivation?.isActive)throw Error("missing user gesture");
          count("prompts");
          put("permission","granted");
          return Promise.resolve("granted");
        }
      });
      define(window,"PushManager",class {});
      const sub={
        endpoint,
        get options(){return {applicationServerKey:new Uint8Array(JSON.parse(stored("key")||"[]")).buffer};},
        toJSON:()=>({endpoint,keys}),
        async unsubscribe(){put("active","0");return true;}
      };
      const workers=new EventTarget();
      const worker=Object.assign(new EventTarget(),{
        active:{},update:async()=>{},
        get waiting(){return stored("update")==="1"?{postMessage:(command:string)=>{
          if(command!=="TWO_SKIP_WAITING")throw Error("unexpected command");
          put("update","0");
          workers.dispatchEvent(new Event("controllerchange"));
        }}:null;},
        pushManager:{
          getSubscription:async()=>stored("active")==="1"?sub:null,
          async subscribe(options:PushSubscriptionOptionsInit){
            if(!options.userVisibleOnly||stored("permission")!=="granted"||stored("active")==="1")throw Error("unexpected subscription");
            const bytes=Array.from(options.applicationServerKey as Uint8Array);
            if(bytes.length!==65)throw Error("invalid key");
            put("key",JSON.stringify(bytes));put("active","1");count("created");
            return sub;
          }
        }
      });
      define(navigator,"serviceWorker",Object.assign(workers,{
        register:async()=>worker, getRegistration:async()=>worker, ready:Promise.resolve(worker)
      }));
    },{endpoint,mobile,keys:{auth:randomBytes(16).toString("base64url"),p256dh:randomBytes(65).toString("base64url")}});
  }
  const metrics=()=>page.evaluate(()=>["prompts","created"].map(key=>Number(localStorage.getItem("test:"+key))));
  const profile=async()=>{
    await page.goto(home+"?tab=profile&settings=1");
    await page.getByRole("button",{name:/^Уведомления/}).click();
    await expect(panel).toBeVisible();
  };
  async function saveReminder(target: Page) {
    await target.goto(home+"?tab=calendar");
    await target.getByRole("button",{name:"Добавить событие",exact:true}).click();
    const dialog=target.getByRole("dialog",{name:"Новое событие"});
    await dialog.getByLabel("Название").fill("Проверка уведомлений");
    await dialog.getByRole("button",{name:"Сохранить событие"}).click();
    await expect(dialog).toHaveCount(0);
  }
  await platform(page,device);
  await page.goto(home);
  await expect(page.locator('[data-space-tab="home"]')).toBeVisible();
  await expect(hint).toHaveCount(0);
  await saveReminder(page);
  await expect(hint).toContainText(mobile?"На вашем iPhone не включены уведомления":"На вашем устройстве не включены уведомления");
  expect(await metrics()).toEqual([0,0]);
  const dismiss=hint.getByRole("button",{name:"Скрыть подсказку об уведомлениях"});
  expect((await dismiss.boundingBox())!.width).toBeGreaterThanOrEqual(44);
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.screenshot({path:testInfo.outputPath("notification-after-save.png")});
  await dismiss.click();
  await expect(hint).toHaveCount(0);
  await saveReminder(page);
  await expect(hint).toHaveCount(0);
  await page.goto(home);
  await expect(page.locator('[data-space-tab="home"]')).toBeVisible();
  await expect(hint).toHaveCount(0);
  await page.evaluate(()=>localStorage.setItem("test:update","1"));
  await page.reload();
  await expect.poll(()=>page.evaluate(()=>localStorage.getItem("test:update"))).toBe("0");
  await expect(page.getByRole("button",{name:"Обновить",exact:true})).toHaveCount(0);
  await expect(page.getByText("Доступно обновление приложения.")).toHaveCount(0);
  await expect(page.locator('[data-space-tab="home"]')).toBeVisible();
  await expect(hint).toHaveCount(0);
  await api(a,"POST","/api/auth/logout",{});
  await api(a,"POST","/api/auth/login",account);
  await page.goto(home);
  await expect(page.locator('[data-space-tab="home"]')).toBeVisible();
  await expect(hint).toHaveCount(0);
  expect(await metrics()).toEqual([0,0]);
  const b=await browser.newContext({baseURL:appOrigin,ignoreHTTPSErrors:true,serviceWorkers:"block"});
  try {
    await api(b,"POST","/api/auth/login",account);
    const second=await b.newPage();
    const other="http://push-sink:8765/push/"+randomUUID();
    await platform(second,other);
    await saveReminder(second);
    const secondHint=second.getByRole("complementary",{name:"Подсказка об уведомлениях"});
    await secondHint.getByText("Включить уведомления").click();
    await expect(secondHint).toHaveCount(0);
    await expect.poll(async()=> (await status(b,other)).registered).toBe(true);
    await expect.poll(()=>second.evaluate(()=>localStorage.getItem("test:prompts"))).toBe("1");
    await second.evaluate(()=>{
      localStorage.setItem("test:permission","denied");
      window.dispatchEvent(new Event("focus"));
    });
    await secondHint.getByText("Включить уведомления").click();
    await secondHint.getByRole("button",{name:"Настройки уведомлений в TWO"}).click();
    const settings=second.getByRole("region",{name:"Диагностика устройства"});
    await expect(settings).toContainText(mobile?"Разрешите уведомления для TWO в настройках iPhone":"Разрешите уведомления для TWO в настройках устройства");
    await expect(settings.getByRole("button",{name:"Восстановить уведомления"})).toHaveCount(0);
    expect(await second.evaluate(()=>localStorage.getItem("test:prompts"))).toBe("1");
    await second.evaluate(()=>{
      localStorage.setItem("test:permission","granted");
      window.dispatchEvent(new Event("focus"));
    });
    await expect(settings).toContainText("Устройство подключено");
    await expect(second.locator("aside[aria-label='Подсказка об уведомлениях']")).toHaveCount(0);
    await page.bringToFront();
    await profile();
    await panel.getByRole("button",{name:"Включить уведомления"}).click();
    await expect(verify).toBeEnabled();
    expect(await metrics()).toEqual([1,1]);
    expect((await status(a,device)).registered).toBe(true);
    expect((await status(b,device)).registered).toBe(false);
    await api(a,"DELETE",path,{endpoint:device});
    expect((await status(a,device)).registered).toBe(false);
    await page.goto(home);
    await expect.poll(async()=> (await status(a,device)).registered).toBe(true);
    await expect(hint).toHaveCount(0);
    await profile();
    await expect(verify).toBeEnabled();
    await page.route("**/api/notifications/push-subscription",route=>route.abort("failed"));
    await restore.click();
    await expect(panel.getByText("Не удалось восстановить уведомления. Попробуйте ещё раз",{exact:true})).toBeVisible();
    await expect(verify).toBeDisabled();
    await page.unroute("**/api/notifications/push-subscription");
    await restore.click();
    await expect(panel.getByText(restored,{exact:true})).toBeVisible();
    await expect(verify).toBeEnabled();
    expect(await metrics()).toEqual([1,1]);
    expect((await status(b,other)).registered).toBe(true);
    await panel.evaluate(el=>el.scrollIntoView({block:"center"}));
    await panel.screenshot({path:testInfo.outputPath("notification-recovery.png")});
    await verify.click();
    await expect(panel).toContainText("Служба уведомлений приняла запрос",{timeout:20000});
    await panel.getByRole("button",{name:"Отключить",exact:true}).click();
    await expect(panel).toContainText("Уведомления отключены на этом устройстве.");
    await page.goto(home);
    await expect(page.locator('[data-space-tab="home"]')).toBeVisible();
    await expect(hint).toHaveCount(0);
    await profile();
    await expect(panel).toContainText("Подключение не подтверждено");
    expect(await metrics()).toEqual([1,1]);
    expect((await status(a,device)).registered).toBe(false);
    expect((await status(b,other)).registered).toBe(true);
  } finally {await b.close();}
});

test("shopping redesign: lists, purchase, partner, live card and legacy fields",async({page,browser},testInfo)=>{
  test.setTimeout(120000);
  const a=page.context();
  const b=await browser.newContext({baseURL:appOrigin,ignoreHTTPSErrors:true,serviceWorkers:"block"});
  const outsider=await browser.newContext({baseURL:appOrigin,ignoreHTTPSErrors:true,serviceWorkers:"block"});
  try{
    await registerAndVerify(a,"Маша");
    await registerAndVerify(b,"Миша");
    await registerAndVerify(outsider,"Ирина");
    const space=await api(a,"POST","/api/couples/create",{name:"Вместе"},201);
    await api(b,"POST","/api/couples/join",{token:new URL(String(asRecord(space.data.invite).link)).pathname.split("/").at(-1)});
    await api(outsider,"POST","/api/couples/create",{name:"Другая пара"},201);
    const listApi="/api/couples/shopping-lists";
    const entries="/api/couples/entries";
    const create=async(name:string)=>asRecord((await api(b,"POST",listApi,{name},201)).data.list).id;
    const id=await create("Продукты");
    const plannedList=await create("Для дома");
    const planned={kind:"collection",collectionCategory:"shopping",title:"Торшер",
      details:{shoppingListId:plannedList,ozonUrl:"https://www.ozon.ru/product/123456789/",watchPrice:true,priceAlert:"both",targetPrice:950}};
    const lamp=asRecord((await api(b,"POST",entries,{...planned,observedPrice:"1000"},201)).data.entry);
    const changed=asRecord((await api(a,"PATCH",entries,{...planned,id:lamp.id,observedPrice:"900"})).data.entry);
    expect(asRecord(changed.details).priceHistory).toMatchObject([{cents:100000},{cents:90000}]);
    for(const context of [a,b,outsider]){
      const inbox=(await api(context,"GET","/api/notifications")).data.notifications as JsonRecord[];
      const matching=inbox.filter(n=>n.entry_id===lamp.id);
      expect(matching).toHaveLength(context===outsider?0:1);
      if(context!==outsider)expect(matching[0]).toMatchObject({shopping_list_id:plannedList,title:"Цена достигла цели · Торшер"});
    }
    await api(b,"DELETE",entries+"?kind=collection&id="+lamp.id);
    await create("В поездку");
    const legacy={shoppingListId:id,price:8.75,currency:"EUR",quantity:"2",unit:"кг",productCategory:"Фрукты"};
    await api(b,"POST",entries,{kind:"collection",collectionCategory:"shopping",title:"Яблоки",details:legacy},201);
    const lists = (await api(a,"GET",listApi)).data.lists as JsonRecord[];
    expect(lists).toContainEqual(expect.objectContaining({id,itemCount:1,purchasedCount:0}));
    const get=async(ctx:BrowserContext)=>(await api(ctx,"GET",entries+"?kind=collection&category=shopping&shoppingListId="+id)).data.entries as JsonRecord[];
    expect(await get(outsider)).toEqual([]);
    const base=appOrigin+"/space?tab=collection&module=shopping";
    const dialog=page.getByRole("dialog").last();
    const click=async(name:string)=>page.getByRole("button",{name,exact:true}).click();
    const snap=async(name:string)=>{
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
      await page.screenshot({path:testInfo.outputPath("shopping-"+name+".png")});
    };
    const save=async()=>{
      await dialog.getByRole("button",{name:"Сохранить"}).click();
      await expect(dialog).toHaveCount(0);
    };
    await page.goto(base);
    await click("+ Новый список");
    await dialog.getByLabel("Название").fill("Дача");
    await save();
    await expect(page.getByRole("link",{name:/Дача/})).toBeVisible();
    await snap("lists");
    await page.getByRole("link",{name:/Дача/}).click();
    await click("Переименовать список");
    await dialog.getByLabel("Название").fill("На дачу");
    await save();
    await expect(page.getByRole("heading",{name:"На дачу"})).toBeVisible();
    await page.goto(appOrigin+"/space");
    const home=page.getByRole("link",{name:/Продукты/});
    await home.evaluate(el=>el.scrollIntoView({block:"center"}));
    await snap("home");
    await home.click();
    await expect(page).toHaveURL(base+"&shopping="+id);
    await page.locator("article summary[aria-label^=Действия]").first().click();
    await click("Изменить товар");
    await dialog.getByLabel("Название").fill("Яблоки зелёные");
    await save();
    expect((await get(b))[0].details).toMatchObject(legacy);
    await click("+ Добавить товар");
    await dialog.getByLabel("Название").fill("Молоко");
    await dialog.getByLabel("Количество").fill("1,5 л");
    await snap("form");
    await dialog.getByText("Дополнительные параметры").click();
    await snap("expanded");
    await save();
    const milk=page.locator("article").filter({hasText:"Молоко"});
    if (!await milk.locator("details[open]").count()) await milk.locator("summary").click();
    await milk.getByLabel("Изменить товар").click();
    await dialog.getByText("Дополнительные параметры").click();
    await dialog.getByLabel(/Цена/).fill("124,50");
    await dialog.getByLabel("Дата покупки").fill("2027-01-03");
    await dialog.getByLabel("Магазин").fill("У дома");
    await snap("options");
    await save();
    await expect(milk).toContainText("У дома");
    const chats="/api/messaging/conversations";
    const chat=String(asRecord((await api(b,"POST",chats+"/couple",{})).data.data).id);
    const ref={type:"shopping",id,v:1};
    await api(a,"POST",chats+"/"+chat+"/messages",{clientMessageId:randomUUID(),text:"",card:ref});
    const partner=await b.newPage();
    await partner.goto(appOrigin+"/space?tab=chats&conversation="+chat);
    const history=partner.locator(".chat-history");
    await expect(history).toContainText("Куплено 0 из 2",{timeout:15000});
    await milk.getByLabel("Куплено").click();
    await expect(milk.getByLabel("Вернуть в активные")).toBeVisible();
    await expect(history).toContainText("Куплено 1 из 2",{timeout:20000});
    await history.getByRole("link",{name:"Открыть",exact:true}).click();
    await expect(partner).toHaveURL(base+"&shopping="+id);
    await expect(partner.getByLabel("Вернуть в активные")).toBeVisible();
    await page.reload();
    await expect(milk.getByText(/Молоко/)).toHaveCSS("text-decoration-line","line-through");
    const purchased=(await get(b)).find(i=>i.title==="Молоко")!;
    expect(purchased.details).toMatchObject({store:"У дома",price:124.5,currency:"RUB",quantity:"1,5 л",purchaseDate:"2027-01-03",purchased:true});
    expect(purchased.completedAt).toBeTruthy();
    await snap("items");
    await partner.getByLabel("Вернуть в активные").click();
    await expect(milk.getByLabel("Куплено")).toBeVisible({timeout:22000});
    if (!await milk.locator("details[open]").count()) await milk.locator("summary").click();
    await milk.getByLabel("Удалить товар").click();
    await dialog.getByRole("button",{name:"Удалить",exact:true}).click();
    await expect(milk).toHaveCount(0);
    expect(await get(b)).toHaveLength(1);
    const today=await page.evaluate(()=>new Intl.DateTimeFormat("sv-SE").format(new Date()));
    const start=new Date(today+"T00:00:00Z");
    start.setUTCDate(start.getUTCDate()-299);
    await api(a,"POST","/api/couples/milestones",{kind:"relationship_start",title:"Вместе",date:start.toISOString().slice(0,10),showInCalendar:true,showOnHome:true},201);
    await selectClassicLayout(page);
    await page.goto(appOrigin+"/space");
    await expect(page.locator(".days-number")).toHaveText("300");
    await expect(page.locator(".days-card h2")).toHaveText("дней вместе");
    const next=page.locator(".next-event-card");
    const anniversary="Вашим отношениям 1 год";
    await expect(next).toContainText(anniversary);
    await expect(next).toContainText(/Через 6[67] дн\./u);
    await expect(next).not.toContainText("300 дней вместе");
    await expect(next).not.toContainText("↗");
    await next.click({position:{x:12,y:12}});
    const calendar=page.locator('[data-space-tab="calendar"]');
    const dayEvents=calendar.locator(".calendar-event-card");
    await expect(dayEvents.filter({hasText:anniversary})).toBeVisible();
    await calendar.getByRole("button",{name:"Сегодня",exact:true}).click();
    await expect(dayEvents.filter({hasText:"300 дней вместе"})).toBeVisible();
  }finally{await b.close();await outsider.close();}
});

test("two-user auth, pair data, media, travel, notifications, persistence and responsive home", async ({ page, browser }, testInfo) => {
  test.setTimeout(180_000);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "onLine", { configurable: true, get: () => true });
  });
  const owner = page.context();
  const partner = await browser.newContext({ baseURL: appOrigin, ignoreHTTPSErrors: true, locale: "ru-RU", timezoneId: "Europe/Moscow", serviceWorkers: "block" });
  const otherUser = await browser.newContext({ baseURL: appOrigin, ignoreHTTPSErrors: true, locale: "ru-RU", timezoneId: "Europe/Moscow", serviceWorkers: "block" });

  try {
    const health = await api(owner, "GET", "/api/health", undefined, 204);
    expect(health.response.headers()["cache-control"]).toContain("no-store");
    const readiness = await api(owner, "GET", "/api/health/readiness", undefined, 204);
    expect(readiness.response.status()).toBe(204);

    const first = await registerAndVerify(owner, "TWO E2E One");
    await api(owner, "POST", "/api/auth/logout", {}, 200);
    const badLogin = await api(owner, "POST", "/api/auth/login", { email: first.email, password: "wrong-password" }, 401);
    expect(Boolean(badLogin.data.success)).toBe(false);
    await api(owner, "POST", "/api/auth/login", { email: first.email, password: first.password }, 200);

    const forgot = await api(owner, "POST", "/api/auth/forgot-password", { email: first.email }, 200);
    expect(forgot.data.success).toBe(true);
    const resetToken = await waitForMailToken(first.email);
    const newPassword = "E2e!reset-pass-456";
    await api(owner, "POST", "/api/auth/reset-password", { token: resetToken, password: newPassword }, 200);
    await api(owner, "GET", "/api/auth/me", undefined, 401);
    await api(owner, "POST", "/api/auth/login", { email: first.email, password: newPassword }, 200);
    const accountCheck = await api(owner, "POST", "/api/auth/check-email", { email: first.email }, 200);
    expect(accountCheck.data.accountExists).toBe(true);

    const space = await api(owner, "POST", "/api/couples/create", { name: "TWO E2E shared space" }, 201);
    const coupleId = String(asRecord(space.data.couple).id ?? "");
    const inviteLink = String(asRecord(space.data.invite).link ?? "");
    expect(/^[0-9a-f-]{36}$/iu.test(coupleId)).toBe(true);
    const inviteToken = new URL(inviteLink).pathname.split("/").at(-1) ?? "";
    expect(/^[a-f0-9]{64}$/u.test(inviteToken)).toBe(true);

    const second = await registerAndVerify(partner, "TWO E2E Two");
    expect(second.email.endsWith("@example.invalid")).toBe(true);
    await api(partner, "POST", "/api/couples/join", { token: inviteToken }, 200);
    const renamed = await api(partner, "PATCH", "/api/couples/mine", { name: "Together" }, 200);
    expect(renamed.data.couple).toMatchObject({ name: "Together", role: "member" });
    await api(partner, "PATCH", "/api/couples/mine", { action: "set_cover", photoId: "11111111-1111-4111-8111-111111111111" }, 403);
    expect((await api(owner, "GET", "/api/couples/mine", undefined, 200)).data.couple).toMatchObject({ name: "Together", role: "owner" });
    await api(owner, "PATCH", "/api/couples/mine", { name: "Our space" }, 200);
    const sharedCouple = await api(partner, "GET", "/api/couples/mine", undefined, 200);
    // Check the shared Web routes against the Swift Decodable fields at 702e60b.
    expect(sharedCouple.data.couple).toMatchObject({ id: coupleId, name: expect.any(String), role: expect.any(String) });
    const pair = sharedCouple.data.members as JsonRecord[];
    expect(pair).toHaveLength(2);
    for (const member of pair) expect(member).toMatchObject({ user_id: expect.any(String), role: expect.any(String) });
    for (const [path, key] of [
      ["couples/shopping-lists", "lists"], ["couples/task-lists", "lists"],
      ["couples/entries?kind=collection", "entries"], ["profile/preferences", "preferences"],
    ]) {
      const reply = await api(partner, "GET", "/api/" + path);
      expect(Array.isArray(reply.data[key])).toBe(true);
    }
    const profile = await api(partner, "GET", "/api/profile");
    expect(profile.data.profile).toMatchObject({ id: expect.any(String), displayName: expect.any(String) });

    const relationshipStart = "2023-12-13";
    await api(owner, "PATCH", "/api/profile", { displayName: "TWO E2E One", birthday: "1992-11-01", birthdayVisibility: "partner" }, 200);
    await api(partner, "PATCH", "/api/profile", { displayName: "TWO E2E Two", birthday: "1994-11-02", birthdayVisibility: "partner" }, 200);
    const savedMilestone = await api(owner, "POST", "/api/couples/milestones", {
      kind: "relationship_start", title: "TWO E2E relationship", date: relationshipStart,
      showInCalendar: true, showOnHome: true,
    }, 201);
    const milestoneId = String(asRecord(savedMilestone.data.date).id ?? "");
    const savedMilestones = await api(owner, "GET", "/api/couples/milestones", undefined, 200);
    expect((savedMilestones.data.dates as JsonRecord[]).some((item) => item.id === milestoneId && item.eventDate === relationshipStart)).toBe(true);

    const plannedEvent = await api(owner, "POST", "/api/calendar/events", {
      scope: "couple", title: "TWO E2E calendar event", description: "Synthetic local test",
      startsAt: "2026-12-31T12:00:00.000Z", allDay: false, category: "other",
      timeZone: "Europe/Moscow", recurrence: { frequency: "none", interval: 1 }, reminders: [],
    }, 201);
    const plannedEventId = String(asRecord(plannedEvent.data.event).id ?? "");
    expect(/^[0-9a-f-]{36}$/iu.test(plannedEventId)).toBe(true);

    const trip = await api(owner, "POST", "/api/couples/trips", {
      title: "TWO E2E winter trip", country: "Россия", cities: ["Москва", "Санкт-Петербург"],
      startsOn: "2026-12-30", endsOn: "2027-01-04", description: "Synthetic date-boundary test", status: "planned",
    }, 201);
    const tripId = String(asRecord(trip.data.trip).id ?? "");
    expect(String(asRecord(trip.data.trip).startsOn).slice(0, 10)).toBe("2026-12-30");
    expect(String(asRecord(trip.data.trip).endsOn).slice(0, 10)).toBe("2027-01-04");

    const itinerary = await api(owner, "POST", "/api/couples/trips/items", {
      type: "itinerary", tripId, title: "TWO E2E New Year route", tripDate: "2026-12-31", startsAt: "12:00",
      location: "Санкт-Петербург", description: "Synthetic itinerary", url: "",
    }, 201);
    expect(String(asRecord(itinerary.data.item).tripDate).slice(0, 10)).toBe("2026-12-31");

    const booking = await api(owner, "POST", "/api/couples/trips/items", {
      type: "booking", tripId, bookingType: "lodging", title: "TWO E2E hotel",
      startsAt: "2026-12-30T14:00:00.000Z", endsAt: "2027-01-04T10:00:00.000Z",
      address: "Local test only", reference: "E2E", amount: "1000", currency: "RUB", url: "", status: "planned",
    }, 201);
    const bookingId = String(asRecord(booking.data.item).id ?? "");
    expect(/^[0-9a-f-]{36}$/iu.test(bookingId)).toBe(true);

    const pdf = Buffer.from("%PDF-1.4\n% TWO local synthetic attachment\n1 0 obj<</Type/Catalog>>endobj\n%%EOF\n", "ascii");
    const attachmentResponse = await owner.request.post(`${appOrigin}/api/couples/trips/bookings/${bookingId}/attachments`, {
      headers: { origin: appOrigin },
      multipart: { file: { name: "two-e2e-synthetic.pdf", mimeType: "application/pdf", buffer: pdf } },
      timeout: 20_000,
    });
    expect(attachmentResponse.status(), "POST booking attachment").toBe(201);
    const attachmentData = await attachmentResponse.json() as JsonRecord;
    const attachmentId = String(asRecord(attachmentData.attachment).id ?? "");
    expect(/^[0-9a-f-]{36}$/iu.test(attachmentId)).toBe(true);
    const attachmentList = await api(owner, "GET", `/api/couples/trips/bookings/${bookingId}/attachments`, undefined, 200);
    expect((attachmentList.data.attachments as JsonRecord[]).some((item) => item.id === attachmentId)).toBe(true);
    const download = await owner.request.get(`${appOrigin}/api/couples/trips/attachments/${attachmentId}?download=1`);
    expect(download.status(), "GET booking attachment").toBe(200);
    expect(Buffer.from(await download.body())).toEqual(pdf);

    const task = await api(owner, "POST", "/api/couples/trips/items", {
      type: "task", mode: "create", tripId, title: "TWO E2E packing task", description: "Synthetic task",
      dueDate: "2026-12-31", priority: "high", assignee: "both", reminderDaysBefore: 0,
    }, 201);
    expect(asRecord(task.data.task).title).toBe("TWO E2E packing task");

    const expense = await api(owner, "POST", "/api/couples/finance", {
      kind: "expense", title: "TWO E2E shared expense", amount: "1250.00", currency: "RUB",
      category: "Путешествие", paidOn: "2026-12-12", splitMethod: "equal", tripId,
      comment: "Synthetic local test",
    }, 201);
    expect(/^[0-9a-f-]{36}$/iu.test(String(expense.data.id ?? ""))).toBe(true);

    const tripState = await api(owner, "GET", "/api/couples/trips", undefined, 200);
    const savedTrip = (tripState.data.trips as JsonRecord[]).find((item) => item.id === tripId);
    expect(String(savedTrip?.startsOn).slice(0, 10)).toBe("2026-12-30");
    expect(String(savedTrip?.endsOn).slice(0, 10)).toBe("2027-01-04");
    expect((tripState.data.tasks as JsonRecord[]).some((item) => item.id === asRecord(task.data.task).id)).toBe(true);
    const settlement = { kind: "settlement", fromUserId: pair[0].user_id, toUserId: pair[1].user_id, amount: "12.34", currency: "RUB", note: "Local transfer" };
    const left = await api(owner, "POST", "/api/couples/finance", settlement, 201);
    const right = await api(partner, "POST", "/api/couples/finance", settlement, 201);
    expect(left.data.id).not.toBe(right.data.id);
    const ledger = await api(partner, "GET", "/api/couples/finance?period=all");
    for (const id of [left.data.id, right.data.id]) {
      expect(ledger.data.settlements).toContainEqual(expect.objectContaining({
        id, fromUserId: pair[0].user_id, toUserId: pair[1].user_id, currency: "RUB", settledOn: expect.any(String), note: settlement.note,
      }));
    }
    const remove = "/api/couples/finance?kind=settlement&id=" + left.data.id;
    await api(owner, "DELETE", remove);
    await api(owner, "DELETE", remove, undefined, 404);
    const remaining = await api(partner, "GET", "/api/couples/finance?period=all");
    expect((remaining.data.settlements as JsonRecord[]).map(row => row.id)).toEqual([right.data.id]);

    const album = await api(owner, "POST", "/api/couples/albums", {
      title: "TWO E2E shared album", description: "Synthetic local album", startsOn: null, endsOn: null, visibility: "shared",
    }, 201);
    const privateAlbum = await api(owner, "POST", "/api/couples/albums", {
      title: "TWO E2E private album", description: "Synthetic local private album", startsOn: null, endsOn: null, visibility: "private",
    }, 201);
    const png = await sharp({ create: { width: 96, height: 64, channels: 3, background: "#456" } }).png().toBuffer();
    const sharedPhotoId = await uploadPhoto(owner, {
      albumId: String(asRecord(album.data.album).id), confirmShare: true, bytes: png, name: "two-e2e-shared.png",
    });
    const privatePhotoId = await uploadPhoto(owner, {
      albumId: String(asRecord(privateAlbum.data.album).id), visibility: "private", bytes: png, name: "two-e2e-private.png",
    });
    const ownerPhotos = await api(owner, "GET", "/api/couples/photos", undefined, 200);
    expect((ownerPhotos.data.photos as JsonRecord[]).some((item) => item.id === sharedPhotoId && item.visibility === "shared")).toBe(true);
    expect((ownerPhotos.data.photos as JsonRecord[]).some((item) => item.id === privatePhotoId && item.visibility === "private")).toBe(true);
    for (const photo of ownerPhotos.data.photos as JsonRecord[]) {
      expect(photo).toMatchObject({ id: expect.any(String), url: expect.stringMatching(/^\/api\//u),
        isMine: true, isFavorite: expect.any(Boolean), visibility: expect.any(String) });
      expect(photo).not.toHaveProperty("cursorTime");
    }
    const partnerPhotos = await api(partner, "GET", "/api/couples/photos", undefined, 200);
    expect((partnerPhotos.data.photos as JsonRecord[]).some((item) => item.id === sharedPhotoId)).toBe(true);
    expect((partnerPhotos.data.photos as JsonRecord[]).some((item) => item.id === privatePhotoId)).toBe(false);
    const lookup = (context: BrowserContext, id: string) => api(context, "GET", "/api/couples/photos?photoId=" + id);
    expect((await lookup(partner, sharedPhotoId)).data.photos).toEqual([
      expect.objectContaining({ id: sharedPhotoId, isMine: false, calendarLinks: expect.any(Array) }),
    ]);
    expect((await lookup(partner, privatePhotoId)).data.photos).toEqual([]);
    await api(partner, "GET", "/api/couples/photos?photoId=invalid", undefined, 400);
    const cardsBase="/api/messaging/conversations";
    const photoChat=String(asRecord((await api(owner,"POST",cardsBase+"/couple",{})).data.data).id);
    const photoRoute=cardsBase+"/"+photoChat;
    const refs=[{type:"photo",id:sharedPhotoId},{type:"photo",id:privatePhotoId},
      {type:"album",id:asRecord(album.data.album).id},{type:"album",id:asRecord(privateAlbum.data.album).id},
      {type:"trip",id:tripId}].map(r=>({...r,v:1}));
    for(const ctx of [owner,partner]){
      const items=asRecord((await api(ctx,"POST",photoRoute+"/cards",{refs})).data.data).items as JsonRecord[];
      expect(items[0].image).toContain(sharedPhotoId);
      expect(items[1]).toBeNull();
      expect(items[2].image).toContain(sharedPhotoId);
      expect(items[3]).toBeNull();
      expect(items[4].title).toBe("TWO E2E winter trip");
      expect(JSON.stringify(items[4])).not.toMatch(/booking|budget|document/i);
    }
    for(const card of [refs[1],refs[3]])await api(owner,"POST",photoRoute+"/messages",{card,text:"",clientMessageId:randomUUID()},404);
    const deniedPrivatePhoto = await partner.request.get(`${appOrigin}/api/couples/photos/${privatePhotoId}`);
    expect(deniedPrivatePhoto.status(), "private photo must remain private to its owner").toBe(404);
    const sharedPhoto = await partner.request.get(`${appOrigin}/api/couples/photos/${sharedPhotoId}`);
    expect(sharedPhoto.status(), "shared photo must be available to the other member").toBe(200);
    expect(sharedPhoto.headers()["content-type"]).toMatch(/^image\//u);

    const calendar = await api(owner, "GET", "/api/calendar/events?from=2026-12-01T00%3A00%3A00.000Z&to=2027-01-15T00%3A00%3A00.000Z", undefined, 200);
    const calendarEvents = calendar.data.events as JsonRecord[];
    expect(calendarEvents.some((item) => item.id === plannedEventId)).toBe(true);
    expect(calendarEvents.some((item) => item.title === "TWO E2E winter trip" && String(item.startsAt).startsWith("2026-12-30"))).toBe(true);
    const relationshipCalendarDiagnostics = calendarEvents.filter((item) => item.category === "relationship")
      .map((item) => ({ date: String(item.startsAt).slice(0, 10), generatedTitle: String(item.title).startsWith("Вашим отношениям ") }));
    expect(calendarEvents.some((item) => item.category === "relationship"
      && String(item.title).startsWith("Вашим отношениям ")
      && String(item.startsAt).startsWith(`2026-${relationshipStart.slice(5)}`)), JSON.stringify(relationshipCalendarDiagnostics)).toBe(true);

    const summary = await api(owner, "GET", "/api/home/summary", undefined, 200, { "X-Two-Time-Zone": "Europe/Moscow" });
    expect(summary.data.daysFromRelationshipStart).toBe(true);
    expect(typeof summary.data.daysTogether).toBe("number");
    expect(Number(summary.data.daysTogether)).toBeGreaterThan(0);
    expect(summary.data.relationshipStartDate).toBe(relationshipStart);
    expect(typeof summary.data.daysInTwo).toBe("number");
    expect(summary.data.relationshipDuration).toMatchObject({ years: expect.any(Number), months: expect.any(Number), days: expect.any(Number) });
    expect(summary.data.errors ?? []).not.toContain("relationship");
    expect(summary.data.errors ?? []).not.toContain("nextEvents");

    const pushEvent = await api(owner, "POST", "/api/calendar/events", {
      scope: "couple", title: "TWO E2E push reminder", description: "Synthetic notification delivery",
      startsAt: new Date(Date.now() + 60_000).toISOString(), allDay: false, category: "other",
      timeZone: "Europe/Moscow", recurrence: { frequency: "none", interval: 1 }, reminders: [5],
    }, 201);
    expect(typeof asRecord(pushEvent.data.event).id).toBe("string");
    const settings = { eventsEnabled: true, birthdaysEnabled: true, anniversariesEnabled: true, travelEnabled: true, tasksEnabled: true, timeZone: "Europe/Moscow", quietHoursStart: null, quietHoursEnd: null };
    await api(owner, "POST", "/api/notifications", { action: "settings", settings }, 200);
    const p256dh = randomBytes(65).toString("base64url");
    const auth = randomBytes(16).toString("base64url");
    const pushEndpointId = randomUUID();
    await api(owner, "POST", "/api/notifications/push-subscription", {
      subscription: { endpoint: `http://push-sink:8765/push/${pushEndpointId}`, keys: { p256dh, auth } },
    }, 200);
    const ownerNotifications = await api(owner, "GET", "/api/notifications", undefined, 200);
    expect(Array.isArray(ownerNotifications.data.notifications)).toBe(true);
    if (testInfo.project.name === "chromium-desktop") {
      const worker = await api(owner, "POST", "/api/internal/notification-delivery", undefined, 200, { authorization: `Bearer ${workerSecret}` });
      expect(worker.data.ok).toBe(true);
      const pushReceipt = await fetch(`http://push-sink:8765/received/${pushEndpointId}`);
      if (pushReceipt.status !== 204) {
        testInfo.annotations.push({ type: "push-delivery-not-confirmed", description: "The local sink did not record this synthetic delivery after one worker run; HTTP 200 is not delivery evidence." });
        console.warn("E2E: local push delivery was not confirmed by the sink; worker response is not treated as delivery.");
      }
    }
    const partnerNotifications = await api(partner, "GET", "/api/notifications", undefined, 200);
    expect((partnerNotifications.data.notifications as JsonRecord[]).some((item) => item.title === "Партнёр добавил общее событие")).toBe(true);

    const third = await registerAndVerify(otherUser, "TWO E2E Other Pair");
    await api(otherUser,"POST",photoRoute+"/cards",{refs},404);
    const replay = await api(otherUser, "POST", "/api/couples/join", { token: inviteToken }, 404);
    expect(Boolean(replay.data.success)).toBe(false);
    await api(otherUser, "POST", "/api/couples/create", { name: "TWO E2E isolated space" }, 201);
    const isolatedPhotos = await api(otherUser, "GET", "/api/couples/photos", undefined, 200);
    expect((isolatedPhotos.data.photos as JsonRecord[]).length).toBe(0);
    const isolatedTrips = await api(otherUser, "GET", "/api/couples/trips", undefined, 200);
    expect((isolatedTrips.data.trips as JsonRecord[]).length).toBe(0);
    expect((await lookup(otherUser, sharedPhotoId)).data.photos).toEqual([]);
    const isolatedPhoto = await otherUser.request.get(`${appOrigin}/api/couples/photos/${sharedPhotoId}`);
    expect(isolatedPhoto.status(), "different pair must not fetch another pair's image").toBe(404);
    expect(third.email.endsWith("@example.invalid")).toBe(true);

    const tripAfterRefresh = await api(owner, "GET", "/api/couples/trips", undefined, 200);
    expect((tripAfterRefresh.data.trips as JsonRecord[]).some((item) => item.id === tripId)).toBe(true);
    await api(owner, "POST", "/api/auth/logout", {}, 200);
    await api(owner, "GET", "/api/auth/me", undefined, 401);
    await api(owner, "POST", "/api/auth/login", { email: first.email, password: newPassword }, 200);
    await api(owner, "GET", "/api/auth/me", undefined, 200);

    await selectClassicLayout(page);
    await page.goto(`${appOrigin}/space`);
    await expect(page.locator("main.app-shell")).toBeVisible();
    const counterCaption = new Intl.PluralRules("ru").select(Number(summary.data.daysTogether));
    const caption = (counterCaption==="one"?"день":counterCaption==="few"?"дня":"дней")+" вместе";
    await expect(page.locator(".days-card h2")).toHaveText(caption);
    const featureGrid = page.locator(".home-feature-grid");
    const daysCard = featureGrid.locator(":scope > .days-card");
    const nextCard = featureGrid.locator(':scope > section[aria-label="Ближайшее событие"]');
    await expect(daysCard).toBeVisible();
    await expect(nextCard).toBeVisible();
    await expect(nextCard).not.toContainText("Не удалось загрузить ближайшее событие");
    const daysBounds = await daysCard.boundingBox();
    const nextBounds = await nextCard.boundingBox();
    const promptBounds = await page.locator(".home-actions-grid .create-event-prompt").boundingBox();
    expect(daysBounds && nextBounds && promptBounds).toBeTruthy();
    expect(await daysCard.evaluate((element) => element.compareDocumentPosition(element.parentElement?.querySelector('[aria-label="Ближайшее событие"]') as Node) & Node.DOCUMENT_POSITION_FOLLOWING)).toBeTruthy();
    if (testInfo.project.name === "chromium-desktop") {
      expect(Math.abs(nextBounds!.y - daysBounds!.y)).toBeLessThan(8);
    } else {
      expect(nextBounds!.y).toBeGreaterThanOrEqual(daysBounds!.y + daysBounds!.height - 1);
    }
    expect(promptBounds!.y).toBeGreaterThanOrEqual(nextBounds!.y + nextBounds!.height - 1);
    const viewport = await page.evaluate(() => ({ width: document.documentElement.clientWidth, scrollWidth: document.documentElement.scrollWidth }));
    expect(viewport.scrollWidth).toBeLessThanOrEqual(viewport.width + 1);
    await expect(page.getByText("Следующее событие", { exact: false })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`two-user-flow-${testInfo.project.name}.png`), fullPage: true });
    await page.reload();
    await expect(page.locator("main.app-shell")).toBeVisible();
    await expect(page.locator(".days-card h2")).toHaveText(caption);
    const todayInMoscow = await page.evaluate(() => {
      const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Moscow", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
      const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
      return `${values.year}-${values.month}-${values.day}`;
    });
    const expectedDaysTogether = Math.floor((Date.parse(`${todayInMoscow}T00:00:00.000Z`) - Date.parse(`${relationshipStart}T00:00:00.000Z`)) / 86_400_000) + 1;
    await expect(page.locator(".days-card .days-number")).toHaveText(String(expectedDaysTogether));
    if (asRecord(summary.data.nextTrip).calendarEventId) {
      const albumAction = page.getByRole("button", { name: "Создать альбом воспоминаний" });
      await expect(albumAction).toBeVisible();
      expect(await albumAction.evaluate((button) => getComputedStyle(button).color !== getComputedStyle(button).backgroundColor)).toBe(true);
      await expect(albumAction).toHaveCSS("color", "rgb(37, 70, 56)");
    }
    const plans = page.locator(".home-content-grid > section").filter({ has: page.getByRole("heading", { name: "В планах", exact: true }) });
    const openPlan = plans.getByRole("button", { name: "Добавить план" });
    const planDialog = page.getByRole("dialog", { name: "Добавить план" });
    await expect(plans.locator("form")).toHaveCount(0);
    await openPlan.click();
    await planDialog.getByRole("button", { name: "Закрыть окно плана" }).click();
    await expect(planDialog).toBeHidden();
    await openPlan.click();
    await planDialog.getByLabel("Название").fill("Вечерняя прогулка");
    await planDialog.getByRole("button", { name: "Добавить план" }).click();
    await expect(planDialog).toBeHidden();
    await expect(plans).toContainText("Вечерняя прогулка");
    await page.reload();
    await expect(plans).toContainText("Вечерняя прогулка");
    await expect(plans.locator("form")).toHaveCount(0);
    await checkLayout(page, "home");
    await activateBottomNav(page, page.locator('nav[aria-label="Основная навигация"] button').filter({ hasText: "Календарь" }), testInfo.project.name);
    await page.getByRole("button", { name: "Добавить событие", exact: true }).click();
    let calendarDialog = page.getByRole("dialog", { name: "Новое событие" });
    const closeCalendar = calendarDialog.getByRole("button", { name: "Закрыть окно события" });
    await expect(closeCalendar).toBeVisible();
    const timeZoneSelect = calendarDialog.getByRole("combobox", { name: "Часовой пояс события" });
    await expect(timeZoneSelect).toHaveCount(0);
    const startDateInput = calendarDialog.getByLabel("Дата начала");
    const startTimeInput = calendarDialog.getByLabel("Время начала");
    if (testInfo.project.name !== "chromium-desktop") {
      const dateBox = await startDateInput.boundingBox();
      const timeBox = await startTimeInput.boundingBox();
      expect(dateBox && timeBox).toBeTruthy();
      expect(timeBox!.y).toBeGreaterThanOrEqual(dateBox!.y + dateBox!.height);
    }
    await calendarDialog.evaluate((element) => { element.scrollTop = element.scrollHeight; });
    await expect(closeCalendar).toBeInViewport();
    const closeBounds = await closeCalendar.boundingBox();
    expect(closeBounds && closeBounds.width >= 44 && closeBounds.height >= 44).toBe(true);
    await page.goBack();
    await expect(calendarDialog).toHaveCount(0);
    await expect(page.locator('nav[aria-label="Основная навигация"]')).toBeVisible();
    await page.getByRole("button", { name: "Добавить событие", exact: true }).click();
    calendarDialog = page.getByRole("dialog", { name: "Новое событие" });
    const uiEventTitle = `TWO E2E calendar ${randomUUID()}`;
    await calendarDialog.getByLabel("Название").fill(uiEventTitle);
    await calendarDialog.getByLabel("Категория").selectOption("relationship");
    await calendarDialog.getByRole("button", { name: "Сохранить событие" }).click();
    await expect(page.getByRole("heading", { name: uiEventTitle, exact: true })).toBeVisible();
    await expect(page.locator("article").filter({ hasText: uiEventTitle }).getByText("Вместе · Отношения", { exact: true })).toBeVisible();
    await page.locator('[aria-controls="calendar-period"]').click();
    const monthSelector = page.getByRole("combobox", { name: "Месяц" });
    const yearSelector = page.getByRole("combobox", { name: "Год" });
    const workspace = page.locator(".calendar-workspace");
    const info = workspace.locator(".calendar-selected-day [data-day-kind]");
    const choose = async (label:string, day:number) => {
      const cell = workspace.locator('button[data-day-kind]:not([data-adjacent])').filter({hasText:new RegExp("^"+day+"$")});
      await expect(cell).toHaveAccessibleName(new RegExp(label));
      await cell.click();
      await expect(info).toHaveText(label);
      await expect(info.getByRole("button")).toHaveCount(0);
      await expect(workspace.getByText("Обновляем календарь…")).toHaveCount(0);
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    };
    await yearSelector.selectOption("2026");
    await monthSelector.selectOption("11");
    await choose("Перенесённый выходной с 04.01",31);
    await expect(workspace.locator(".calendar-event-card").filter({hasText:"TWO E2E calendar event"})).toHaveCount(1);
    await expect(workspace.locator(".calendar-event-card").filter({hasText:"TWO E2E winter trip"})).toHaveCount(1);
    await workspace.screenshot({path:testInfo.outputPath("ru-december.png")});
    await workspace.getByRole("button",{name:"Следующий месяц"}).click();
    await expect(yearSelector).toHaveValue("2027");
    await choose("Новогодние каникулы",1);
    await expect(workspace.locator(".calendar-event-card").filter({hasText:"TWO E2E winter trip"})).toHaveCount(1);
    await choose("Рождество Христово",7);
    await workspace.screenshot({path:testInfo.outputPath("ru-january.png")});
    await monthSelector.selectOption("1");
    await choose("Рабочая суббота · выходной перенесён на 22.02",20);
    await choose("Перенесённый выходной с 20.02",22);
    await workspace.screenshot({path:testInfo.outputPath("ru-february.png")});
    await monthSelector.selectOption("2");
    await yearSelector.selectOption("2027");
    await checkLayout(page, "calendar");
    await page.evaluate(() => {
      window.scrollTo(0, document.documentElement.scrollHeight);
    });
    const collectionTab = page.locator('nav[aria-label="Основная навигация"] button').filter({ hasText: "Коллекция" });
    await collectionTab.scrollIntoViewIfNeeded();
    const calendarScrollY = await page.evaluate(() => window.scrollY);
    const navHitTarget = await collectionTab.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      const hit = document.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2);
      const nav = element.closest("nav");
      return { navZIndex: getComputedStyle(nav!).zIndex, hitIsTab: Boolean(hit && element.contains(hit)) };
    });
    expect(navHitTarget, "Bottom navigation must receive pointer input over calendar content").toEqual({ navZIndex: "40", hitIsTab: true });
    await activateBottomNav(page, collectionTab, testInfo.project.name);
    await expect(page.locator(".module-card svg path")).toHaveCount(12);
    await checkLayout(page, "collection");
    await activateBottomNav(page, page.locator('nav[aria-label="Основная навигация"] button').filter({ hasText: "Календарь" }), testInfo.project.name);
    await expect(monthSelector).toHaveValue("2");
    await expect(yearSelector).toHaveValue("2027");
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(calendarScrollY);
    await activateBottomNav(page, collectionTab, testInfo.project.name);
    for (const moduleName of ["Рецепты", "Покупки", "Планы и задачи", "Финансы", "Места", "Заметки", "Ссылки", "Цели", "Привычки", "Идеи для двоих", "Книги и медиа"]) {
      await page.getByRole("button", { name: moduleName }).click();
      const returnButton = page.getByRole("button", { name: "← Вся коллекция" });
      await expect(returnButton).toBeVisible();
      await returnButton.click();
      await expect(page.getByRole("heading", { name: "Коллекция", exact: true })).toBeVisible();
    }
    await page.getByRole("button", { name: "Путешествия" }).click();
    await page.getByRole("button", { name: "TWO E2E winter trip" }).click();
    await page.goBack();
    await expect(page.getByRole("button", { name: "TWO E2E winter trip" })).toBeVisible();
    await page.goForward();
    await expect(page.getByRole("button", { name: "← Все путешествия" })).toBeVisible();
    await page.getByRole("button", { name: "← Все путешествия" }).click();
    await expect(page.getByRole("button", { name: "TWO E2E winter trip" })).toBeVisible();
    await page.getByRole("button", { name: "TWO E2E winter trip" }).click();
    await page.getByRole("button", { name: "Маршрут", exact: true }).click();
    const itineraryDate = page.getByLabel("Дата точки маршрута");
    await expect(itineraryDate).toHaveValue("2026-12-30");
    const originalItineraryId = String(asRecord(itinerary.data.item).id ?? "");
    const originalRouteCard = page.locator("article").filter({ hasText: "TWO E2E New Year route" }).last();
    await originalRouteCard.getByRole("button", { name: "Изменить" }).click();
    await page.getByPlaceholder("Название").fill("TWO E2E edited New Year route");
    await page.getByRole("button", { name: "Сохранить маршрут" }).click();
    await expect(page.getByText("TWO E2E edited New Year route")).toBeVisible();

    const removePoint=page.getByRole("button", { name: "Удалить TWO E2E edited New Year route" });
    // Saving collapses the editor. Centre the short action above the fixed mobile bar.
    await removePoint.evaluate(el=>el.scrollIntoView({block:"center",behavior:"instant"}));
    await removePoint.click();
    await page.locator(".two-confirmation").getByRole("button",{name:"Удалить", exact:true}).click();
    await expect(page.getByText("TWO E2E edited New Year route")).toHaveCount(0);
    const tripAfterItineraryDelete = await api(owner, "GET", "/api/couples/trips", undefined, 200);
    expect((tripAfterItineraryDelete.data.itinerary as JsonRecord[]).some((item) => item.id === originalItineraryId)).toBe(false);
    await page.getByRole("button", { name: "Бронирования", exact: true }).click();
    await checkLayout(page, "collection");
    const pdfOpenLink = page.getByRole("link", { name: "two-e2e-synthetic.pdf", exact: true });
    await expect(pdfOpenLink).toBeVisible();
    const pdfRoute = `/api/couples/trips/attachments/${attachmentId}`;
    const pdfFetch = await page.evaluate(async (url) => {
      const response = await fetch(url, { cache: "no-store" });
      return { status: response.status, contentType: response.headers.get("content-type"), bytes: Array.from(new Uint8Array(await response.arrayBuffer())) };
    }, pdfRoute);
    expect(pdfFetch.status).toBe(200);
    expect(pdfFetch.contentType).toMatch(/^application\/pdf/u);
    expect(Buffer.from(pdfFetch.bytes)).toEqual(pdf);
    const pdfOpenResponsePromise = page.context().waitForEvent("response", (response) => response.url().includes(pdfRoute) && response.request().isNavigationRequest());
    const pdfPopupPromise = page.waitForEvent("popup");
    await pdfOpenLink.click();
    const pdfPopup = await pdfPopupPromise;
    const pdfOpenResponse = await pdfOpenResponsePromise;
    expect(pdfOpenResponse.status()).toBe(200);
    expect(pdfOpenResponse.headers()["content-type"]).toMatch(/^application\/pdf/u);
    await pdfPopup.close();
    const downloadPromise = page.waitForEvent("download");
    await page.getByRole("link", { name: "Скачать", exact: true }).click();
    const pdfDownload = await downloadPromise;
    expect(pdfDownload.suggestedFilename()).toBe("two-e2e-synthetic.pdf");
    expect(await readFile(await pdfDownload.path())).toEqual(pdf);
    await page.getByRole("button", { name: "Воспоминания", exact: true }).click();
    await expect(page.getByRole("link", { name: "Все воспоминания" })).toBeVisible();
    await expect(page.getByRole("tablist", { name: "Разделы воспоминаний" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Добавить фото" })).toBeVisible();
    const tripAlbumId = String(savedTrip?.albumId ?? "");
    expect(/^[0-9a-f-]{36}$/iu.test(tripAlbumId)).toBe(true);
    const tripPhotoBytes = await sharp({ create: { width: 96, height: 64, channels: 3, background: "#456" } }).png().toBuffer();
    const tripPhotoId = await uploadPhoto(owner, {
      albumId: tripAlbumId, confirmShare: true, bytes: tripPhotoBytes, name: "two-e2e-trip-photo.png",
    });
    const tripPhotos = await api(owner, "GET", `/api/couples/photos?tripId=${encodeURIComponent(tripId)}&tripOnly=1`, undefined, 200);
    const tripPhoto = (tripPhotos.data.photos as JsonRecord[]).find((item) => item.id === tripPhotoId);
    expect(tripPhoto).toBeTruthy();
    expect((tripPhoto?.tripIds as string[]).includes(tripId)).toBe(true);
    const decodedTripThumbnail = await page.evaluate(async (photoId) => {
      const image = new Image();
      image.src = `/api/couples/photos/${photoId}?variant=thumbnail`;
      await image.decode();
      return { width: image.naturalWidth, height: image.naturalHeight };
    }, tripPhotoId);
    expect(decodedTripThumbnail.width).toBeGreaterThan(0);
    expect(decodedTripThumbnail.height).toBeGreaterThan(0);
    const partnerTripPhoto = await partner.request.get(`${appOrigin}/api/couples/photos/${tripPhotoId}`);
    expect(partnerTripPhoto.status(), "shared trip album photo must be available to the partner").toBe(200);
    expect(partnerTripPhoto.headers()["content-type"]).toMatch(/^image\//u);
    await page.getByRole("button", { name: "Добавить фото", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Новая загрузка" })).toBeVisible();
    await expect(page.getByLabel("Альбом")).toHaveValue(tripAlbumId);
    await page.getByRole("button", { name: "Закрыть форму загрузки" }).click();
    await page.goto(`${appOrigin}/space?tab=collection&trip=${encodeURIComponent(tripId)}`);
    await expect(page.getByRole("button", { name: "← Все путешествия" })).toBeVisible();
    await page.getByRole("button", { name: "← Все путешествия" }).click();
    await expect(page.getByRole("button", { name: "← Вся коллекция" })).toBeVisible();
    await page.getByRole("button", { name: "← Вся коллекция" }).click();
    await expect(page.getByRole("heading", { name: "Коллекция", exact: true })).toBeVisible();
    await activateBottomNav(page, page.locator('nav[aria-label="Основная навигация"] button').filter({ hasText: "Профиль" }), testInfo.project.name);
    await page.getByRole("button", { name: "Настройки аккаунта" }).click();
    const notificationsBeforeRead = await api(owner, "GET", "/api/notifications", undefined, 200);
    const unreadCountBefore = Number(notificationsBeforeRead.data.unreadCount);
    const firstUnread = (notificationsBeforeRead.data.notifications as JsonRecord[]).find((item) => !item.read_at);
    expect(unreadCountBefore).toBeGreaterThan(0);
    expect(firstUnread).toBeTruthy();
    const notificationButton = page.getByRole("button", { name: /^Уведомления/ });
    await notificationButton.click();
    const notificationDialog = page.getByRole("dialog", { name: "Ваши уведомления" });
    await expect(notificationDialog).toBeVisible();
    const diagnostics=notificationDialog.getByRole("region",{name:"Диагностика устройства"});
    const advanced=diagnostics.getByText("Расширенная диагностика");
    await expect(diagnostics.getByText("Подписка сессии")).not.toBeVisible();
    await advanced.click();
    await expect(diagnostics.getByText("Подписка сессии")).toBeVisible();
    await advanced.click();
    await diagnostics.evaluate(el=>el.scrollIntoView({block:"center"}));
    await diagnostics.screenshot({path:testInfo.outputPath("push-device.png")});
    await expect(notificationButton).toHaveAttribute("aria-label", `Уведомления, непрочитанных: ${unreadCountBefore}`);
    const nestedScrollContainers = await notificationDialog.evaluate((element) => [...element.querySelectorAll<HTMLElement>("*")]
      .filter((child) => ["auto", "scroll"].includes(getComputedStyle(child).overflowY)).length);
    expect(nestedScrollContainers).toBe(0);
    await notificationDialog.evaluate((element) => { element.scrollTop = element.scrollHeight; });
    const closeNotifications = notificationDialog.getByRole("button", { name: "Закрыть уведомления" });
    await expect(closeNotifications).toBeInViewport();
    const notificationTitle = String(firstUnread?.title ?? "");
    await notificationDialog.getByRole("button", { name: new RegExp(notificationTitle) }).click();
    await expect(notificationDialog).toHaveCount(0);
    await expect.poll(async () => {
      const current = await api(owner, "GET", "/api/notifications", undefined, 200);
      return (current.data.notifications as JsonRecord[]).find((item) => item.id === firstUnread?.id)?.read_at ?? null;
    }).not.toBeNull();
    await activateBottomNav(page, page.locator('nav[aria-label="Основная навигация"] button').filter({ hasText: "Профиль" }), testInfo.project.name);
    await page.getByRole("button", { name: "Настройки аккаунта" }).click();
    await page.getByRole("button", { name: /^Уведомления/ }).click();
    await expect(notificationButton).toHaveAttribute("aria-label", `Уведомления, непрочитанных: ${unreadCountBefore - 1}`);
    const markAllRead = notificationDialog.getByRole("button", { name: "Прочитать всё" });
    await expect(markAllRead).toBeEnabled();
    await markAllRead.click();
    await expect(markAllRead).toBeDisabled();
    await expect.poll(async () => Number((await api(owner, "GET", "/api/notifications", undefined, 200)).data.unreadCount)).toBe(0);
    await closeDialogAndWaitForHistory(page, () => closeNotifications.click());
    await expect(notificationDialog).toHaveCount(0);
    await expect(page).toHaveURL(/[?&]settings=1(?:&|$)/);
    await page.reload();
    await expect(page.locator("main.app-shell")).toBeVisible();
    expect(Number((await api(owner, "GET", "/api/notifications", undefined, 200)).data.unreadCount)).toBe(0);
    await expect(page.getByRole("button", { name: "← Назад в профиль" })).toBeVisible();
    await page.getByRole("button", { name: "← Назад в профиль" }).click();
    await expect(page).toHaveURL(/\/space\?tab=profile$/);
    await expect(page.getByRole("tab", { name: "Мы" })).toBeVisible();
    await checkLayout(page, "profile");
    await page.getByRole("tab", { name: "Мы" }).click();
    await expect(page.getByText("В паре уже два участника — приглашение недоступно.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Создать новое приглашение" })).toHaveCount(0);

    const anchor = new Date(Date.now() + 150 * 86400000).toISOString();
    const moved = new Date(Date.now() + 3600000).toISOString();
    const series = { scope: "couple", title: "Future series", startsAt: anchor, allDay: false,
      category: "other", timeZone: "UTC", recurrence: { frequency: "daily", interval: 1 }, reminders: [] };
    const created = await api(owner, "POST", "/api/calendar/events", series, 201);
    const seriesId = asRecord(created.data.event).id;
    await api(owner, "PATCH", "/api/calendar/events", { ...series, id: seriesId, editScope: "one",
      splitAt: anchor, startsAt: moved, title: "Moved occurrence" });
    const partnerHome = await api(partner, "GET", "/api/home/summary");
    expect((partnerHome.data.nextEvents as JsonRecord[]).filter(event => event.id === seriesId))
      .toEqual([expect.objectContaining({ title: "Moved occurrence", startsAt: moved, seriesOccurrenceStart: anchor })]);

    for (const collectionCategory of ["shopping", "task"]) {
      const list = await api(partner, "POST", "/api/couples/" + collectionCategory + "-lists", { name: "Shared list" }, 201);
      expect(list.data.list).toMatchObject({ id: expect.any(String), name: "Shared list" });
      const entry = { kind: "collection", title: "Shared " + collectionCategory, collectionCategory };
      const saved = await api(partner, "POST", "/api/couples/entries", entry, 201);
      const refreshed = await api(owner, "GET", "/api/couples/entries?kind=collection&category=" + collectionCategory);
      expect(refreshed.data.entries).toContainEqual(expect.objectContaining({ ...entry, id: asRecord(saved.data.entry).id }));
    }
    const uploaded = await uploadPhoto(partner, {
      albumId: String(asRecord(album.data.album).id), confirmShare: true, bytes: png, name: "partner.png",
    });
    await api(owner, "GET", "/api/couples/photos/" + uploaded);
    await api(partner, "DELETE", "/api/couples/photos?id=" + uploaded);
    await api(owner, "GET", "/api/couples/photos/" + uploaded, undefined, 404);
    await api(owner, "DELETE", "/api/couples/photos?id=" + sharedPhotoId);
    await api(partner, "GET", "/api/couples/photos/" + sharedPhotoId, undefined, 404);
  } finally {
    await otherUser.close();
    await partner.close();
  }
});


test("smart cards: private references, live task, two send paths and retirement",async({page,browser},testInfo)=>{
  test.setTimeout(120000);
  const a=page.context(), b=await browser.newContext({baseURL:appOrigin,ignoreHTTPSErrors:true,serviceWorkers:"block"});
  try{
    await registerAndVerify(a,"Вера");
    await registerAndVerify(b,"Саша");
    const space=await api(a,"POST","/api/couples/create",{name:"Два берега"},201);
    await api(b,"POST","/api/couples/join",{token:new URL(String(asRecord(space.data.invite).link)).pathname.split("/").at(-1)});
    const base="/api/messaging/conversations";
    const id=String(asRecord((await api(a,"POST",base+"/couple",{})).data.data).id);
    const route=base+"/"+id;
    const cards=async(ctx:BrowserContext,body:object)=>asRecord((await api(ctx,"POST",route+"/cards",body)).data.data).items as JsonRecord[];
    const task={v:1,type:"task",id:asRecord((await api(a,"POST","/api/couples/entries",{kind:"collection",collectionCategory:"task",title:"Собрать рюкзак",details:{priority:"high",dueDate:"2027-01-03",assignee:"both"}},201)).data.entry).id};
    const ev={scope:"couple",title:"Прогулка у моря",startsAt:"2027-01-03T11:00:00.000Z",endsAt:"2027-01-03T13:00:00.000Z",category:"other",location:"Набережная",timeZone:"Europe/Moscow",recurrence:{frequency:"none",interval:1},allDay:false,reminders:[]};
    const event={v:1,type:"event",id:asRecord((await api(a,"POST","/api/calendar/events",ev,201)).data.event).id};
    const personal={...event,id:asRecord((await api(a,"POST","/api/calendar/events",{...ev,title:"Личная встреча",scope:"personal",visibility:"private"},201)).data.event).id};
    const wish={v:1,type:"wish",id:asRecord((await api(a,"POST","/api/profile/wishlist",{title:"Каяк",visibility:"partner"},201)).data.item).id};
    await api(b,"POST","/api/profile/wishlist/surprises",{itemId:wish.id});
    const entries=[];
    for(const type of ["note","goal","habit","media","link","recipe","place","shopping","collection"]){
      const simple=["note","goal","habit"].includes(type);
      const entry=asRecord((await api(a,"POST","/api/couples/entries",{
        title:"Карта "+type,kind:simple?type:"collection",collectionCategory:simple?undefined:type==="collection"?"date_idea":type,
        description:"Общая запись",details:{},url:type==="link"?"https://example.invalid/path":undefined
      },201)).data.entry);
      entries.push({v:1,type,id:type==="shopping"?entry.shoppingListId:entry.id});
    }
    const expense=await api(a,"POST","/api/couples/finance",{kind:"expense",title:"Ужин",category:"Кафе",amount:"345.70",currency:"RUB",splitMethod:"equal",comment:"Не в карточке"},201);
    entries.push({v:1,type:"expense",id:expense.data.id});
    const projected=await cards(b,{refs:entries});
    expect(projected.map(item=>item.ref)).toEqual(entries);
    expect(JSON.stringify(projected)).not.toContain("Не в карточке");
    expect(projected.at(-1)?.info).toContain("345");
    await api(a,"POST",route+"/cards",{refs:Array(41).fill(task)},400);
    const snapshot=await cards(a,{refs:[wish,task,event,personal]});
    expect(snapshot[0].title).toBe("Каяк");
    expect(JSON.stringify(snapshot)).not.toMatch(/surprise|planner|object_key|image_key/);
    expect(snapshot[3]).toBeNull();
    await api(a,"POST",route+"/messages",{card:personal,text:"",clientMessageId:randomUUID()},404);
    const device=randomUUID();
    await api(b,"POST","/api/notifications/push-subscription",{
      subscription:{endpoint:"http://push-sink:8765/push/"+device,keys:{auth:randomBytes(16).toString("base64url"),p256dh:randomBytes(65).toString("base64url")}}
    });
    const packet={card:wish,text:"",clientMessageId:randomUUID()};
    const post=async()=>asRecord(asRecord((await api(a,"POST",route+"/messages",packet)).data.data).message);
    const [one,two]=await Promise.all([post(),post()]);
    expect(one.id).toBe(two.id);
    await expect.poll(async()=> (await fetch("http://push-sink:8765/received/"+device)).status,{timeout:15000}).toBe(204);
    await api(b,"DELETE","/api/notifications/push-subscription",{endpoint:"http://push-sink:8765/push/"+device});
    await api(b,"POST",route+"/actions",{messageId:one.id,op:"reaction",symbol:"❤️"});
    await api(b,"POST",route+"/actions",{messageId:one.id,op:"pin"});
    const reply=asRecord(asRecord((await api(b,"POST",route+"/messages",{text:"Хорошо",replyId:one.id,clientMessageId:randomUUID()})).data.data).message);
    expect(asRecord(reply.quote).text).toBe("Желание");
    const pageData=asRecord((await api(b,"GET",route+"/messages")).data.data);
    expect(asRecord((pageData.pins as JsonRecord[])[0]).id).toBe(one.id);
    expect(((pageData.messages as JsonRecord[])[0].reactions as unknown[])).toHaveLength(1);
    await api(a,"POST",route+"/messages",{...packet,card:task},409);
    await api(a,"POST",route+"/actions",{messageId:one.id,op:"edit",version:1,text:"Подарок"});
    const edited=asRecord((await api(b,"GET",route+"/messages")).data.data).messages as JsonRecord[];
    expect(edited[0].card).toEqual(wish);
    expect(edited[0].text).toBe("Подарок");
    await api(a,"PATCH","/api/profile/wishlist",{id:wish.id,title:"Каяк",status:"want",visibility:"private"});
    expect(await cards(b,{refs:[wish]})).toEqual([null]);
    await api(a,"POST",route+"/messages",{...packet,clientMessageId:randomUUID()},404);
    await page.goto(appOrigin+"/space?tab=calendar&event="+event.id+"&eventDate="+encodeURIComponent(ev.startsAt));
    await page.locator(".calendar-event-card").filter({hasText:ev.title}).getByRole("button",{name:"Поделиться в чате"}).click();
    const dialog=page.getByRole("dialog").last();
    await expect(dialog.getByText("Прогулка у моря",{exact:true})).toBeVisible();
    await dialog.locator("textarea").fill("Встретимся здесь?");
    await page.screenshot({path:testInfo.outputPath("card-preview.png")});
    await dialog.getByText("Отправить в чат",{exact:true}).click();
    await dialog.getByText("Открыть переписку").click();
    const history=page.locator(".chat-history");
    await expect(history.getByText("Встретимся здесь?")).toBeVisible();
    await expect(history.getByText("Объект больше недоступен")).toBeVisible();
    await page.getByRole("button",{name:"Вложения",exact:true}).click();
    await dialog.getByText("Из TWO",{exact:true}).click();
    await dialog.getByPlaceholder("Поиск по названию").fill("рюкзак");
    await dialog.locator(".two-card").filter({hasText:"Собрать рюкзак"}).click();
    await dialog.getByText("Отправить в чат").click();
    await dialog.getByText("Готово").click();
    await expect(history.getByText("Собрать рюкзак")).toBeVisible({timeout:15000});
    await expect(history.getByText("Открыть в календаре")).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await page.screenshot({path:testInfo.outputPath("smart-chat.png")});
    const found=asRecord((await api(b,"POST",route+"/search",{query:"рюкзак"})).data.data).items as JsonRecord[];
    expect(found).toHaveLength(1);
    await history.getByRole("button",{name:"Выполнить",exact:true}).click();
    await expect(history.getByText(/Выполнено/)).toBeVisible();
    expect((await cards(b,{refs:[task]}))[0].done).toBe(true);
    await api(a,"DELETE","/api/couples/entries?kind=collection&id="+task.id);
    expect(await cards(b,{refs:[task]})).toEqual([null]);
    await api(a,"POST",route+"/actions",{messageId:one.id,op:"delete",version:2});
    const removed=asRecord((await api(b,"GET",route+"/messages")).data.data).messages as JsonRecord[];
    expect(removed[0].deleted).toBe(true);
    expect(removed[0].card).toBeUndefined();
    await history.getByText("Открыть в календаре").click();
    await expect(page.locator(".calendar-event-card").filter({hasText:ev.title})).toBeVisible();
    if(testInfo.project.name==="chromium-desktop"){
      const timed=async(fn:()=>Promise<unknown>)=>{const start=performance.now();await fn();return Math.round(performance.now()-start);};
      const bench=async()=>{const times=[];for(let i=0;i<5;i++)times.push(await timed(()=>api(a,"GET",route+"/messages")));return times.sort((l,r)=>l-r)[2];};
      const fill=async(card?:object)=>{for(let i=0;i<40;i++)await api(a,"POST",route+"/messages",{text:"Встреча",card,clientMessageId:randomUUID()});};
      await fill();const plain=await bench();
      await fill(event);const sealed=await bench();
      const batch=await timed(()=>cards(b,{refs:Array(40).fill(event)}));
      console.log("CARD_METRICS_MS",{plain,sealed,batch});
    }
    await api(b,"POST","/api/couples/leave",{});
    await api(b,"POST",route+"/cards",{refs:[event]},409);
    await api(a,"POST",route+"/cards",{refs:[event]},409);
    await page.goto(appOrigin+"/space?tab=chats&conversation="+id);
    await expect(history).toBeVisible({timeout:15000});
    await expect(history.getByText("Объект больше недоступен").first()).toBeVisible();
    await expect(history.getByText(ev.title)).toHaveCount(0);
    const fresh=await browser.newContext({baseURL:appOrigin,ignoreHTTPSErrors:true,serviceWorkers:"block"});
    try{
      await registerAndVerify(fresh,"Павел");
      const next=await api(fresh,"POST","/api/couples/create",{name:"Новое пространство"},201);
      await api(b,"POST","/api/couples/join",{token:new URL(String(asRecord(next.data.invite).link)).pathname.split("/").at(-1)});
      const newChat=String(asRecord((await api(b,"POST",base+"/couple",{})).data.data).id);
      await api(fresh,"GET",route+"/messages",undefined,404);
      await api(b,"POST",base+"/"+newChat+"/messages",{card:event,text:"",clientMessageId:randomUUID()},404);
    }finally{await fresh.close();}
  }finally{await b.close();}
});

test("messaging: two independent clients, receipts, reconnect and personal archive", async ({page,browser})=>{
  test.setTimeout(120_000);
  const a=page.context();
  const b=await browser.newContext({baseURL:appOrigin,ignoreHTTPSErrors:true,serviceWorkers:"block"});
  const outsider=await browser.newContext({baseURL:appOrigin,ignoreHTTPSErrors:true,serviceWorkers:"block"});
  const other=await b.newPage();
  const base="/api/messaging/conversations";
  try{
    const first=await registerAndVerify(a,"Чат один");
    await registerAndVerify(b,"Чат два");
    await registerAndVerify(outsider,"Чат три");
    const space=await api(a,"POST","/api/couples/create",{name:"Тест чата"},201);
    await api(b,"POST","/api/couples/join",{token:new URL(String(asRecord(space.data.invite).link)).pathname.split("/").at(-1)});
    const create=async(ctx:BrowserContext)=>String(asRecord((await api(ctx,"POST",base+"/couple",{})).data.data).id);
    const [id,duplicate]=await Promise.all([create(a),create(b)]);
    expect(duplicate).toBe(id);
    const path=base+"/"+id;
    const endpoint=path+"/messages";
    await api(outsider,"GET",endpoint,undefined,404);
    await api(a,"POST",base+"/couple",{kind:"direct"},400);
    await api(a,"POST",base+"/couple",{kind:"group"},400);
    await api(a,"POST",endpoint,{text:"x",clientMessageId:randomUUID(),sender_id:randomUUID()},400);
    const item={text:"🌿 Привет",clientMessageId:randomUUID()};
    const devices=[randomUUID(),randomUUID()];
    for(const device of devices)await api(b,"POST","/api/notifications/push-subscription",{
      subscription:{endpoint:"http://push-sink:8765/push/"+device,keys:{auth:randomBytes(16).toString("base64url"),p256dh:randomBytes(65).toString("base64url")}}
    });
    const pushPath="/api/notifications/push-subscription";
    const endpointFor=(index:number)=>"http://push-sink:8765/push/"+devices[index];
    const inspect=async(ctx:BrowserContext,testId?:unknown)=>(await api(ctx,"POST",pushPath,{action:"status",endpoint:endpointFor(0),testId})).data;
    expect((await inspect(a)).registered).toBe(false);
    expect((await inspect(b)).registered).toBe(true);
    const trial=(await api(b,"POST",pushPath,{action:"test",endpoint:endpointFor(0)})).data;
    expect(trial.queued).toBe(true);
    await expect.poll(async()=>asRecord((await inspect(b,trial.testId)).report).state,{timeout:15000}).toBe("accepted");
    expect((await fetch("http://push-sink:8765/received/"+devices[1])).status).not.toBe(204);
    const sent=await Promise.all([api(a,"POST",endpoint,item),api(a,"POST",endpoint,item)]);
    expect(asRecord(sent[0].data.data).message).toEqual(asRecord(sent[1].data.data).message);
    await api(a,"POST",endpoint,{...item,text:"другое"},409);
    await expect.poll(async()=>asRecord((await inspect(b)).report).accepted,{timeout:15000}).toBe(1);
    for(const device of devices){
      await expect.poll(async()=> (await fetch("http://push-sink:8765/received/"+device)).status,{timeout:15000}).toBe(204);
      await api(b,"DELETE","/api/notifications/push-subscription",{endpoint:"http://push-sink:8765/push/"+device});
    }
    await api(b,"PATCH",path+"/settings",{muted:true,hours:8});
    expect(asRecord((await api(b,"GET",path)).data.data).muted).toBe(true);
    await api(b,"PATCH",path+"/settings",{muted:false});
    await page.goto(appOrigin+"/space?tab=chats");
    await expect(page.locator(".chat-row").first()).toBeVisible();
    await checkLayout(page,"chats");
    await page.locator(".chat-row").first().click();
    await expect(page.getByText("🌿 Привет",{exact:true})).toHaveCount(1);
    await expect(page.getByText(/Принято сервером/)).toBeVisible();
    await other.goto(appOrigin+"/space?tab=chats");
    await expect(other.locator(".chat-row b")).toHaveText("1");
    await other.locator(".chat-row").first().click();
    await expect(other.getByText("🌿 Привет",{exact:true})).toBeVisible();
    await expect(page.getByText(/Прочитано/)).toBeVisible({timeout:12000});
    const input=page.getByRole("textbox",{name:"Сообщение"});
    await input.fill("Текст черновика");
    await expect(other.getByText("печатает…")).toBeVisible({timeout:9000});
    await page.goBack();
    await expect(page.locator(".chat-row").first()).toBeVisible();
    await page.locator(".chat-row").first().click();
    await expect(input).toHaveValue("Текст черновика");
    await a.setOffline(true);
    await page.getByRole("button",{name:"Отправить"}).click();
    await expect(page.getByText(/Ошибка отправки/)).toBeVisible();
    await a.setOffline(false);
    await page.getByText(/Ошибка отправки/).click();
    await expect(other.getByText("Текст черновика",{exact:true})).toBeVisible({timeout:10000});
    await other.getByRole("textbox",{name:"Сообщение"}).fill("Ответ ☀");
    await other.getByRole("button",{name:"Отправить"}).click();
    await expect(page.getByText("Ответ ☀",{exact:true})).toBeVisible({timeout:10000});
    for(const width of [320,375,390,430,768,1024,1440]){
      await page.setViewportSize({width,height:800});
      await expect.poll(()=>page.evaluate(()=>{
        const field=document.querySelector(".chat-room textarea")!.getBoundingClientRect();
        return document.documentElement.scrollWidth<=innerWidth && field.bottom<=document.querySelector(".bottom-nav")!.getBoundingClientRect().top+1;
      })).toBe(true);
    }
    const conversationUrl=page.url();
    await page.goto("about:blank");
    await api(a,"POST","/api/auth/logout",{});
    await api(a,"POST","/api/auth/login",first);
    await page.goto(conversationUrl);
    await expect(page.getByText("Ответ ☀",{exact:true})).toBeVisible();
    if(test.info().project.name==="chromium-desktop"){
      await expect.poll(async()=>asRecord((await api(a,"GET",path)).data.data).unread).toBe(0);
      const long="🌿".repeat(8000);
      await api(a,"POST",endpoint,{clientMessageId:randomUUID(),text:long});
      for(let group=0;group<6;group++)await Promise.all(Array.from({length:7},(_,i)=>
        api(a,"POST",endpoint,{clientMessageId:randomUUID(),text:"Строка "+(group*7+i)})));
      await page.reload();
      const history=page.locator(".chat-history");
      await expect(history.locator("article")).toHaveCount(40);
      const marker=history.locator("article").first().locator("p");
      const label=await marker.innerText();
      await history.evaluate(el=>{el.scrollTop=0;});
      await expect(history.locator("article")).toHaveCount(46);
      await expect(history.getByText(label,{exact:true})).toBeInViewport();
      expect(await history.locator("article p").nth(3).textContent()).toBe(long);
      await expect(page.getByText("Текст черновика",{exact:true})).toHaveCount(1);
    }
    const [race]=await Promise.all([
      a.request.post(appOrigin+endpoint,{headers:{origin:appOrigin!},data:{text:"Параллельная отправка",clientMessageId:randomUUID()}}),
      api(b,"POST","/api/couples/leave",{})
    ]);
    expect([200,409]).toContain(race.status());
    const archived=asRecord((await api(b,"GET",endpoint)).data.data).messages as JsonRecord[];
    expect(archived.some(m=>m.text==="Параллельная отправка")).toBe(race.status()===200);
    await expect(page.getByText(/Только чтение/)).toBeVisible({timeout:12000});
    await expect(input).toHaveCount(0);
    await api(b,"POST",endpoint,{text:"x",clientMessageId:randomUUID()},409);
    await api(a,"PATCH",path+"/settings",{hidden:true});
    const list=async(ctx:BrowserContext)=>asRecord((await api(ctx,"GET",base)).data.data).items as JsonRecord[];
    expect(await list(a)).toHaveLength(0);
    expect(await list(b)).toHaveLength(1);
    for(const next of [b,outsider]){
      const invite=await api(a,"POST","/api/couples/invite",{});
      await api(next,"POST","/api/couples/join",{token:new URL(String(invite.data.link)).pathname.split("/").at(-1)});
      const fresh=await create(next);
      expect(fresh).not.toBe(id);
      expect(asRecord((await api(next,"GET",base+"/"+fresh+"/messages")).data.data).messages).toEqual([]);
      if(next===b) await api(b,"POST","/api/couples/leave",{});
    }
    await api(outsider,"GET",endpoint,undefined,404);
  }finally{await b.close();await outsider.close();}
});

test("booking documents: picker, private upload, retry and deletion", async ({ page, browser }, testInfo) => {
  test.setTimeout(120_000);
  const owner = page.context();
  const partner = await browser.newContext({ baseURL: appOrigin, ignoreHTTPSErrors: true });
  const third = await browser.newContext({ baseURL: appOrigin, ignoreHTTPSErrors: true });
  try {
    await registerAndVerify(owner, "Мария");
    await registerAndVerify(partner, "Иван");
    await registerAndVerify(third, "Антон");
    const space = await api(owner, "POST", "/api/couples/create", { name: "Озеро" }, 201);
    const token = new URL(String(asRecord(space.data.invite).link)).pathname.split("/").at(-1);
    await api(partner, "POST", "/api/couples/join", { token });
    await api(third, "POST", "/api/couples/create", { name: "Горы" }, 201);
    const trip = await api(owner, "POST", "/api/couples/trips", {
      title: "Тест билетов", country: "Россия", cities: ["Москва"], startsOn: "2027-06-10",
      endsOn: "2027-06-14", status: "planned", description: "",
    }, 201);
    const tripId = String(asRecord(trip.data.trip).id);
    const booking = await api(owner, "POST", "/api/couples/trips/items", {
      type: "booking", tripId, bookingType: "lodging", title: "Озёрный отель",
      startsAt: "2027-06-10T12:00:00.000Z", endsAt: "2027-06-14T10:00:00.000Z",
      address: "Тест", reference: "TWO", amount: "1000", currency: "RUB", url: "", status: "planned",
    }, 201);
    const path = "/api/couples/trips/bookings/" + asRecord(booking.data.item).id + "/attachments";
    await page.goto(appOrigin + "/space?tab=collection");
    await page.getByRole("button", { name: "Путешествия" }).click();
    await page.getByRole("button", { name: /Тест билетов/ }).click();
    const tab = page.getByRole("button", { name: "Бронирования", exact: true });
    await tab.click();
    const section = page.getByRole("region", { name: "Вложения бронирования" });
    const add = section.getByRole("button", { name: "Добавить документ" });
    const choose = async (files: {name:string;mimeType:string;buffer:Buffer}[]) => {
      await expect(add).toBeEnabled();
      await add.evaluate(el => el.scrollIntoView({ block:"center", behavior:"instant" }));
      expect(await add.evaluate(el => {
        const r = el.getBoundingClientRect();
        return r.width >= 44 && r.height >= 44 && el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
      })).toBe(true);
      const [picker] = await Promise.all([page.waitForEvent("filechooser"),
        testInfo.project.name === "chromium-desktop" ? add.click() : add.tap()]);
      expect(picker.isMultiple()).toBe(true);
      await picker.setFiles(files);
    };
    const pdf = { name:"ticket.pdf", mimeType:"application/pdf",
      buffer:Buffer.from("%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\n%%EOF\n") };
    const image = sharp({create:{width:80,height:60,channels:3,background:"green"}});
    const png = { name:"lake.png", mimeType:"image/png", buffer:await image.png().toBuffer() };
    const link = (name:string) => section.getByRole("link",{name,exact:true});
    // Fail exactly the first booking POST at the browser transport layer.
    // WebKit can lose the *next* file's bytes during page.route teardown.
    // Port 1 is browser-blocked. The PNG and the PDF retry use native XHR.
    await page.evaluate(path => {
      const prototype = XMLHttpRequest.prototype;
      const open = prototype.open;
      prototype.open = function (method: string, url: string | URL, ...args: unknown[]) {
        const target = new URL(url, location.href);
        if (method === "POST" && target.origin === location.origin && target.pathname === path) {
          prototype.open = open;
          target.port = "1";
        }
        Reflect.apply(open, this, [method, target.href, ...args]);
      };
    }, path);
    const pngSaved = page.waitForResponse(response =>
      new URL(response.url()).pathname === path && response.request().method() === "POST");
    await choose([pdf,png]);
    expect((await pngSaved).status()).toBe(201);
    await expect(link("lake.png")).toBeVisible({timeout:15000});
    await expect(section.getByRole("alert")).toContainText("Соединение прервалось");
    await section.getByRole("button",{name:"Повторить"}).click();
    await expect(link(pdf.name)).toBeVisible();
    await expect(link("lake.png")).toHaveCount(1);
    await choose([
      {name:"map.jpeg",mimeType:"image/jpeg",buffer:await image.jpeg().toBuffer()},
      {name:"map.webp",mimeType:"image/webp",buffer:await image.webp().toBuffer()},
      {name:"a.heic",mimeType:"image/heic",buffer:await readFile("tests/fixtures/heic/basic-8bit-srgb.heic")},
      {name:"b.heif",mimeType:"image/heif",buffer:await readFile("tests/fixtures/heic/generic-mif1-brand.heif")},
    ]);
    for (const name of ["map.jpeg","map.webp","a.jpg","b.jpg"]) await expect(link(name)).toBeVisible({timeout:20000});
    await page.reload();
    await tab.click();
    await expect(link("lake.png")).toBeVisible();
    await expect(link(pdf.name)).toBeVisible();
    await link("lake.png").click();
    const dialog = page.getByRole("dialog");
    await dialog.locator("img").evaluate((el:HTMLImageElement) => el.decode());
    await closeDialogAndWaitForHistory(page, () => dialog.getByRole("button",{name:"Закрыть окно"}).click());
    await expect(add).toBeEnabled();
    const listed = (await api(partner,"GET",path)).data.attachments as JsonRecord[];
    expect(listed).toHaveLength(6);
    const src = "/api/couples/trips/attachments/"+listed.find(item => item.fileName===pdf.name)!.id;
    const response = await partner.request.get(appOrigin+src+"?download=1");
    expect(response.status()).toBe(200);
    expect(response.headers()["cache-control"]).toContain("no-store");
    expect(await response.body()).toEqual(pdf.buffer);
    await api(third,"GET",src,undefined,404);
    await api(third,"DELETE",src,undefined,404);
    const post = (context:BrowserContext,file:typeof pdf) => context.request.post(appOrigin+path,{headers:{origin:appOrigin!},multipart:{file}});
    expect((await post(third,pdf)).status()).toBe(404);
    expect((await post(owner,{...png,buffer:pdf.buffer})).status()).toBe(415);
    if(testInfo.project.name==="chromium-desktop"){
      expect((await post(owner,{...pdf,buffer:Buffer.alloc(21*1024*1024)})).status()).toBe(413);
      const large = Buffer.concat([pdf.buffer.subarray(0,-6),Buffer.alloc(11*1024*1024,32),Buffer.from("%%EOF\n")]);
      expect((await post(owner,{...pdf,name:"large.pdf",buffer:large})).status()).toBe(201);
    }
    await choose([{...pdf,name:"unsafe.exe"}]);
    await expect(section.getByRole("alert")).toContainText("Выберите PDF");
    await section.getByRole("button",{name:"Убрать"}).click();
    const remove = section.getByRole("button",{name:"Удалить ticket.pdf"});

    await remove.click();
    await page.locator(".two-confirmation").getByRole("button",{name:"Отмена"}).click();
    await expect(link(pdf.name)).toBeVisible();

    await remove.click();
    await page.locator(".two-confirmation").getByRole("button",{name:"Удалить файл"}).click();
    await expect(link(pdf.name)).toHaveCount(0);
    await api(partner,"GET",src,undefined,404);
    await page.getByRole("button",{name:"← Все путешествия"}).click();
    await expect(page.getByRole("button",{name:/Тест билетов/})).toBeVisible();
  } finally { await partner.close(); await third.close(); }
});

test("rich messaging: encrypted media, revisions and archive", async ({page,browser},testInfo)=>{
  test.setTimeout(120000);
  const a=page.context();
  const b=await browser.newContext({baseURL:appOrigin,ignoreHTTPSErrors:true,serviceWorkers:"block"});
  const outsider=await browser.newContext({baseURL:appOrigin,ignoreHTTPSErrors:true,serviceWorkers:"block"});
  const other=await b.newPage();
  const desktop=testInfo.project.name==="chromium-desktop";
  const shot=async(name:string)=>{
    if(!desktop||process.env.TWO_RICH_SCREENSHOTS!=="1")return;
    const original=page.viewportSize()!;
    for(const width of [320,375,390,430,768,1440]){
      await page.setViewportSize({width,height:844});
      await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
      await page.screenshot({path:testInfo.outputPath(name+"-"+width+".png")});
    }
    await page.setViewportSize(original);
  };
  try{
    await registerAndVerify(a,"Анна");
    await registerAndVerify(b,"Михаил");
    await registerAndVerify(outsider,"Ирина");
    const separate=await api(outsider,"POST","/api/couples/create",{name:"Другая пара"},201);
    const space=await api(a,"POST","/api/couples/create",{name:"Двое"},201);
    await api(b,"POST","/api/couples/join",{token:new URL(String(asRecord(space.data.invite).link)).pathname.split("/").at(-1)});
    const id=String(asRecord((await api(a,"POST","/api/messaging/conversations/couple",{})).data.data).id);
    const route="/api/messaging/conversations/"+id;
    const result=async(ctx:BrowserContext,path:string,body?:object)=>asRecord((await api(ctx,body?"POST":"GET",route+path,body)).data.data);
    const send=async(ctx:BrowserContext,text:string,extra={})=>asRecord((await result(ctx,"/messages",{text,clientMessageId:randomUUID(),...extra})).message);
    const msg=await send(a,"Привет из поездки");
    const action=async(ctx:BrowserContext,op:string,extra={},status=200)=>api(ctx,"POST",route+"/actions",{op,messageId:msg.id,...extra},status);
    await action(b,"delete",{version:1},403);
    await action(b,"edit",{version:1,text:"чужой"},403);
    await api(b,"POST",route+"/messages",{text:"нет",replyId:randomUUID(),clientMessageId:randomUUID()},404);
    await page.goto(appOrigin+"/space?tab=chats");
    await expect(page.locator(".chat-row")).toBeVisible();
    await shot("list");
    await page.locator(".chat-row").click();
    await other.goto(page.url());
    await expect(other.getByText("Привет из поездки",{exact:true})).toBeVisible();
    const menu=page.getByRole("button",{name:"Действия сообщения"}).first();
    const input=page.getByRole("textbox",{name:"Сообщение"});
    await input.fill("Неотправленный черновик");
    await menu.click();
    await closeDialogAndWaitForHistory(page,()=>page.getByRole("button",{name:"Изменить",exact:true}).click());
    await expect(input).toHaveValue("Привет из поездки");
    await input.fill("Временная правка");
    await page.locator(".chat-mode button").click();
    await expect(input).toHaveValue("Неотправленный черновик");
    await menu.click();
    await expect(page.getByText("Ответить",{exact:true})).toBeVisible();
    await expect(page.locator(".bottom-nav")).toBeHidden();
    await shot("actions");
    await page.getByText("Ответить",{exact:true}).click();
    await input.fill("Тёплый вечер");
    const png=await sharp({create:{width:256,height:180,channels:3,background:"#3f806f"}}).png().toBuffer();
    const file={name:"forest.png",mimeType:"image/png",buffer:png};
    const select=page.locator(".chat-compose input[type=file]");
    const attach=page.getByRole("button",{name:"Вложения",exact:true});
    await (desktop?attach.click():attach.tap());
    const filesOption=page.getByRole("button",{name:"Фото, видео или документ"});
    const [chooser]=await Promise.all([page.waitForEvent("filechooser"),desktop?filesOption.click():filesOption.tap()]);
    await page.route("**/files/*",route=>route.abort(),{times:1});
    await chooser.setFiles([file,{...file,name:"lake.png"},{name:"Дневник.txt",mimeType:"text/plain",buffer:Buffer.from("У озера")}]);
    const submit=page.getByRole("button",{name:"Отправить",exact:true});
    const retry=page.locator(".chat-previews").getByRole("button",{name:"Повторить"});
    await expect(retry).toBeVisible();
    await expect(submit).toBeDisabled();
    await retry.click();
    await expect(submit).toBeEnabled({timeout:15000});
    await shot("uploads");
    await submit.click();
    await expect(other.locator(".chat-files img")).toHaveCount(2,{timeout:12000});
    await page.locator(".chat-files img").first().click();
    await expect(page.getByRole("dialog").locator("img")).toBeVisible();
    await page.getByRole("dialog").locator("img").evaluate((el:HTMLImageElement)=>el.decode());
    await shot("gallery");
    await page.getByText("Следующая",{exact:true}).click();
    await closeDialogAndWaitForHistory(page,()=>page.getByRole("button",{name:"Закрыть окно"}).click());
    const history=async(ctx:BrowserContext)=>(await result(ctx,"/messages")).messages as JsonRecord[];
    const sent=(await history(b))[1];
    expect(asRecord(sent.quote).text).toBe("Привет из поездки");
    const files=sent.files as JsonRecord[];
    const src=route+"/files/"+files[2].id;
    const download=await b.request.get(appOrigin+src);
    expect(download.headers()["content-disposition"]).toContain("attachment");
    expect(await download.text()).toBe("У озера");
    if(desktop){
      const doc=page.locator(".document").getByRole("button",{name:"Скачать"});
      await page.route("**/files/*?download",r=>r.abort(),{times:1});
      await doc.click();
      await expect(page.locator(".document [role=alert]")).toBeVisible();
      const [saved]=await Promise.all([page.waitForEvent("download"),page.locator(".document button").click()]);
      expect(await readFile(await saved.path())).toEqual(Buffer.from("У озера"));
    }
    await api(b,"GET",src,undefined,401,{"X-Two-Account":randomUUID()});
    await api(b,"GET",route+"/files/"+randomUUID(),undefined,404);
    await api(a,"POST",route+"/uploads",{clientMessageId:randomUUID(),name:"big.txt",mime:"text/plain",size:8388609},400);
    await api(a,"POST",route+"/messages",{text:"",clientMessageId:randomUUID(),files:Array.from({length:11},()=>randomUUID())},400);
    await api(a,"POST",route+"/uploads",{clientMessageId:randomUUID(),name:"x.png",mime:"text/html",size:40},400);
    await api(outsider,"GET",src,undefined,404);
    await api(a,"GET",src.replace(id,randomUUID()),undefined,404);
    await action(b,"reaction",{symbol:"👍"});
    await action(b,"reaction",{symbol:"❤️"});
    await expect(page.locator(".chat-meta").first()).toContainText("❤️",{timeout:9000});
    await action(b,"reaction",{symbol:""});
    await action(a,"edit",{text:"Снова в пути",version:1});
    await action(a,"edit",{text:"Конфликт",version:1},409);
    await expect(other.locator(".chat-quote").first()).toContainText("Снова в пути",{timeout:10000});
    await page.locator(".chat-quote").first().click();
    await action(b,"pin");
    await expect(page.getByText(/Закреплено · 1 —/)).toBeVisible({timeout:9000});
    await shot("pinned");
    await action(b,"unpin");
    await action(b,"hide");
    expect((await result(b,"/search",{query:"пути"})).items).toEqual([]);
    expect((await history(b))[1].quote).toBeNull();
    await action(a,"delete",{version:2});
    expect((await history(a))[1].quote).toBeNull();
    await expect(page.getByText("Сообщение удалено",{exact:true})).toBeVisible({timeout:10000});
    await page.getByRole("button",{name:"Поиск",exact:true}).click();
    await page.getByPlaceholder("Текст или имя файла").fill("ДНЕВНИК");
    await page.getByText("Найти",{exact:true}).click();
    await expect(page.locator(".chat-result")).toHaveCount(1);
    await shot("search");
    await page.locator(".chat-result").click();
    const clientMessageId=randomUUID();
    const session=await result(a,"/uploads",{clientMessageId,name:"a.txt",mime:"text/plain",size:5});
    const url=appOrigin+route+"/files/"+session.id;
    const put=async(ctx:BrowserContext)=>ctx.request.put(url,{headers:{origin:appOrigin!},data:Buffer.from("hello")});
    expect((await put(b)).status()).toBe(404);
    expect((await put(a)).status()).toBe(200);
    expect((await put(a)).status()).toBe(200);
    const another=await send(a,"",{clientMessageId,files:[session.id]});
    expect((await send(a,"",{clientMessageId,files:[session.id]})).id).toBe(another.id);
    const range=await b.request.get(url,{headers:{Range:"bytes=1-3"}});
    expect(range.status()).toBe(206);
    expect(await range.text()).toBe("ell");
    await action(a,"delete",{messageId:another.id,version:1});
    expect((await b.request.get(url)).status()).toBe(404);
    const cancel=await result(a,"/uploads",{clientMessageId:randomUUID(),name:"a.txt",mime:"text/plain",size:5});
    await result(a,"/cancel",{id:cancel.id});
    await api(a,"POST",route+"/messages",{clientMessageId:randomUUID(),text:"",files:[cancel.id]},409);
    if(desktop){
      await page.evaluate(()=>{
        const original=navigator.mediaDevices;
        Object.defineProperty(original,"getUserMedia",{value:async()=>{
          const ctx=new AudioContext(),osc=ctx.createOscillator(),dest=ctx.createMediaStreamDestination();
          osc.connect(dest);osc.start();await ctx.resume();return dest.stream;
        }});
      });
      await page.getByRole("button",{name:"Записать голосовое"}).click();
      await expect(page.locator(".voice-record")).toContainText("0:01");
      await page.getByText("Стоп",{exact:true}).click();
      await expect(submit).toBeEnabled({timeout:10000});
      await submit.click();
      const audio=other.locator("audio").first();
      await expect(audio).toBeVisible({timeout:10000});
      await audio.evaluate(async(el:HTMLAudioElement)=>{el.muted=true;await el.play();});
      const video=await page.evaluate(async()=>{
        const canvas=document.createElement("canvas");
        const stream=canvas.captureStream(10);
        const rec=new MediaRecorder(stream,{mimeType:"video/webm;codecs=vp8"});
        const parts:Blob[]=[];
        rec.ondataavailable=e=>parts.push(e.data);
        const done=new Promise<void>(ok=>rec.onstop=()=>ok());
        rec.start();
        for(let i=0;i<10;i++){canvas.getContext("2d")!.fillRect(i*10,10,30,30);await new Promise(r=>setTimeout(r,80));}
        rec.stop();await done;return Array.from(new Uint8Array(await new Blob(parts).arrayBuffer()));
      });
      await select.setInputFiles({name:"trip.webm",mimeType:"video/webm",buffer:Buffer.from(video)});
      await expect(submit).toBeEnabled({timeout:12000});
      await submit.click();
      await expect(other.locator("video")).toBeVisible({timeout:10000});
      await other.locator("video").evaluate(async(el:HTMLVideoElement)=>{el.muted=true;await el.play();});
      await shot("media");
    }
    await api(b,"POST","/api/couples/leave",{});
    await expect(page.getByText(/Только чтение/)).toBeVisible({timeout:10000});
    expect((await b.request.get(appOrigin+src)).status()).toBe(200);
    await action(a,"reaction",{symbol:"👍"},409);
    await shot("archive");
    await api(b,"POST","/api/couples/join",{token:new URL(String(asRecord(separate.data.invite).link)).pathname.split("/").at(-1)});
    const fresh=String(asRecord((await api(b,"POST","/api/messaging/conversations/couple",{})).data.data).id);
    expect(fresh).not.toBe(id);
    await api(outsider,"GET",src,undefined,404);
    await api(outsider,"GET",src.replace(id,fresh),undefined,404);
    await api(b,"POST","/api/messaging/conversations/"+fresh+"/messages",{text:"ответ",replyId:sent.id,clientMessageId:randomUUID()},404);
    expect((await result(b,"/search",{query:"Дневник"})).items).toHaveLength(1);
  }finally{await b.close();await outsider.close();}
});

test("message push link resolves only live membership and preserves personal preferences",async({page,browser})=>{
  test.setTimeout(90000);
  const a=page.context();
  const b=await browser.newContext({baseURL:appOrigin,ignoreHTTPSErrors:true,serviceWorkers:"block"});
  try{
    await registerAndVerify(a,"Тест перехода");
    await registerAndVerify(b,"Тест настроек");
    const space=await api(a,"POST","/api/couples/create",{name:"Проверка уведомлений"},201);
    await api(b,"POST","/api/couples/join",{token:new URL(String(asRecord(space.data.invite).link)).pathname.split("/").at(-1)});
    const base="/api/messaging/conversations";
    const id=String(asRecord((await api(a,"POST",base+"/couple",{})).data.data).id);
    const list=asRecord((await api(a,"GET",base)).data.data).items as JsonRecord[];
    const link=appOrigin+"/space?tab=chats&push="+list[0].hint;
    await api(b,"POST",base+"/"+id+"/messages",{text:"Из уведомления",clientMessageId:randomUUID()});
    await page.goto(link);
    await expect(page.getByText("Из уведомления",{exact:true})).toBeVisible({timeout:15000});
    await expect(page.getByText("Новые сообщения",{exact:true})).toBeVisible();
    const subPath="/api/notifications/push-subscription";
    const device=randomUUID();
    const endpoint="http://push-sink:8765/push/"+device;
    const subscription={endpoint,keys:{auth:randomBytes(16).toString("base64url"),p256dh:randomBytes(65).toString("base64url")}};
    await api(b,"POST",subPath,{subscription});
    await api(b,"POST",subPath,{subscription});
    const report=async(testId?:unknown)=>asRecord((await api(b,"POST",subPath,{action:"status",endpoint,testId})).data.report);
    const path=base+"/"+id;
    const response=await api(a,"POST",path+"/messages",{text:"Уже прочитано",clientMessageId:randomUUID()});
    const throughSeq=String(asRecord(asRecord(response.data.data).message).seq);
    await api(b,"POST",path+"/read",{throughSeq});
    await expect.poll(async()=> (await report()).stopped,{timeout:15000}).toBe(1);
    expect(await report()).toMatchObject({messages:1,accepted:0});
    expect((await fetch("http://push-sink:8765/received/"+device)).status).toBe(404);
    expect((await fetch("http://push-sink:8765/simulate/503/"+device,{method:"POST"})).status).toBe(204);
    const trial=(await api(b,"POST",subPath,{action:"test",endpoint})).data;
    await expect.poll(()=>report(trial.testId),{timeout:15000}).toMatchObject({state:"retry",status:503});
    await expect.poll(()=>report(trial.testId),{intervals:[3000],timeout:45000}).toMatchObject({state:"accepted",status:201});
    await api(b,"DELETE",subPath,{endpoint});
    await api(a,"POST","/api/notifications",{action:"messages",enabled:false,sounds:true});
    expect((await api(a,"GET","/api/notifications")).data.messages).toEqual({enabled:false,sounds:true});
    expect((await api(b,"GET","/api/notifications")).data.messages).toEqual({enabled:true,sounds:false});
    await api(b,"POST","/api/couples/leave",{});
    await page.goto(link);
    await expect(page.getByText(/Переписка больше недоступна/)).toBeVisible({timeout:15000});
    await expect(page.locator(".chat-room")).toHaveCount(0);
  }finally{await b.close()}
});
