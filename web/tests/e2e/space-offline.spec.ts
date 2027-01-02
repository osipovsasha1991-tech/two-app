import {test} from "./offline-browser";
import {expect} from "@playwright/test";
import {randomUUID} from "node:crypto";
import {api,registerAndVerify} from "./local-accounts";
import {closeDialogAndWaitForHistory} from "./dialog-history";

test.use({serviceWorkers:"allow"});

const entries="/api/couples/entries";
const finance="/api/couples/finance";
const trips="/api/couples/trips";
const endpoint="/api/offline";
const collection="/space?tab=collection&module=";

test("Расход отправляется повторно после потери ответа без второго списания",async({page,context})=>{
  await registerAndVerify(context,"Ева");
  await api(context,"POST","/api/couples/create",{name:"Дома"},201);
  const keys:string[]=[];
  await page.exposeFunction("recordAttempt",(key:string)=>keys.push(key));
  // WebKit can deliver a service worker request outside page.route. Drop
  // only the first successful response, after the real server committed.
  await page.addInitScript(()=>{
    const request=window.fetch.bind(window);
    window.fetch=async (url,options)=>{
      const result=await request(url,options);
      if(url==="/api/offline"&&options?.method==="POST"&&result.ok) {
        const record=(window as Window & {recordAttempt?:(key:string)=>Promise<number>}).recordAttempt!;
        if(await record(JSON.parse(String(options.body)).key)===1) throw new TypeError("Connection lost");
      }
      return result;
    };
  });
  const ready=page.waitForResponse(r=>r.ok()&&decodeURIComponent(r.url()).includes("path="+finance+"?period=month"));
  await page.goto(collection+"finance");
  await ready;
  await page.getByRole("button",{name:"＋ Расход"}).click();
  await page.getByPlaceholder("За что заплатили").fill("Кофе");
  await page.locator("form").filter({has:page.getByPlaceholder("За что заплатили")}).getByPlaceholder("Сумма",{exact:true}).fill("250");
  await page.getByRole("button",{name:"Добавить расход"}).click();
  await expect(page.getByText("Кофе",{exact:true})).toHaveCount(1);
  await expect.poll(()=>keys.length,{timeout:20000}).toBeGreaterThan(1);
  await expect(page.locator("[data-space-sync]")).toHaveCount(0,{timeout:10000});
  expect(new Set(keys).size).toBe(1);
  expect((await api(context,"GET",finance+"?period=all")).data.expenses).toMatchObject([{title:"Кофе"}]);
});

test("Правка партнёра не теряется и не блокирует вторую заметку",async({page,context,browser,baseURL})=>{
  const partner=await browser.newContext({baseURL,ignoreHTTPSErrors:true,serviceWorkers:"block"});
  try {
    await registerAndVerify(context,"Саша");
    await registerAndVerify(partner,"Женя");
    const pair=await api(context,"POST","/api/couples/create",{name:"Дома"},201);
    const {link}=pair.data.invite as {link:string};
    await api(partner,"POST","/api/couples/join",{token:new URL(link).pathname.split("/").at(-1)});
    const peer=(await api(partner,"GET",endpoint)).data as {scope:string;membership:string};
    const path="/api/couples/task-lists";
    await api(partner,"POST",endpoint,{path,method:"POST",key:randomUUID(),body:{name:"Летние планы"}},200,
      {"X-Two-Scope":peer.scope,"X-Two-Membership":peer.membership});
    expect((await api(context,"GET",path)).data.lists).toEqual(expect.arrayContaining([expect.objectContaining({name:"Летние планы"})]));
    const note={kind:"note",title:"Вечер",description:"Театр",details:{pinned:false}};
    const {id}=(await api(partner,"POST",entries,note,201)).data.entry as {id:string};
    await page.goto(collection+"note");
    const record=page.locator("#collection-entry-"+id);
    await expect(record).toContainText("Вечер");
    await context.setOffline(true);
    await record.getByLabel("Изменить запись").click();
    await record.getByLabel("Название",{exact:true}).fill("Концерт");
    await record.getByRole("button",{name:"Сохранить",exact:true}).click();
    await expect(record.getByRole("heading",{name:"Концерт"})).toBeVisible();
    await page.getByRole("button",{name:"Добавить заметку"}).click();
    await page.getByRole("dialog").getByLabel("Название",{exact:true}).fill("Вторая заметка");
    await page.getByRole("dialog").getByRole("button",{name:"Добавить заметку"}).click();
    await expect(page.locator("[data-space-sync]")).toContainText("Ожидают отправки · 2");
    await api(partner,"PATCH",entries,{...note,id,title:"Балет"});
    await context.setOffline(false);
    const titles=async()=>((await api(partner,"GET",entries+"?kind=note")).data.entries as {title:string}[]).map(r=>r.title).sort();
    await expect(page.locator("[data-space-sync]")).toContainText("Ожидают отправки · 1",{timeout:15000});
    expect(await titles()).toEqual(["Балет","Вторая заметка"]);
    await page.getByRole("button",{name:"Применить мою правку"}).click();
    await expect.poll(titles).toEqual(["Вторая заметка","Концерт"]);
    await expect(page.locator("[data-space-sync]")).toHaveCount(0);
  } finally {await partner.close();}
});

test("Офлайн после перезапуска · событие, заметка, поездка с вещами и расход",async({page,context})=>{
  test.setTimeout(120000);
  await registerAndVerify(context,"Саша");
  await api(context,"POST","/api/couples/create",{name:"Наш дом"},201);
  const calendar="/api/calendar/events";
  const loaded=page.waitForResponse(r=>r.ok()&&decodeURIComponent(r.url()).includes("path="+finance+"?period=month"));
  await page.goto("/space?tab=calendar");
  await loaded;
  await expect.poll(()=>page.evaluate(async()=>
    !!navigator.serviceWorker.controller && !!(await caches.match("/offline-shopping"))),
    {timeout:15000}).toBe(true);
  await context.setOffline(true);
  const queued=(n:number)=>expect(page.locator("[data-space-sync]")).toContainText("Ожидают отправки · "+n);
  await page.getByRole("button",{name:"Добавить событие",exact:true}).click();
  await page.getByLabel("Название",{exact:true}).fill("Вечер у моря");
  await closeDialogAndWaitForHistory(page,()=>page.getByRole("button",{name:"Сохранить событие"}).click());
  await queued(1);
  await page.reload();
  await expect(page.getByText("Вечер у моря",{exact:true}).first()).toBeVisible();
  await page.goto(collection+"note");
  await page.getByRole("button",{name:"Добавить заметку"}).click();
  await page.getByRole("dialog").getByLabel("Название",{exact:true}).fill("Билеты в музей");
  await page.getByRole("dialog").getByRole("button",{name:"Добавить заметку"}).click();
  await queued(2);
  await expect(page.getByRole("heading",{name:"Билеты в музей"})).toBeVisible();
  await page.goto(collection+"trips");
  await page.getByRole("button",{name:/Новая поездка/}).click();
  await page.getByPlaceholder("Название поездки").fill("К морю");
  await page.getByPlaceholder("Страна").fill("Россия");
  await page.getByPlaceholder("Города через запятую").fill("Сочи");
  await page.getByRole("button",{name:"Создать путешествие"}).click();
  await queued(3);
  await page.locator('[data-trip-tab="Список вещей"]').click();
  await page.getByPlaceholder("Добавить вещь").fill("Книга");
  await page.getByRole("button",{name:"Добавить в список"}).click();
  await queued(4);
  await page.locator('[data-trip-tab="Маршрут"]').click();
  await page.getByPlaceholder("Название",{exact:true}).fill("Набережная");
  await page.getByRole("button",{name:"Добавить маршрут"}).click();
  await queued(5);
  await page.locator('[data-trip-tab="Бронирования"]').click();
  await page.getByPlaceholder("Название",{exact:true}).fill("Гостиница");
  await page.getByRole("button",{name:"Добавить бронь"}).click();
  await queued(6);
  await page.goto("/space?tab=calendar");
  await expect(page.getByText("К морю",{exact:true}).first()).toBeVisible();
  await expect(page.getByText("Набережная",{exact:true}).first()).toBeVisible();
  await page.goto(collection+"finance");
  await page.getByRole("button",{name:"＋ Расход"}).click();
  await page.getByPlaceholder("За что заплатили").fill("Ужин");
  await page.locator("form").filter({has:page.getByPlaceholder("За что заплатили")}).getByPlaceholder("Сумма",{exact:true}).fill("105.25");
  await page.getByText("Поездка и комментарий",{exact:true}).click();
  await page.locator("select").filter({has:page.locator("option",{hasText:"К морю"})}).first().selectOption({label:"К морю"});
  await page.getByRole("button",{name:"Добавить расход"}).click();
  await queued(7);
  await page.reload();
  await queued(7);
  await expect(page.getByText("Ужин",{exact:true}).first()).toBeVisible();
  await context.setOffline(false);
  await expect(page.locator("[data-space-sync]")).toHaveCount(0,{timeout:30000});
  const read=async(path:string)=>(await api(context,"GET",path)).data;
  const result=await read(trips);
  const [trip]=result.trips as {id:string}[];
  expect(result.packing).toMatchObject([{title:"Книга",tripId:trip.id}]);
  expect(result.bookings).toMatchObject([{title:"Гостиница",tripId:trip.id}]);
  expect(result.itinerary).toMatchObject([{title:"Набережная",tripId:trip.id,location:""}]);
  expect((await read(finance+"?period=all")).expenses).toMatchObject([{title:"Ужин",tripId:trip.id}]);
  expect((await read(entries+"?kind=note")).entries).toMatchObject([{title:"Билеты в музей"}]);
  const from=new Date(Date.now()-86400000*2).toISOString();
  const to=new Date(Date.now()+86400000*2).toISOString();
  expect((await read(calendar+"?from="+from+"&to="+to)).events).toEqual(expect.arrayContaining([expect.objectContaining({title:"Вечер у моря"})]));

  // Simulate Set-Cookie from an already dispatched snapshot arriving after
  // logout. A stale response must not make either encrypted store readable.
  const late=(await context.cookies()).filter(c=>["two_shopping","two_offline_snapshot"].includes(c.name));
  expect(late).toHaveLength(2);
  await api(context,"POST","/api/auth/logout");
  await context.addCookies(late);
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByText(/Покупки закрыты/)).toBeVisible();
  await expect(page.getByText("Ужин",{exact:true})).toHaveCount(0);
});

test("Повторная отправка расхода, конфликт версий и проверка состава пары",async({context})=>{
  await registerAndVerify(context,"Женя");
  await api(context,"POST","/api/couples/create",{name:"Дома"},201);
  const {scope,membership}= (await api(context,"GET",endpoint)).data as {scope:string;membership:string};
  const headers={"X-Two-Scope":scope,"X-Two-Membership":membership};
  const body={kind:"expense",title:"Продукты",amount:"123.45",currency:"RUB",category:"Дом",
    paidBy:scope.split(":")[0],paidOn:new Date().toISOString().slice(0,10),splitMethod:"equal"};
  const op={key:randomUUID(),path:finance,method:"POST",body};
  const post=async(input:unknown,status=200)=>(await api(context,"POST",endpoint,input,status,headers)).data;
  const [first,second]=await Promise.all([post(op),post(op)]);
  expect(first.id).toBe(second.id);
  expect([first.replayed,second.replayed]).toContain(true);
  await post({...op,body:{...body,title:"Изменено"}},400);
  const changed={...body,id:first.id,title:"Овощи"};
  await api(context,"PATCH",finance,changed);
  const edit={key:randomUUID(),path:finance,method:"PATCH",version:first.version,body:{...changed,title:"Фрукты"}};
  const conflict=await post(edit,409);
  expect(conflict.conflict).toBeTruthy();
  await api(context,"POST",endpoint,edit,403,{...headers,"X-Two-Membership":"old"});
  const rows=(await api(context,"GET",finance+"?period=all")).data.expenses;
  expect(rows).toMatchObject([{title:"Овощи"}]);
  await post({...edit,key:randomUUID(),version:conflict.conflict});
  const remove={key:randomUUID(),path:finance+"?kind=expense&id="+first.id,method:"DELETE",body:{},version:first.version};
  const latest=await post(remove,409);
  await post({...remove,version:latest.conflict});
  expect((await api(context,"GET",finance+"?period=all")).data.expenses).toEqual([]);
});

test("После запуска без сети доступны сохранённые разделы, а онлайн-сервисы возвращаются при подключении",async({page,context})=>{
  test.setTimeout(60000);
  const errors:string[]=[];
  page.on("pageerror",error=>errors.push(error.message));
  await registerAndVerify(context,"Саша");
  await api(context,"POST","/api/couples/create",{name:"Дома"},201);
  const ready=page.waitForResponse(r=>r.ok()&&decodeURIComponent(r.url()).includes("path="+finance+"?period=month"));
  await page.goto("/space?tab=home");
  await ready;
  await expect.poll(()=>page.evaluate(async()=>!!navigator.serviceWorker.controller &&
    !!(await caches.match("/offline-shopping"))),{timeout:15000}).toBe(true);
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByText(/Для сводки на главной/)).toBeVisible();
  await page.goto("/space?tab=profile");
  await expect(page.getByText(/Для профиля и настроек нужен интернет/)).toBeVisible();
  const menu=page.getByRole("navigation",{name:"Доступно офлайн"});
  for(const name of ["Календарь","Дела","Покупки","Финансы","Путешествия","Фото"])
    await expect(menu.getByRole("link",{name,exact:true})).toBeVisible();
  await menu.getByRole("link",{name:"Дела",exact:true}).click();
  await expect(page.getByText(/Для раздела «Автомобили» нужен интернет/)).toBeVisible();
  await menu.getByRole("link",{name:"Финансы",exact:true}).click();
  await expect(page.getByText(/Для финансового плана нужен интернет/)).toBeVisible();
  await page.getByText("Отдельные графики в календаре",{exact:true}).click();
  await expect(page.getByText(/Для графиков платежей нужен интернет/)).toBeVisible();
  const back=["/api/finance/schedule","/api/couples/finance/plans"].map(path=>
    page.waitForResponse(r=>r.ok()&&new URL(r.url()).pathname===path));
  await context.setOffline(false);
  await Promise.all(back);
  await expect(page.getByText(/Для финансового плана нужен интернет/)).toHaveCount(0);
  const vehicles=page.waitForResponse(r=>r.ok()&&new URL(r.url()).pathname==="/api/vehicles");
  await page.getByRole("button",{name:"← Дела",exact:true}).click();
  await vehicles;
  await expect(page.getByRole("button",{name:"Автомобили",exact:true})).toBeVisible();
  expect(errors).toEqual([]);
});
