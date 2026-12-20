import { expect, test } from "@playwright/test";

test("В покупках можно включить отслеживание Ozon и записать цену", async ({page}) => {
  const list = {id:"f6a14273-c675-433a-b8b5-31cbfb092a14",name:"Для дома",itemCount:1,purchasedCount:0};
  const couple = {id:"pair",name:"Дом",role:"owner"};
  const entries:unknown[]=[];
  await page.route("**/api/**",route=>{
    const req=route.request();
    const path=new URL(req.url()).pathname;
    if(path==="/api/couples/entries"&&req.method()==="POST"){
      const body=req.postDataJSON();
      entries.push({...body,id:"item",details:{...body.details,priceHistory:[{at:Date.now(),source:"manual",cents:125050}]}});
      return route.fulfill({json:{entry:entries[0]}});
    }
    const responses:Record<string,unknown>={
      "/api/auth/me":{user:{id:"a"}},
      "/api/couples/mine":{couple,members:[{user_id:"a",display_name:"Саша"}]},
      "/api/profile":{profile:{id:"a",displayName:"Саша"}},
      "/api/couples/shopping-lists":{lists:[list]},
      "/api/couples/entries":{entries},
      "/api/home/summary":{couple},
      "/api/notifications":{notifications:[],unreadCount:0,settings:{}},
    };
    return route.fulfill({json:responses[path]??{}});
  });
  await page.goto("/space?tab=collection&module=shopping&shopping="+list.id);
  await page.getByRole("button",{name:"+ Добавить товар"}).click();
  await page.getByLabel("Название",{exact:true}).fill("Торшер");
  await page.getByText("Ссылка и цена Ozon").click();
  await page.getByLabel("Ссылка на товар").fill("https://www.ozon.ru/product/123456789/");
  await page.getByLabel("Цена на Ozon сейчас").fill("1250,50");
  await page.getByLabel("Уведомления в TWO").selectOption("down");
  await page.getByLabel("Желаемая цена").fill("1000");
  await page.getByRole("button",{name:"Сохранить",exact:true}).click();
  await expect(page.getByText("Открыть на Ozon ↗")).toBeVisible();
  expect(entries[0]).toMatchObject({observedPrice:"1250,50",details:{watchPrice:true,priceAlert:"down",targetPrice:1000}});
  await page.getByText("История цен").click();
  await expect(page.getByText(/· вручную/)).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
