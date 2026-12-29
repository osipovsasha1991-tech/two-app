import {test} from "./offline-browser";
import {expect} from "@playwright/test";
import sharp from "sharp";
import {api,registerAndVerify} from "./local-accounts";

test.use({serviceWorkers:"allow"});

const photos="/api/couples/photos";
const trips="/api/couples/trips";
const gallery="/space?tab=memories";

test("Фото и билет переживают перезапуск без сети и потерю ответа после записи",async({page,context})=>{
  test.setTimeout(90000);
  await registerAndVerify(context,"Саша");
  await api(context,"POST","/api/couples/create",{name:"Дома"},201);
  const {id:tripId}=(await api(context,"POST",trips,{title:"На море",country:"Россия",cities:["Сочи"],
    startsOn:"2027-06-02",endsOn:"2027-06-10",description:"",status:"planned"},201)).data.trip as {id:string};
  const {id}=(await api(context,"POST",trips+"/items",{type:"booking",bookingType:"train",
    tripId,title:"Ласточка",url:"",currency:"RUB"},201)).data.item as {id:string};
  const documents=trips+"/bookings/"+id+"/attachments";
  const trip="/space?tab=collection&trip="+tripId;
  const attempts:string[]=[],photoAttempts:string[]=[];
  await page.exposeFunction("recordUpload",(key:string,photo:boolean)=>(photo?photoAttempts:attempts).push(key));
  await page.addInitScript(path=>{
    const request=window.fetch.bind(window);
    window.fetch=async(url,options)=>{
      const result=await request(url,options);
      const photo=url==="/api/couples/photos"&&options?.method==="POST";
      if((url===path||photo)&&options?.method==="POST"&&result.ok) {
        const record=(window as Window & {recordUpload?:(key:string,photo:boolean)=>Promise<number>}).recordUpload!;
        const n=await record(new Headers(options.headers).get("X-Two-Operation")!,photo);
        // Lose the first successful upload completion, after the database commit.
        if(photo?n===2:n===1) throw new TypeError("Connection lost");
      }
      return result;
    };
  },documents);

  const ready=page.waitForResponse(r=>r.ok()&&decodeURIComponent(r.url()).includes("path="+trips));
  await page.goto(gallery);
  await ready;
  await expect.poll(()=>page.evaluate(async()=>
    !!navigator.serviceWorker.controller && !!(await caches.match("/offline-shopping"))),
    {timeout:15000}).toBe(true);
  await context.setOffline(true);
  const status=page.locator("[data-space-sync]");
  await page.getByRole("button",{name:"Добавить фото",exact:true}).click();
  await page.locator("#couple-photo-file").setInputFiles({name:"sea.png",mimeType:"image/png",
    buffer:await sharp({create:{width:64,height:48,channels:3,background:"#228899"}}).png().toBuffer()});
  await page.getByLabel("Подпись",{exact:true}).fill("У моря");
  await page.getByRole("button",{name:"Загрузить фотографию",exact:true}).click();
  await page.getByRole("dialog").getByRole("button",{name:"Загрузить фото",exact:true}).click();
  await expect(status).toContainText("Ожидают отправки · 1");
  const photo=page.locator('img[alt="У моря"]:visible').first();
  const decoded=async()=>{
    await expect(photo).toHaveAttribute("src",/^blob:/);
    await photo.scrollIntoViewIfNeeded();
    await expect.poll(()=>photo.evaluate(img=>(img as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  };
  await decoded();
  await page.getByRole("button",{name:"Добавить в избранное",exact:true}).click();
  await expect(status).toContainText("Ожидают отправки · 2");
  const booking=page.locator('[data-trip-tab="Бронирования"]');
  await page.goto(trip);
  await booking.click();
  const files=page.locator('section[aria-label="Вложения бронирования"]');
  const bytes="%PDF-1.4\n% TWO local test\n%%EOF";
  await files.locator('input[type="file"]').setInputFiles({name:"ticket.pdf",mimeType:"application/pdf",buffer:Buffer.from(bytes)});
  await expect(status).toContainText("Ожидают отправки · 3");
  const pdf=files.getByRole("link",{name:"ticket.pdf",exact:true});
  const readable=async()=>{
    await expect(files.getByRole("link",{name:"Скачать"})).toHaveAttribute("href",/^blob:/);
    if(!await page.evaluate(()=>navigator.onLine)) await expect(pdf).toHaveAttribute("href",/^blob:/);
    const [download]=await Promise.all([page.waitForEvent("download",{timeout:8000}),files.getByRole("link",{name:"Скачать"}).click()]);
    const stream=await download.createReadStream();
    const parts:Buffer[]=[];
    for await(const part of stream) parts.push(part);
    expect(Buffer.concat(parts).toString()).toBe(bytes);
  };
  await readable();
  await page.goto(gallery);
  await decoded();
  await page.goto(trip);
  await booking.click();
  await readable();
  const storage=await page.evaluate(async()=>{
    const db=await new Promise<IDBDatabase>((resolve,reject)=>{
      const open=indexedDB.open("two-shopping-v1");
      open.onsuccess=()=>resolve(open.result);
      open.onerror=()=>reject(open.error);
    });
    try {
      const sealed=await new Promise<boolean>((resolve,reject)=>{
        const request=db.transaction("snapshots").objectStore("snapshots").getAll(IDBKeyRange.lowerBound(""));
        request.onsuccess=()=>resolve(request.result.length>=3&&request.result.every(item=>
          item.key?.extractable===false&&item.key?.algorithm.name==="AES-GCM"&&item.data instanceof ArrayBuffer&&
          !new TextDecoder().decode(item.data).includes("ticket.pdf")));
        request.onerror=()=>reject(request.error);
      });
      const requests=(await Promise.all((await caches.keys()).map(async key=>(await caches.open(key)).keys()))).flat();
      return {sealed,privateResponse:requests.some(r=>new URL(r.url).pathname.startsWith("/api/"))};
    } finally {db.close();}
  });
  expect(storage).toEqual({sealed:true,privateResponse:false});
  await context.setOffline(false);
  await expect.poll(()=>attempts.length,{timeout:30000}).toBeGreaterThan(1);
  await expect.poll(()=>photoAttempts.length,{timeout:30000}).toBeGreaterThan(2);
  expect(photoAttempts[0]).toBeTruthy();
  expect(new Set(photoAttempts).size).toBe(1);
  expect(attempts[0]).toBeTruthy();
  expect(new Set(attempts).size).toBe(1);
  await expect(status).toHaveCount(0,{timeout:10000});
  expect((await api(context,"GET",photos)).data.photos).toMatchObject([{caption:"У моря",isFavorite:true}]);
  expect((await api(context,"GET",documents)).data.attachments).toMatchObject([{fileName:"ticket.pdf"}]);
  await page.reload();
  await booking.click();
  await readable();
  await page.goto(gallery);
  await decoded();
  await context.setOffline(true);
  await page.reload();
  await decoded();
  await page.goto(trip);
  await booking.click();
  await readable();
  await files.getByRole("button",{name:"Удалить ticket.pdf"}).click();
  await page.getByRole("dialog").getByRole("button",{name:"Удалить файл",exact:true}).click();
  await expect(status).toContainText("Ожидают отправки · 1");
  await context.setOffline(false);
  await expect(status).toHaveCount(0,{timeout:15000});
  expect((await api(context,"GET",documents)).data.attachments).toEqual([]);
});

test("Личное фото исчезает из сохранённых данных партнёра после подключения",async({page,context,browser,baseURL})=>{
  test.setTimeout(60000);
  const owner=await browser.newContext({baseURL,ignoreHTTPSErrors:true,serviceWorkers:"block"});
  try {
    await registerAndVerify(owner,"Саша");
    await registerAndVerify(context,"Женя");
    const {link}=(await api(owner,"POST","/api/couples/create",{name:"Дома"},201)).data.invite as {link:string};
    await api(context,"POST","/api/couples/join",{token:new URL(link).pathname.split("/").at(-1)});
    const sender=await owner.newPage();

    await sender.goto(gallery);
    await sender.getByRole("button",{name:"Добавить фото",exact:true}).click();
    await sender.locator("#couple-photo-file").setInputFiles({name:"forest.png",mimeType:"image/png",
      buffer:await sharp({create:{width:80,height:70,channels:3,background:"#113322"}}).png().toBuffer()});
    await sender.getByLabel("Подпись",{exact:true}).fill("В лесу");
    await sender.getByRole("button",{name:"Загрузить фотографию",exact:true}).click();
    await sender.getByRole("dialog").getByRole("button",{name:"Загрузить фото",exact:true}).click();
    await expect(sender.locator('img[alt="В лесу"]:visible').first()).toBeVisible();
    await expect(sender.locator("[data-space-sync]")).toHaveCount(0,{timeout:15000});
    const [{id}]=(await api(context,"GET",photos)).data.photos as {id:string}[];
    await page.goto(gallery);
    const image=page.locator('img[alt="В лесу"]:visible').first();
    await expect(image).toHaveAttribute("src",/^blob:/);
    await expect.poll(()=>page.evaluate(async()=>
      !!navigator.serviceWorker.controller && !!(await caches.match("/offline-shopping"))),
      {timeout:15000}).toBe(true);
    await page.getByRole("button",{name:"Открыть фотографию В лесу",exact:true}).click();
    await expect(page.getByRole("dialog").locator('a[download]')).toHaveAttribute("href",/^blob:/);
    await context.setOffline(true);
    await page.goto(gallery);
    await expect(image).toHaveAttribute("src",/^blob:/);
    await api(owner,"PATCH",photos,{id,action:"visibility",visibility:"private",confirmPrivate:true});
    const checked=page.waitForResponse(r=>r.ok()&&decodeURIComponent(r.url()).includes("path=/api/offline/media"));
    await context.setOffline(false);
    await checked;
    await expect(image).toHaveCount(0);
    await expect(page.getByText("В лесу",{exact:true})).toHaveCount(0);
    await context.setOffline(true);
    await page.goto(gallery);
    await expect(page.getByRole("button",{name:"Добавить фото",exact:true})).toBeVisible();
    await expect(image).toHaveCount(0);
    await expect(page.getByText("В лесу",{exact:true})).toHaveCount(0);
  } finally {await owner.close();}
});

test("Снимок и документ привязываются к новой поездке и брони без сети",async({page,context})=>{
  test.setTimeout(60000);
  await registerAndVerify(context,"Саша");
  await api(context,"POST","/api/couples/create",{name:"Дома"},201);

  const ready=page.waitForResponse(r=>r.ok()&&decodeURIComponent(r.url()).includes("path="+trips));
  await page.goto("/space?tab=collection&module=trips");
  await ready;
  await expect.poll(()=>page.evaluate(async()=>
    !!navigator.serviceWorker.controller && !!(await caches.match("/offline-shopping"))),
    {timeout:15000}).toBe(true);
  await context.setOffline(true);
  await page.reload();
  await page.getByRole("button",{name:/Новая поездка/}).click();
  await page.getByPlaceholder("Название поездки").fill("К морю");
  await page.getByPlaceholder("Страна").fill("Россия");
  await page.getByPlaceholder("Города через запятую").fill("Сочи");
  await page.getByRole("button",{name:"Создать путешествие"}).click();
  await page.locator('[data-trip-tab="Бронирования"]').click();
  await page.getByPlaceholder("Название",{exact:true}).fill("Гостиница");
  await page.getByRole("button",{name:"Добавить бронь"}).click();
  const files=page.locator('section[aria-label="Вложения бронирования"]');
  const png=await sharp({create:{width:96,height:72,channels:3,background:"#778899"}}).png().toBuffer();
  const attach=(name:string)=>files.locator('input[type="file"]').setInputFiles({name,mimeType:"image/png",buffer:png});
  await attach("cancel.png");
  await files.getByRole("button",{name:"Удалить cancel.png"}).click();
  await page.getByRole("dialog").getByRole("button",{name:"Удалить файл",exact:true}).click();
  await expect(files.getByText("cancel.png",{exact:true})).toHaveCount(0);
  await attach("booking.png");
  await expect(files.getByRole("link",{name:"booking.png"})).toHaveAttribute("href",/^blob:/);
  await page.locator('[data-trip-tab="Воспоминания"]').click();
  await page.getByRole("button",{name:"Добавить фото",exact:true}).click();
  await page.locator("#couple-photo-file").setInputFiles({name:"forest.png",mimeType:"image/png",buffer:png});
  await page.getByLabel("Подпись",{exact:true}).fill("Закат");
  await page.getByRole("button",{name:"Загрузить фотографию",exact:true}).click();
  await page.getByRole("dialog").getByRole("button",{name:"Загрузить фото",exact:true}).click();
  const status=page.locator("[data-space-sync]");
  await expect(status).toContainText("Ожидают отправки · 4");
  await expect(page.locator('img[alt="Закат"]')).toHaveAttribute("src",/^blob:/);
  await context.setOffline(false);
  await expect(status).toHaveCount(0,{timeout:30000});
  const result=(await api(context,"GET",trips)).data;
  const [trip]=result.trips as {id:string;albumId:string}[];
  const [booking]=result.bookings as {id:string;tripId:string}[];
  expect(booking.tripId).toBe(trip.id);
  expect((await api(context,"GET",trips+"/bookings/"+booking.id+"/attachments")).data.attachments)
    .toMatchObject([{fileName:"booking.png"}]);
  expect((await api(context,"GET",photos+"?albumId="+trip.albumId)).data.photos)
    .toMatchObject([{caption:"Закат",tripIds:[trip.id]}]);
});
