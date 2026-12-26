import {test, expect, type Page} from "@playwright/test";
import {budgetError, type BudgetReply} from "../../src/lib/budget.mjs";

async function open(page:Page){
  const viewer="11b9d260-8ccf-4128-8531-e1b862e75505";
  const pair={id:"07ad0690-9923-42d2-8ea2-61a04456c095",name:"Двое"};
  const book:BudgetReply={viewer,partner:"Аня",association:"two",couple:null,personal:null};
  await page.route("**/api/**",route=>{
    const req=route.request();
    const respond=(json:object)=>route.fulfill({json});
    switch(new URL(req.url()).pathname){
      case "/api/auth/me":return respond({user:{id:viewer}});
      case "/api/couples/mine":return respond({couple:pair,members:[]});
      case "/api/profile":return respond({profile:{id:viewer,displayName:"Саша"}});
      case "/api/notifications":return respond({notifications:[],unreadCount:0,settings:{timeZone:"Europe/Moscow"}});
      case "/api/couples/finance/plans":return respond({plans:[]});
      case "/api/couples/entries":return respond({entries:[]});
      case "/api/couples/finance":return respond({members:[],expenses:[],settlements:[],budgets:[],categories:[],balances:[],spending:[]});
      case "/api/finance/schedule":{
        if(req.method()!=="GET"){
          const r=req.postDataJSON();
          const key=r.scope as "personal"|"couple";
          expect(r.viewer).toBe(viewer);
          expect(r.revision).toBe(book[key]?.revision??null);
          if(req.method()==="DELETE")book[key]=null;
          else{
            expect(budgetError(r.plan,key==="couple")).toBe("");
            book[key]={revision:"one",plan:r.plan};
          }
        }
        return respond(book);
      }
      default:return respond({});
    }
  });
  await page.goto("/space?tab=collection&module=finance");
  await page.getByRole("button",{name:"Настроить бюджет"}).click();
  return book;
}

test("joint schedule, multiple paydays, utilities, capped goal and calendar",async({page},info)=>{
  test.setTimeout(90000);
  const book=await open(page);
  const dialog=page.getByRole("dialog").first();
  const tap=(name:string)=>dialog.getByRole("button",{name,exact:true}).click();
  const fill=(name:string,value:string)=>dialog.getByLabel(name,{exact:true}).fill(value);
  await dialog.getByRole("button",{name:/Да, общий/}).click();
  await tap("Далее");
  await fill("На руки в месяц, ₽","120000");
  await fill("Доля выплаты 1","60");
  await expect(dialog).toContainText(/72\s000/);
  await dialog.screenshot({path:info.outputPath("salary.png"),scale:"css"});
  await tap("Далее");
  await expect(dialog).toContainText("Аня");
  await fill("На руки в месяц, ₽","90000");
  await tap("Далее");
  await tap("+ Добавить долг");
  await fill("Название","Кредит");
  await fill("Сумма долга, ₽","360000");
  await fill("Платёж в месяц, ₽","24000");
  await fill("Ближайший платёж","2026-01-12");
  await fill("Последний платёж","2039-02-20");
  await tap("Добавить");
  await tap("Далее");
  await tap("+ ЖКХ");
  await fill("В месяц, ₽","6500");
  await tap("Добавить");
  await tap("Далее");
  await fill("Цель","Отпуск");
  await fill("Откладывать в месяц, ₽","30000");
  await fill("Нужно всего, ₽","40000");
  await fill("Уже накоплено, ₽","30000");
  await tap("Проверить бюджет");
  expect(book.couple).toBeNull();
  await expect(dialog).toContainText(/169\s500/);
  await tap("Сохранить план");
  await page.getByRole("button",{name:"Сохранить общий бюджет",exact:true}).click();
  await tap("По дням");
  await expect(dialog).toContainText("Передать показания");
  await tap("Следующий месяц");
  await expect(dialog).toContainText(/179\s500/);
  expect(book.personal).toBeNull();
  expect(book.couple?.plan.income[0].parts[1].pct).toBe(40);
  expect(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
});

test("personal plan stays separate and skips the partner step",async({page})=>{
  test.setTimeout(60000);
  await page.setViewportSize({width:320,height:710});
  const book=await open(page);
  const d=page.getByRole("dialog").first();
  const tap=(name:string)=>d.getByRole("button",{name,exact:true}).click();
  await d.getByRole("button",{name:/У каждого свой/}).click();
  await tap("Далее");
  await d.getByLabel("На руки в месяц, ₽").fill("80500,75");
  await tap("1");
  await tap("Далее");
  await tap("Нет долгов");
  await tap("Пропустить");
  await tap("Пропустить");
  await tap("Сохранить план");
  await tap("По дням");
  await expect(d).toContainText(/80\s500,75/);
  expect(book.personal?.plan.income).toHaveLength(1);
  expect(book.couple).toBeNull();
  expect(await d.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
});
