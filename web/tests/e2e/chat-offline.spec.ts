import {test} from "./offline-browser";
import {expect,type BrowserContext,type Page} from "@playwright/test";
import {randomUUID} from "node:crypto";
import {api,registerAndVerify} from "./local-accounts";

test.use({serviceWorkers:"allow"});

const base="/api/messaging/conversations";
const chats="/space?tab=chats";
type Message={id:string;text:string;quote?:{text:string};files:{name:string}[]};

async function prepare(page:Page,owner:BrowserContext,partner:BrowserContext) {
  await registerAndVerify(owner,"Саша");
  await registerAndVerify(partner,"Женя");
  const pair=await api(owner,"POST","/api/couples/create",{name:"Дома"},201);
  const {link}=pair.data.invite as {link:string};
  await api(partner,"POST","/api/couples/join",{token:new URL(link).pathname.split("/").at(-1)});
  const {id}=(await api(owner,"POST",base+"/couple",{})).data.data as {id:string};
  const endpoint=base+"/"+id+"/messages";
  await api(partner,"POST",endpoint,{clientMessageId:randomUUID(),text:"Встретимся на вокзале?"});
  await page.goto(chats);
  await page.locator(".chat-row").first().click();
  await expect(page.getByText("Встретимся на вокзале?",{exact:true})).toBeVisible();
  await expect.poll(()=>page.evaluate(async()=>
    !!navigator.serviceWorker.controller && !!(await caches.match("/offline-shopping"))),
    {timeout:15000}).toBe(true);
  const history=async()=>((await api(partner,"GET",endpoint)).data.data as {messages:Message[]}).messages;
  return {id,endpoint,history};
}

async function submit(page:Page,text:string) {
  await page.getByRole("textbox",{name:"Сообщение",exact:true}).fill(text);
  await page.getByRole("button",{name:"Отправить",exact:true}).click();
}

test("Чат без сети · ответ и документ переживают перезапуск, отправка из другого раздела",async({page,context,browser,baseURL})=>{
  test.setTimeout(80000);
  const partner=await browser.newContext({baseURL,ignoreHTTPSErrors:true,serviceWorkers:"block"});
  try {
    const reservations:string[]=[];
    await context.exposeFunction("recordReservation",(id:string)=>reservations.push(id));
    await context.addInitScript(()=>{
      const request=window.fetch.bind(window);
      window.fetch=async (url,options)=>{
        const result=await request(url,options);
        if(String(url).endsWith("/uploads")&&options?.method==="POST"&&result.ok){
          const record=(window as Window & {recordReservation?:(key:string)=>Promise<number>}).recordReservation!;
          if(await record((await result.clone().json()).data.id)===1)throw new TypeError("Connection lost");
        }
        return result;
      };
    });
    const {id,history}=await prepare(page,context,partner);
    await context.setOffline(true);
    await expect(page.locator(".chat-room")).toContainText("Отправим сообщения");
    await page.getByRole("button",{name:"Действия сообщения"}).first().click();
    await page.getByRole("button",{name:"Ответить",exact:true}).click();
    await submit(page,"Буду в восемь");
    const queue=page.locator("[data-chat-pending]");
    await expect(queue).toHaveCount(1);
    await expect(queue).toContainText("Ожидает отправки");
    await page.reload();
    await expect(page.getByText("Встретимся на вокзале?",{exact:true})).toBeVisible({timeout:15000});
    await expect(queue).toContainText("Буду в восемь");
    await submit(page,"Отменённое");
    await expect(queue).toHaveCount(2);
    await queue.last().getByRole("button",{name:"Отменить отправку"}).click();
    await expect(queue).toHaveCount(1);
    await page.locator('.chat-compose input[type=file]').setInputFiles({
      name:"встреча.txt",mimeType:"text/plain",buffer:Buffer.from("Около входа")
    });
    await submit(page,"Прикрепляю план");
    await expect(queue).toHaveCount(2);
    expect(await history()).toHaveLength(1);
    await page.goto(chats);
    await expect(page.locator(".chat-row")).toContainText("Есть неотправленные сообщения");
    await page.locator(".chat-row").click();
    await expect(queue.last()).toContainText("встреча.txt");
    await page.goto("/space?tab=calendar");
    await expect(page.getByRole("link",{name:"Чаты",exact:true})).toBeVisible();
    await context.setOffline(false);
    await expect.poll(async()=>(await history()).map(m=>m.text),{timeout:30000})
      .toEqual(["Встретимся на вокзале?","Буду в восемь","Прикрепляю план"]);
    expect(reservations.length).toBeGreaterThan(1);
    expect(new Set(reservations).size).toBe(1);
    const sent=await history();
    expect(sent[1].quote?.text).toBe("Встретимся на вокзале?");
    expect(sent[2].files).toMatchObject([{name:"встреча.txt"}]);
    await page.goto(chats+"&conversation="+id);
    await expect(page.locator(".chat-history").getByText("Прикрепляю план",{exact:true})).toHaveCount(1);
    await expect(queue).toHaveCount(0);
  } finally {await partner.close();}
});

test("Две вкладки и потеря подтверждения не дублируют сообщения",async({page,context,browser,baseURL})=>{
  test.setTimeout(70000);
  const partner=await browser.newContext({baseURL,ignoreHTTPSErrors:true,serviceWorkers:"block"});
  try {
    const attempts:string[]=[];
    await context.exposeFunction("recordChatAttempt",(id:string)=>attempts.push(id));
    await context.addInitScript(()=>{
      const request=window.fetch.bind(window);
      window.fetch=async (url,options)=>{
        const result=await request(url,options);
        if(String(url).endsWith("/messages")&&options?.method==="POST"&&result.ok){
          const record=(window as Window & {recordChatAttempt?:(key:string)=>Promise<number>}).recordChatAttempt!;
          if(await record(JSON.parse(String(options.body)).clientMessageId)===1)throw new TypeError("Connection lost");
        }
        return result;
      };
    });
    const {history}=await prepare(page,context,partner);
    await context.setOffline(true);
    await submit(page,"Только один раз");
    await expect(page.locator("[data-chat-pending]")).toHaveCount(1);
    const second=await context.newPage();
    await second.goto("/space?tab=calendar");
    await page.goto("/space?tab=collection&module=shopping");
    await expect(second.getByRole("link",{name:"Чаты",exact:true})).toBeVisible();
    await context.setOffline(false);
    await expect.poll(()=>attempts.length,{timeout:20000}).toBeGreaterThan(1);
    expect(new Set(attempts).size).toBe(1);
    expect((await history()).filter(m=>m.text==="Только один раз")).toHaveLength(1);
    await page.goto(chats);
    await page.locator(".chat-row").first().click();
    await expect(page.locator("[data-chat-pending]")).toHaveCount(0);
    await expect(page.getByText("Только один раз",{exact:true})).toHaveCount(1);
  } finally {await partner.close();}
});

test("Смена партнёра останавливает доставку в закрытый чат",async({page,context,browser,baseURL})=>{
  test.setTimeout(60000);
  const partner=await browser.newContext({baseURL,ignoreHTTPSErrors:true,serviceWorkers:"block"});
  const other=await browser.newContext({baseURL,ignoreHTTPSErrors:true,serviceWorkers:"block"});
  try {
    const {id,history}=await prepare(page,context,partner);
    await registerAndVerify(other,"Лена");
    // WebKit can lose connectivity without changing navigator.onLine.
    await page.evaluate(()=>{
      for(const type of ["online","offline"]) window.addEventListener(type,event=>event.stopImmediatePropagation(),{capture:true});
    });
    await context.setOffline(true);
    await submit(page,"Только прежнему адресату");
    await expect(page.locator("[data-chat-pending]")).toHaveCount(1);
    await api(partner,"POST","/api/couples/leave",{});
    const {link}=(await api(context,"POST","/api/couples/invite",{})).data as {link:string};
    await api(other,"POST","/api/couples/join",{token:new URL(link).pathname.split("/").at(-1)});
    const next=(await api(other,"POST",base+"/couple",{})).data.data as {id:string};
    expect(next.id).not.toBe(id);
    // Another scoped request may lock the account before the membership
    // refresh asks whether to discard the original queue.
    page.on("dialog",dialog=>dialog.dismiss());
    await context.setOffline(false);
    await expect(page.locator("[data-space-sync]")).toContainText("Сеанс или состав пары изменился",{timeout:15000});
    await expect(page.locator(".chat-room")).toHaveCount(0);
    expect(await history()).toHaveLength(1);
    const result=(await api(other,"GET",base+"/"+next.id+"/messages")).data.data as {messages:Message[]};
    expect(result.messages).toEqual([]);
  } finally {await partner.close();await other.close();}
});

test("Очередь зашифрована, выход закрывает доступ, ошибка ответа не блокирует следующее сообщение",async({page,context,browser,baseURL})=>{
  test.setTimeout(65000);
  const partner=await browser.newContext({baseURL,ignoreHTTPSErrors:true,serviceWorkers:"block"});
  try {
    const {id,history}=await prepare(page,context,partner);
    const [original]=await history();
    await context.setOffline(true);
    await page.getByRole("button",{name:"Действия сообщения"}).first().click();
    await page.getByRole("button",{name:"Ответить",exact:true}).click();
    await submit(page,"Ответ без получателя");
    const queue=page.locator("[data-chat-pending]");
    await expect(queue).toHaveCount(1);
    await submit(page,"Доставлено отдельно");
    await expect(queue).toHaveCount(2);
    const sealed=await page.evaluate(async()=>{
      const db=await new Promise<IDBDatabase>((resolve,reject)=>{
        const req=indexedDB.open("two-shopping-v1");
        req.onsuccess=()=>resolve(req.result);
        req.onerror=()=>reject(req.error);
      });
      try {
        return await new Promise<boolean>((resolve,reject)=>{
          const request=db.transaction("snapshots").objectStore("snapshots").openCursor();
          request.onsuccess=()=>{
            const cur=request.result;
            if(!cur)return resolve(false);
            if(!String(cur.key).endsWith(":chat"))return cur.continue();
            const value=cur.value;
            resolve(value.key?.extractable===false&&value.key?.algorithm.name==="AES-GCM"&&
              value.data instanceof ArrayBuffer&&!new TextDecoder().decode(value.data).includes("Доставлено отдельно"));
          };
          request.onerror=()=>reject(request.error);
        });
      } finally {db.close();}
    });
    expect(sealed).toBe(true);
    await api(partner,"POST",base+"/"+id+"/actions",{messageId:original.id,version:1,op:"delete"});
    await context.setOffline(false);
    await expect(queue).toHaveCount(1,{timeout:15000});
    await expect(queue).toContainText("Не отправлено");
    expect((await history()).map(m=>m.text)).toContain("Доставлено отдельно");
    await queue.getByRole("button",{name:"Отменить отправку"}).click();
    await expect(queue).toHaveCount(0);
    await api(context,"POST","/api/auth/logout");
    await context.setOffline(true);
    await page.reload();
    await expect(page.locator(".chat-room")).toHaveCount(0);
    await expect(page.getByText("Доставлено отдельно",{exact:true})).toHaveCount(0);
  } finally {await partner.close();}
});

test("Выбранная карточка и комментарий отправляются после потери связи",async({page,context,browser,baseURL})=>{
  test.setTimeout(50000);
  const partner=await browser.newContext({baseURL,ignoreHTTPSErrors:true,serviceWorkers:"block"});
  try {
    const {history}=await prepare(page,context,partner);
    const task=(await api(context,"POST","/api/couples/entries",{kind:"collection",collectionCategory:"task",
      title:"Собрать рюкзак",details:{priority:"high",dueDate:"2027-01-03",assignee:"both"}},201)).data.entry as {id:string};
    await page.getByRole("button",{name:"Вложения",exact:true}).click();
    await page.getByText("Из TWO",{exact:true}).click();
    const dialog=page.getByRole("dialog").last();
    await dialog.locator(".two-card").filter({hasText:"Собрать рюкзак"}).click();
    await dialog.getByPlaceholder("Комментарий (необязательно)").fill("На завтра");
    await context.setOffline(true);
    await dialog.getByText("Отправить в чат",{exact:true}).click();
    await expect(dialog.getByText("Карточка в очереди",{exact:true})).toBeVisible();
    await dialog.getByText("Готово",{exact:true}).click();
    await page.reload();
    await expect(page.locator("[data-chat-pending]")).toContainText("На завтра");
    await context.setOffline(false);
    await expect.poll(async()=>(await history()).length,{timeout:15000}).toBe(2);
    expect((await history())[1]).toMatchObject({text:"На завтра",card:{type:"task",id:task.id}});
    await expect(page.locator("[data-chat-pending]")).toHaveCount(0);
  } finally {await partner.close();}
});
