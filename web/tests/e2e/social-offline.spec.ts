import {test} from "./offline-browser";
import {expect} from "@playwright/test";
import {api,registerAndVerify} from "./local-accounts";

test.use({serviceWorkers:"allow"});
test("Друзья и планы переживают перезапуск офлайн и синхронизируются в исходной паре",async({page,browser,context,baseURL})=>{
  test.setTimeout(145000);
  const guest=await browser.newContext({baseURL,ignoreHTTPSErrors:true,serviceWorkers:"block"});
  try{
    await registerAndVerify(context,"Алёна");
    await registerAndVerify(guest,"Олег");
    const pair=await api(context,"POST","/api/couples/create",{name:"Прогулки"},201);
    const {link}=pair.data.invite as {link:string};
    await api(guest,"POST","/api/couples/join",{token:new URL(link).pathname.split("/").at(-1)});
    for(const [i,c] of [context,guest].entries()){
      const {account}=(await api(c,"GET","/api/contacts")).data;
      await api(c,"POST","/api/contacts",{action:"save",account,profile:{avatar:"🌿",name:i?"Олег":"Алёна",inbox:"links",handle:""}});
    }
    const profile=async()=>((await api(context,"GET","/api/contacts")).data.profile as {name:string}).name;
    const plans=async()=>(await api(guest,"GET","/api/circles")).data.rooms as {id:string;title:string}[];
    await page.goto("/space?tab=profile");
    await page.getByRole("button",{name:"Друзья и контакты"}).click();
    const contacts=page.getByRole("dialog",{name:"Друзья и контакты"});
    await contacts.getByRole("button",{name:"Приватность"}).click();
    await expect.poll(()=>page.evaluate(async()=>!!navigator.serviceWorker.controller&&!!(await caches.match("/offline-shopping"))),{timeout:20000}).toBe(true);
    await context.setOffline(true);
    await contacts.getByLabel("Имя для друзей").fill("Лена");
    await contacts.getByRole("button",{name:"Сохранить карточку"}).click();
    await expect(contacts.getByText(/вступит в силу после/)).toBeVisible();
    await page.reload();
    await page.getByRole("button",{name:"Друзья и контакты",exact:true}).click();
    await contacts.getByRole("button",{name:"Приватность"}).click();
    await expect(contacts.getByLabel("Имя для друзей")).toHaveValue("Лена");
    await page.reload();
    await page.getByRole("button",{name:"В кругу друзей",exact:true}).click();
    await page.getByRole("button",{name:"Создать",exact:true}).click();
    await page.getByLabel("Что создаём").selectOption("list");
    await page.getByRole("textbox",{name:"Название",exact:true}).fill("На пикник");
    await page.getByRole("checkbox",{name:/Мой партнёр/}).check();
    await page.getByRole("button",{name:"Отправить приглашение"}).click();
    const room=page.getByRole("dialog",{name:"На пикник"});
    await expect(room).toBeVisible();
    await room.getByRole("textbox").first().fill("Термос");
    await room.getByRole("button",{name:"Добавить запись"}).click();
    await expect(room.getByText("Термос",{exact:true})).toBeVisible();
    await page.reload();
    await page.getByRole("button",{name:"В кругу друзей",exact:true}).click();
    await page.getByRole("button",{name:/На пикник/}).click();
    await expect(room.getByText("Термос",{exact:true})).toBeVisible();
    expect(await plans()).toHaveLength(0);
    await context.setOffline(false);
    await expect.poll(profile,{timeout:40000}).toBe("Лена");
    await expect.poll(async()=>(await plans()).map(r=>r.title),{timeout:40000}).toEqual(["На пикник"]);
    const [{id}]=await plans();
    await expect.poll(async()=>{
      const {detail}=(await api(context,"GET","/api/circles?room="+id)).data;
      return (detail as {notes:{text:string}[]}).notes.map(n=>n.text);
    },{timeout:40000}).toEqual(["Термос"]);
  }finally{await context.setOffline(false);await guest.close()}
});
