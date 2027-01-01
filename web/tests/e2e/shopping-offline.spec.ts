import {test} from "./offline-browser";
import { expect, type Page } from "@playwright/test";
import { api, registerAndVerify } from "./local-accounts";
import { closeDialogAndWaitForHistory } from "./dialog-history";

test.use({serviceWorkers:"allow"});

test("Покупки переживают перезапуск без сети и объединяются с правками партнёра", async ({browser,context,page,baseURL})=>{
  test.setTimeout(120000);
  const partner=await browser.newContext({baseURL,ignoreHTTPSErrors:true,serviceWorkers:"block"});
  const lists="/api/couples/shopping-lists";
  const entries="/api/couples/entries";
  const shopping="/space?tab=collection&module=shopping";
  try {
    await registerAndVerify(context,"Саша");
    await registerAndVerify(partner,"Женя");
    const space=await api(context,"POST","/api/couples/create",{name:"Вместе"},201);
    const {link}=space.data.invite as {link:string};
    await api(partner,"POST","/api/couples/join",{token:new URL(link).pathname.split("/").at(-1)});
    const {id}=(await api(partner,"POST",lists,{name:"Продукты"},201)).data.list as {id:string};
    const details={shoppingListId:id,quantity:"2",unit:"кг",currency:"EUR",price:7};
    const apple=(await api(partner,"POST",entries,{kind:"collection",collectionCategory:"shopping",
      title:"Яблоки",details},201)).data.entry as {id:string};
    const read=async()=> (await api(partner,"GET",entries+"?kind=collection&category=shopping&shoppingListId="+id))
      .data.entries as {title:string;details:Record<string,unknown>}[];
    const sync=(p:Page)=>expect(p.getByText("Синхронизировано",{exact:true})).toBeVisible({timeout:15000});
    const save=async(p:Page,name:string)=>{
      const dialog=p.getByRole("dialog").last();
      await dialog.getByLabel("Название").fill(name);
      await closeDialogAndWaitForHistory(p,()=>dialog.getByRole("button",{name:"Сохранить"}).click());
    };

    await page.goto(shopping+"&shopping="+id);
    await sync(page);
    await expect.poll(()=>page.evaluate(async()=>
      !!navigator.serviceWorker.controller && !!(await caches.match("/offline-shopping"))),
      {timeout:15000,message:"Публичный экран покупок загружен для запуска без сети"}).toBe(true);
    await context.setOffline(true);
    await page.getByRole("button",{name:"Куплено",exact:true}).click();
    await page.getByRole("button",{name:"+ Добавить товар"}).click();
    await save(page,"Молоко");
    await expect(page.getByText(/В очереди 2/)).toBeVisible();
    await page.close();

    const reopened=await context.newPage();
    await reopened.goto("/");
    await reopened.getByRole("link",{name:/Продукты/}).click({timeout:10000});
    await expect(reopened.getByLabel("Вернуть в активные")).toBeVisible();
    await expect(reopened.getByText("Молоко",{exact:true})).toBeVisible();
    expect(await read()).toHaveLength(1);
    await api(partner,"PATCH",entries,{...apple,title:"Яблоки зелёные",details:{...details,price:8}});
    await context.setOffline(false);
    await sync(reopened);
    const updated=await read();
    expect(updated).toHaveLength(2);
    expect(updated.find(r=>r.title==="Яблоки зелёные")?.details).toMatchObject({...details,purchased:true,price:8});
    await reopened.reload();
    await sync(reopened);
    expect(await read()).toHaveLength(2);
    expect(await reopened.evaluate(async()=>{
      const keys=await (await caches.open("two-public-static-v4")).keys();
      return keys.every(r=>!/^\/(api|space)/.test(new URL(r.url).pathname));
    })).toBe(true);

    // Close offline, open the manifest start URL online. No visit to the
    // shopping screen is necessary for the pending edit to reach the partner.
    await context.setOffline(true);
    await reopened.getByLabel("Вернуть в активные").click();
    await expect(reopened.getByText(/В очереди 1/)).toBeVisible();
    await reopened.close();
    await context.setOffline(false);
    const landing=await context.newPage();
    await landing.goto("/");
    await expect.poll(async()=> (await read()).find(r=>r.title==="Яблоки зелёные")?.details.purchased,
      {timeout:15000}).toBe(false);
    await expect(landing.getByText("Яблоки зелёные")).toHaveCount(0);
    await landing.goto(shopping+"&shopping="+id);
    await sync(landing);
    await context.setOffline(true);
    await landing.getByRole("button",{name:"Удалить список",exact:true}).click();
    await expect(landing.getByText(/все товары, включая купленные/)).toBeVisible();
    await landing.getByRole("button",{name:"Удалить",exact:true}).click();
    await expect(landing.getByText(/В очереди 1/)).toBeVisible();
    await context.setOffline(false);
    await expect.poll(async()=> (await api(partner,"GET",lists)).data.lists,{timeout:15000})
      .not.toContainEqual(expect.objectContaining({id}));
    await expect.poll(async()=> (await read()).length,{timeout:15000}).toBe(0);
    await api(context,"POST","/api/auth/logout");
    await context.setOffline(true);
    await landing.reload();
    await expect(landing.getByText(/Покупки закрыты/)).toBeVisible();
    await expect(landing.locator("article")).toHaveCount(0);
  } finally { await partner.close(); }
});
