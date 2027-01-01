import {test, expect, type Page} from "@playwright/test";
import {budgetError,markPayment,newBudget,type BudgetReply} from "../../src/lib/budget.mjs";

async function open(page:Page,withBills:boolean|"single"=false){
  const viewer="11b9d260-8ccf-4128-8531-e1b862e75505";
  const pair={id:"07ad0690-9923-42d2-8ea2-61a04456c095",name:"Двое"};
  const book:BudgetReply={viewer,partner:"Аня",association:"two",couple:null,personal:null};
  if(withBills==="single"){
    book.association=null;
    book.partner=null;
  }else if(withBills){
    const plan=newBudget("2027-01",true);
    plan.bills=[{name:"Интернет",cat:1,owner:2,sum:"900",day:10,approx:false,meter:0},
      {name:"Связь",cat:2,owner:2,sum:"650",day:15,approx:false,meter:0}];
    book.couple={plan,revision:"one"};
  }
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
          else if(req.method()==="PATCH"){
            const plan=markPayment(book[key]!.plan,r,new Date("2027-01-05T12:00Z"));
            expect(plan).toBeTruthy();
            book[key]={plan:plan!,revision:"updated"};
          }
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
  if(!withBills)await page.getByRole("button",{name:"Настроить бюджет"}).click();
  return book;
}

test("monthly check, early payment, undo and fresh February",async({page},info)=>{
  await page.clock.setFixedTime(new Date("2027-01-05T12:00Z"));
  await open(page,true);
  const scope=page.getByRole("region",{name:"Финансовый план"});
  const internet=scope.getByRole("checkbox",{name:/Интернет/});
  await internet.click();
  await expect(internet).toBeChecked();
  await expect(scope.getByRole("button",{name:/Интернет.*Оплачено 5 января/})).toBeVisible();
  await expect(scope.getByRole("button",{name:/Связь.*15 января ·/})).toBeVisible();
  await scope.screenshot({path:info.outputPath("paid.png")});
  await scope.getByRole("button",{name:"Следующий месяц"}).click();
  await expect(internet).not.toBeChecked();
  await scope.getByRole("button",{name:"Предыдущий месяц"}).click();
  await expect(internet).toBeChecked();
  await internet.click();
  await expect(internet).not.toBeChecked();
  await expect(scope.getByRole("button",{name:/Интернет.*10 января ·/})).toBeVisible();
});

test("До вступления партнёра личный план не закрывает расходы и графики пространства",async({page})=>{
  const plans=page.waitForResponse(r=>new URL(r.url()).pathname==="/api/couples/finance/plans"&&r.ok());
  await open(page,"single");
  await plans;
  await expect(page.getByRole("heading",{name:"Личный план",exact:true})).toBeVisible();
  await expect(page.getByRole("button",{name:"Общий",exact:true})).toHaveCount(0);
  await page.getByText("Отдельные графики в календаре",{exact:true}).click();
  await page.getByRole("button",{name:"＋ Расход"}).click();
  await expect(page.getByRole("dialog",{name:"Добавить расход"})).toBeVisible();
});

test("Из главной в платёж и расходы — без повтора и автоматической галочки",async({page},info)=>{
  test.setTimeout(80000);
  await page.clock.setFixedTime(new Date("2027-01-05T12:00Z"));
  const book=await open(page,true);
  const records:Record<string,unknown>[]=[];
  await page.route("**/api/couples/finance**",route=>{
    const req=route.request();
    if(new URL(req.url()).pathname!=="/api/couples/finance")return route.fallback();
    if(req.method()==="POST"){
      records.push({...req.postDataJSON(),id:"exp",splits:[]});
      return route.fulfill({json:{ok:true}});
    }
    return route.fulfill({json:{members:[{userId:book.viewer,displayName:"Саша"}],expenses:records,spending:[],categories:[]}});
  });
  const home=page.locator(".bottom-nav").getByRole("button",{name:"Сегодня"});
  await home.click();
  const strip=page.getByRole("region",{name:"Общий финансовый план"});
  await strip.getByRole("button",{name:/10 января · Интернет/}).click();
  const detail=page.getByRole("dialog",{name:"Интернет"});
  await expect(detail.getByText("Ежемесячный платёж")).toBeVisible();
  await detail.screenshot({path:info.outputPath("payment.png"),scale:"css"});
  await detail.getByRole("button",{name:"Записать в расходы"}).click();
  const expense=page.getByRole("dialog",{name:"Добавить расход"});
  await expect(expense.getByLabel("Сумма",{exact:true})).toHaveValue("900");
  await expect(expense.getByLabel("За что заплатили")).toHaveValue("Интернет");
  await expect(expense.getByLabel("Комментарий")).toHaveValue("Платёж по плану · 2027-01-10 · Интернет");
  expect(records).toHaveLength(0);
  await expense.getByRole("button",{name:"Добавить расход"}).click();
  await expect(expense).toHaveCount(0);
  const panel=page.getByRole("region",{name:"Финансовый план"});
  await expect(panel.getByRole("checkbox",{name:"Интернет"})).not.toBeChecked();
  await panel.getByRole("button",{name:/Интернет.*До 10 января/}).click();
  await expect(detail.getByText("Расход записан")).toBeVisible();
  await expect(detail.getByRole("button",{name:"Записать в расходы"})).toHaveCount(0);
  await detail.getByRole("button",{name:"Закрыть окно"}).click();
  await home.click();
  await expect(strip).toContainText("15 января · Связь");
  await strip.getByRole("button",{name:/15 января · Связь/}).click();
  await page.getByRole("button",{name:"Изменить запись"}).click();
  await expect(page.getByRole("dialog").getByRole("button",{name:"Готово"})).toBeVisible();
  expect(records).toHaveLength(1);
});

test("Расход пары открывается отдельно, сохраняется и не попадает в личный план",async({page})=>{
  const book=await open(page,true);
  let title="";
  await page.route("**/api/couples/finance",async route=>{
    const req=route.request();
    expect(req.method()).toBe("POST");
    const expense=req.postDataJSON();
    expect(expense).toMatchObject({kind:"expense",amount:"1250",paidBy:book.viewer,currency:"RUB"});
    title=expense.title;
    await route.fulfill({json:{ok:true}});
  });
  const button=page.getByRole("button",{name:"＋ Расход"});
  await button.click();
  const dialog=page.getByRole("dialog",{name:"Добавить расход"});
  await dialog.getByLabel("Сумма",{exact:true}).fill("1250");
  await dialog.getByLabel("За что заплатили").fill("Продукты");
  await dialog.getByRole("button",{name:"Добавить расход"}).click();
  await expect(dialog).toHaveCount(0);
  expect(title).toBe("Продукты");
  await page.getByRole("button",{name:"Личный",exact:true}).click();
  await expect(button).toHaveCount(0);
  await page.getByRole("button",{name:"Общий",exact:true}).click();
  await expect(button).toBeVisible();
});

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
