import { mockShopping } from "./shopping-fixture";
import { expect, test, type Page } from "@playwright/test";
import { expandCalendarEvents } from "../../src/lib/calendar-core.mjs";
import { buildVehicleEvents, type Vehicle } from "../../src/lib/vehicle-core.mjs";
import { closeDialogAndWaitForHistory } from "./dialog-history";

// Keep the account and mutations in memory. Calendar dates use the same projection as the API.
async function vehicleFixture(page: Page) {
  const id = "11b9d260-8ccf-4128-8531-e1b862e75505";
  const carId = "8c2bb0f7-a8c7-4bfc-a0af-22aefb3bf895";
  const couple = { id: "07ad0690-9923-42d2-8ea2-61a04456c095", name: "Двое" };
  let vehicles: Vehicle[] = [];
  await page.clock.setFixedTime(new Date("2026-12-18T10:00:00Z"));
  await page.route("**/api/**", async route => {
    const request = route.request();
    const { pathname, searchParams } = new URL(request.url());
    const json = (body: object, status = 200) => route.fulfill({ json: body, status });
    switch (pathname) {
      case "/api/health": return route.fulfill({ status: 204 });
      case "/api/auth/me": return json({ user: { id } });
      case "/api/couples/mine": return json({ couple, members: [] });
      case "/api/couples/entries": return json({ entries: [] });
      case "/api/couples/shopping-lists": return json({ lists: [] });
      case "/api/profile": return json({ profile: { id, displayName: "Саша" } });
      case "/api/home/summary": return json({ couple, nextEvents: [] });
      case "/api/notifications": return json({ notifications: [], unreadCount: 0, settings: { timeZone: "Europe/Moscow" } });
      case "/api/calendar/events": {
        const from = searchParams.get("from")!;
        const to = searchParams.get("to")!;
        const rows = vehicles.map(vehicle => ({ ...vehicle }));
        return json({ events: expandCalendarEvents(buildVehicleEvents(rows, from, to), from, to) });
      }
      case "/api/vehicles": {
        if (request.method() === "GET" && searchParams.get("count") === "1") return json({ count: vehicles.length });
        if (request.method() === "GET") return json({ vehicles });
        const body = request.postDataJSON();
        const creating = request.method() === "POST";
        if (!creating && (body.id !== carId || body.revision !== vehicles[0]?.revision)) return json({ error: "Конфликт" }, 409);
        if (request.method() === "DELETE") {
          vehicles = [];
          return json({ ok: true });
        }
        const vehicle = { ...body, id: carId, isOwner: true, revision: creating ? 1 : body.revision + 1 };
        vehicles = [vehicle];
        return json({ vehicle }, creating ? 201 : 200);
      }
      default: return json({});
    }
  });
  return () => vehicles;
}

test("the entire garage card opens saved vehicles and the add button stays independent", async ({ page }) => {
  const vehicles = await vehicleFixture(page);
  const car = { make: "Honda", model: "Civic", isOwner: true, revision: 1, scope: "personal" as const,
    osago: null, kasko: null, service: null };
  vehicles().push({ ...car, id: "c180aa66-2480-482c-af79-b05ac1ff1912" },
    { ...car, id: "6870cfa8-10b4-4d33-b4f3-aadd44957838", scope: "couple", isOwner: false, model: "Fit" });
  let listRequests = 0;
  page.on("request", r => { if (r.url().endsWith("/api/vehicles")) listRequests++; });
  await page.goto("/space?tab=collection");
  const panel = page.getByRole("region", { name: "Автомобиль", exact: true });
  const card = panel.getByRole("button", { name: "Автомобили", exact: true });
  await expect(card).toHaveAccessibleDescription("2 машины");
  await expect(card.getByText("2 машины")).toBeVisible();
  await expect(card.locator("svg")).toBeVisible();
  expect(listRequests).toBe(0);
  const bounds = await card.boundingBox();
  expect(bounds!.width).toBeGreaterThan(220);
  // Tap the road image, away from the title, arrow and quick action.
  await card.click({ position: { x: bounds!.width - 26, y: bounds!.height - 20 } });
  await expect(panel.getByRole("article")).toHaveCount(2);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(card).toHaveAttribute("aria-expanded", "true");
  await card.locator("svg").click();
  await expect(card).toHaveAttribute("aria-expanded", "false");
  await panel.getByRole("button", { name: "Добавить автомобиль" }).click();
  await expect(page.getByRole("dialog").getByRole("button", { name: "Toyota", exact: true })).toBeVisible();
});

test("missing vehicle count still allows opening the list without showing a false zero", async ({ page }) => {
  await vehicleFixture(page);
  await page.route("**/api/vehicles?count=1", route => route.fulfill({ status: 503, json: {} }));
  const failed = page.waitForResponse(r => r.url().endsWith("/api/vehicles?count=1") && r.status() === 503);
  await page.goto("/space?tab=collection");
  await failed;
  const card = page.getByRole("button", { name: "Автомобили", exact: true });
  await expect(card).toHaveAccessibleDescription("Открыть список");
  await card.press("Enter");
  await expect(card).toHaveAccessibleDescription("0 машин");
});

test("the app link opens the vehicle list without a selected car", async ({ page }) => {
  await vehicleFixture(page);
  await page.goto("/space?tab=profile&vehicles=1");
  const panel = page.getByRole("region", { name: "Автомобиль", exact: true });
  const card = panel.getByRole("button", { name: "Автомобили", exact: true });
  await expect(card).toHaveAttribute("aria-expanded", "true");
  // Include a full paint so a pending scroll restoration cannot mask a broken link.
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await expect(card).toBeInViewport();
  await expect(panel.getByRole("button", { name: "Добавить автомобиль" })).toBeVisible();
  await expect(panel.getByText("Автомобиль больше недоступен.")).toHaveCount(0);
});

test("vehicle deadlines open from upcoming events without arrows and follow edits and deletion", async ({ page }, info) => {
  if (info.project.name === "webkit-compact-mobile") await page.setViewportSize({ width: 320, height: 720 });
  const vehicles = await vehicleFixture(page);
  await page.goto("/space?tab=profile");
  const panel = page.getByRole("region", { name: "Автомобиль", exact: true });
  await expect(panel).toHaveCount(0);
  await page.getByRole("navigation", {name:"Основная навигация"}).getByRole("button",{name:/Дела/}).click();
  await expect(panel.getByText("0 машин", { exact: true })).toBeVisible();
  await panel.getByRole("button", { name: "Добавить автомобиль" }).click();
  const dialog = page.getByRole("dialog");
  const submit = (name = "Сохранить") => closeDialogAndWaitForHistory(page,
    () => dialog.getByRole("button", { name, exact: true }).click());
  const tap = (name:string) => dialog.getByRole("button",{name,exact:true}).click();
  await tap("Toyota");
  await tap("Camry");
  await tap("Пропустить");
  await expect(dialog.getByRole("button",{name:"Далее"})).toBeDisabled();
  await dialog.getByRole("button",{name:/Только мне/}).click();
  await tap("Далее");
  for (const [label, end, cost] of [["ОСАГО", "2026-12-23", "8500,50"], ["КАСКО", "2026-12-28", "45000"]]) {
    await tap("Добавить полис");
    await dialog.getByLabel("Начало " + label).fill("2026-01-01");
    await dialog.getByLabel("Окончание " + label).fill(end);
    await dialog.getByLabel("Стоимость " + label).fill(cost);
    await tap("Далее");
  }
  await tap("Указать дату ТО");
  await dialog.getByLabel("Дата ТО").fill("2027-01-04");
  await dialog.getByLabel("Стоимость ТО").fill("12000");
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await tap("Проверить данные");
  await submit("Сохранить автомобиль");
  expect(vehicles()).toMatchObject([{
    make: "Toyota", model: "Camry", scope: "personal",
    osago: { startDate: "2026-01-01", endDate: "2026-12-23", cost: 8500.5 },
    kasko: { startDate: "2026-01-01", endDate: "2026-12-28", cost: 45000 },
    service: { date: "2027-01-04", cost: 12000 },
  }]);
  const car = panel.getByRole("article");
  await expect(panel.getByText("1 машина", { exact: true })).toBeVisible();
  await expect(car.locator("img")).toHaveCount(0);
  await expect(car.getByText("Только мне", {exact:true})).toBeVisible();
  await expect(car.locator("details")).not.toHaveAttribute("open","");
  await expect(car.getByText("ОСАГО", {exact:true}).first()).toBeVisible();
  await expect(car.getByRole("button",{name:"Удалить"})).toBeHidden();
  await expect(car).toContainText(/65\s?500,50?\s*₽/);
  await car.evaluate(node => node.scrollIntoView({ block: "center", behavior: "instant" }));
  await car.screenshot({ path: info.outputPath("vehicle.png"), scale: "css" });

  const calendar = page.getByRole("navigation", { name: "Основная навигация" }).getByRole("button", { name: /Календарь/ });
  await calendar.click();
  const upcoming = page.locator(".calendar-workspace ul");
  const deadlines = upcoming.getByRole("button",{name:/^(Окончание|Техобслуживание)/});
  await expect(upcoming.getByRole("button",{name:/^Напоминание/})).toHaveCount(2);
  await expect(deadlines).toHaveCount(3);
  await expect(upcoming).not.toContainText("↗");
  await expect(deadlines).toContainText(["ОСАГО", "КАСКО", "Техобслуживание"]);
  await deadlines.filter({hasText:"ОСАГО"}).click();
  const selected = page.locator(".calendar-event-card");
  await expect(selected).toContainText("Toyota Camry");
  await expect(selected).toContainText(/8\s?500,50?\s*₽/);
  await selected.screenshot({ path: info.outputPath("vehicle-deadline.png"), scale: "css" });
  await selected.getByRole("button", { name: "Открыть автомобиль" }).click();
  await expect(page).toHaveURL(/tab=collection&vehicles=1/);
  expect(new URL(page.url()).searchParams.get("car")).toBe(vehicles()[0].id);
  await car.getByRole("button", { name: "Изменить" }).click();
  await dialog.getByLabel("Окончание ОСАГО").fill("2026-12-29");
  await dialog.getByRole("checkbox", { name: "КАСКО", exact: true }).uncheck();
  await submit();
  await expect(car).not.toContainText("КАСКО");
  await calendar.click();
  await expect(deadlines).toHaveCount(2);
  await expect(deadlines.filter({hasText:"ОСАГО"})).toContainText("29 декабря");
  await expect(selected).toHaveCount(0);
  await deadlines.filter({hasText:"ОСАГО"}).click();
  await selected.getByRole("button", { name: "Открыть автомобиль" }).click();
  await car.locator("summary").first().click();
  await car.getByRole("button", { name: "Удалить" }).click();
  await expect(dialog).toHaveAccessibleName("Удалить автомобиль?");
  expect(vehicles()).toHaveLength(1);
  await submit("Удалить");
  await expect(car).toHaveCount(0);
  await expect(panel.getByText("0 машин", { exact: true })).toBeVisible();
  await calendar.click();
  await expect(upcoming.getByRole("button")).toHaveCount(0);
  await expect(selected).toHaveCount(0);
});

test("the selected deadline opens its own car when there are two cars", async ({ page }) => {
  const vehicles = await vehicleFixture(page);
  const a = {
    id: "c180aa66-2480-482c-af79-b05ac1ff1912", make: "Honda", model: "Civic",
    isOwner: true, revision: 1, scope: "personal" as const, osago: null, kasko: null, service: null,
  };
  const b = { ...a, id: "6870cfa8-10b4-4d33-b4f3-aadd44957838", model: "Fit", service: { date: "2026-12-24", cost: 0 } };
  vehicles().push(a, b);
  await page.goto("/space?tab=calendar");
  await page.locator(".calendar-workspace ul").getByRole("button", { name: /Honda Fit/ }).click();
  await page.getByRole("button", { name: "Открыть автомобиль" }).click();
  const cars = page.getByRole("region", { name: "Автомобиль", exact: true }).getByRole("article");
  await expect(cars).toHaveCount(2);
  await expect(cars.first()).toContainText("Honda Fit");
  await expect(cars.last()).toContainText("Honda Civic");
  await page.goBack();
  await expect(page.locator(".calendar-workspace")).toBeVisible();
  await page.goto("/space?tab=profile&settings=1&vehicles=1&car=" + b.id);
  await expect(page.getByRole("button",{name:"Автомобили",exact:true})).toBeVisible();
  await expect(cars.first()).toContainText("Honda Fit");
  await page.goto("/space?tab=profile");
  await page.getByRole("button", { name: "Настройки аккаунта" }).click();
  await expect(page.getByRole("heading", { name: "Настройки", exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Автомобиль", exact: true })).toHaveCount(0);
});

test("birthday shifts focus and accepts a 30-day lead", async ({page})=>{
  await vehicleFixture(page);
  await page.route("**/api/couples/birthdays",route=>route.fulfill({json:{people:[],members:[],viewer:"me"}}));
  await page.goto("/space?tab=profile");
  await expect(page.getByRole("tabpanel", {name:"Участники"})).toBeVisible();
  await page.getByRole("tab",{name:"Памятные даты",exact:true}).click();
  await page.getByRole("region",{name:"Дни рождения"}).getByRole("button",{name:"Добавить"}).click();
  const dialog=page.getByRole("dialog");
  await dialog.getByLabel("Кем приходится").selectOption("mother");
  await dialog.getByLabel("Имя").fill("Анна");
  await dialog.getByPlaceholder("ДД").pressSequentially("17");
  await expect(dialog.getByPlaceholder("ММ")).toBeFocused();
  await page.keyboard.type("05");
  await expect(dialog.getByPlaceholder("ГГГГ")).toBeFocused();
  await page.keyboard.type("89");
  await dialog.getByPlaceholder("ГГГГ").blur();
  await expect(dialog.getByPlaceholder("ГГГГ")).toHaveValue("1989");
  await dialog.getByPlaceholder("ГГГГ").clear();
  await expect(dialog.getByLabel("Когда напомнить").locator("option")).toHaveCount(31);
  await dialog.getByLabel("Когда напомнить").selectOption("30");
  const post=page.waitForRequest(r=>r.url().endsWith("/birthdays")&&r.method()==="POST");
  await dialog.getByRole("button",{name:/Сохранить/}).click();
  expect((await post).postDataJSON()).toMatchObject({day:17,month:5,year:null,reminderDays:30});
});

test("model catalog, nickname, cover, documents and independent leads",async({page})=>{
  const cars=await vehicleFixture(page);
  const pixel=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=","base64");
  const automatic:string[]=[];
  page.on("request",request=>{
    if (request.url().includes("/api/vehicles/catalog-photo")) automatic.push(request.url());
  });
  let created=0;
  page.on("request",r=>{if(r.method()==="POST"&&r.url().endsWith("/api/vehicles"))created++});
  const files:string[]=[];
  await page.route("**/api/vehicles/files?*",route=>{
    files.push(new URL(route.request().url()).searchParams.get("kind")!);
    if(files.length===2)return route.fulfill({status:503,json:{error:"Повторите попытку."}});
    return route.fulfill({status:201,json:{}});
  });
  await page.goto("/space?tab=collection");
  await page.getByRole("button",{name:"Добавить автомобиль"}).click();
  const d=page.getByRole("dialog");
  const tap=(name:string)=>d.getByRole("button",{name,exact:true}).click();
  const back=()=>d.getByRole("button",{name:/Назад/}).click();
  const search = d.getByRole("searchbox",{name:"Марка"});
  await search.fill("лад");
  await tap("Lada (ВАЗ)");
  await tap("Vesta");
  await back();
  await back();
  await search.fill("Тойта");
  await tap("Toyota");
  await expect(d.getByRole("searchbox",{name:"Модель"})).toHaveValue("");
  await tap("Camry");
  await d.getByLabel("Название автомобиля").fill("Бусинка");
  const selectedPhoto={name:"test.png",mimeType:"image/png",buffer:pixel};
  await expect(d.locator("img")).toHaveCount(0);
  await expect(d.getByLabel("Добавить фото")).toBeAttached();
  await d.locator('[name=photo]').setInputFiles(selectedPhoto);
  await expect(d.getByRole("img",{name:"Ваше фото"})).toBeVisible();
  await d.getByRole("button",{name:"Отменить выбор фото"}).click();
  await expect(d.locator("img")).toHaveCount(0);
  await expect(d.getByLabel("Добавить фото")).toBeAttached();
  await d.locator('[name=photo]').setInputFiles(selectedPhoto);
  await tap("Далее");
  await d.getByRole("button",{name:/Для двоих/}).click();
  await tap("Далее");
  for (const [label,days] of [["ОСАГО","30"],["КАСКО","1"]]) {
    await tap("Добавить полис");
    await d.getByLabel("Начало "+label).fill("2026-01-01");
    await d.getByLabel("Окончание "+label).fill("2027-01-01");
    await d.getByLabel("Когда напомнить · "+label).selectOption(days);
    await d.getByLabel("Документы "+label).setInputFiles({name:"policy.pdf",mimeType:"application/pdf",buffer:Buffer.from("test")});
    await tap("Далее");
  }
  await tap("Указать дату ТО");
  await d.getByLabel("Дата ТО").fill("2027-01-03");
  await expect(d.locator('[name=serviceDays] option')).toHaveCount(31);
  await d.locator('[name=serviceDays]').selectOption("0");
  await tap("Проверить данные");
  await d.getByRole("button",{name:/ОСАГО/}).click();
  await expect(d.getByLabel("Когда напомнить · ОСАГО")).toHaveValue("30");
  await expect(d.getByText("policy.pdf")).toBeVisible();
  await tap("К проверке");
  await d.getByLabel("Другие документы").setInputFiles({name:"check.txt",mimeType:"text/plain",buffer:Buffer.from("test")});
  expect(await d.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
  await tap("Сохранить автомобиль");
  await expect(d.getByRole("alert")).toContainText("Автомобиль сохранён");
  await tap("Повторить загрузку");
  await expect(d).toHaveCount(0);
  expect(created).toBe(1);
  expect(cars()[0]).toMatchObject({make:"Toyota",model:"Camry",nickname:"Бусинка",scope:"couple",osagoDays:30,kaskoDays:1,serviceDays:0});
  expect(files).toEqual(["photo","osago","osago","kasko","document"]);
  expect(automatic).toEqual([]);
});

test("manual names, validation, automatic policy length and skipping all plans", async ({page}) => {
  const cars=await vehicleFixture(page);
  await page.goto("/space?tab=collection");
  await page.getByRole("button",{name:"Добавить автомобиль"}).click();
  const d=page.getByRole("dialog");
  const tap=(name:string)=>d.getByRole("button",{name,exact:true}).click();
  await d.getByLabel("Марка").fill("  ");
  await expect(d.getByRole("button",{name:"Далее"})).toBeDisabled();
  await d.getByLabel("Марка").fill("Своя марка");
  await tap("Далее");
  await d.getByLabel("Модель").fill("Своя модель");
  await tap("Далее");
  await tap("Пропустить");
  await d.getByRole("button",{name:/Только мне/}).click();
  await tap("Далее");
  await tap("Добавить полис");
  await d.getByLabel("Начало ОСАГО").fill("2027-01-01");
  await expect(d.getByLabel("Окончание ОСАГО")).toHaveValue("2027-12-31");
  await d.getByLabel("Окончание ОСАГО").fill("2027-11-15");
  await d.getByLabel("Начало ОСАГО").fill("2027-01-02");
  await expect(d.getByLabel("Окончание ОСАГО")).toHaveValue("2027-11-15");
  await d.getByLabel("Стоимость ОСАГО").fill("-1");
  await tap("Далее");
  await expect(d.getByRole("alert")).toBeVisible();
  for(let i=0;i<3;i++)await tap("Пропустить");
  expect(cars()).toHaveLength(0);
  await tap("Сохранить автомобиль");
  await expect(d).toHaveCount(0);
  expect(cars()).toMatchObject([{make:"Своя марка",model:"Своя модель",osago:null,kasko:null,service:null}]);
});

test("home event editor closes without reopening on history navigation", async ({page}) => {
  await vehicleFixture(page);
  await page.goto("/space?tab=home");
  const editor = page.getByRole("dialog",{name:"Новое событие"});
  const close = editor.getByRole("button",{name:"Закрыть окно события"});
  await page.getByRole("button",{name:"Создать событие"}).click();
  await expect(editor).toBeVisible();
  await closeDialogAndWaitForHistory(page,()=>close.click());
  await expect(editor).toHaveCount(0);
  await expect(page).toHaveURL(/tab=calendar$/);
  await page.goBack();
  await expect(page.getByRole("button",{name:"Создать событие"})).toBeVisible();
  await page.locator(".topbar").getByRole("button",{name:"Добавить событие"}).click();
  await expect(editor).toBeVisible();
  await expect(editor.getByText(/Часовой пояс/)).toHaveCount(0);
  await closeDialogAndWaitForHistory(page,()=>close.click());
  await page.goto("/space?tab=calendar&createEvent=1");
  await expect(editor).toBeVisible();
  await closeDialogAndWaitForHistory(page,()=>page.keyboard.press("Escape"));
  await expect(editor).toHaveCount(0);
  await page.reload();
  await expect(page.locator('[aria-controls="calendar-period"]')).toBeVisible();
  await expect(editor).toHaveCount(0);
});

test("Escape closes only the sharing confirmation and keeps the draft album", async ({page}) => {
  await vehicleFixture(page);
  await page.route("**/api/couples/{photos,albums}*",r=>r.fulfill({json:{photos:[],albums:[]}}));
  await page.goto("/space?tab=memories");
  await page.getByRole("button",{name:"Новый альбом"}).click();
  const album = page.getByRole("dialog",{name:"Новый альбом"});
  await album.getByLabel("Название").fill("Декабрь");
  await album.getByLabel("Доступ альбома").selectOption("shared");
  await album.getByRole("button",{name:"Сохранить альбом"}).click();
  const confirmation = page.getByRole("dialog",{name:"Создать альбом?"});
  await expect(confirmation).toBeVisible();
  await closeDialogAndWaitForHistory(page,()=>page.keyboard.press("Escape"));
  await expect(confirmation).toBeHidden();
  await expect(album.getByLabel("Название")).toHaveValue("Декабрь");
});

test("compact home separates relationship dates, plans and remaining shopping", async ({page}) => {
  await page.setViewportSize({width:320,height:640});
  await vehicleFixture(page);
  await page.route("**/api/home/summary*", route=>route.fulfill({json:{
    daysTogether:100, daysFromRelationshipStart:true, relationshipStartDate:"2026-09-10", daysInTwo:130, nextEvents:[]
  }}));
  await page.route("**/api/couples/shopping-lists*", route=>mockShopping(route,
    "11b9d260-8ccf-4128-8531-e1b862e75505:07ad0690-9923-42d2-8ea2-61a04456c095", [
      {name:"Куплено всё", bought:[true,true]}, {name:"Нужно купить", bought:[true,false]},
    ]));
  await page.addInitScript(() => localStorage.setItem("two:home-design:11b9d260-8ccf-4128-8531-e1b862e75505", "classic"));
  await page.goto("/space?tab=home");
  const dates = page.locator(".days-card");
  await expect(dates).toContainText("100");
  const event = page.getByRole("region",{name:"Ближайшее событие"});
  await expect(event.getByText("Планов пока нет")).toBeInViewport();
  await expect(event.getByRole("button",{name:"Создать событие"})).toBeInViewport();
  await expect(page.getByRole("button",{name:"Создать событие"})).toHaveCount(1);
  await expect(dates.getByText(/Пространству TWO/)).toBeHidden();
  await dates.locator("summary").click();
  await expect(dates.getByText(/Пространству TWO/)).toBeVisible();
  await expect(page.getByText("Нужно купить")).toBeVisible();
  await expect(page.getByText("Куплено всё")).toHaveCount(0);
});

test("narrow profile, memories, collection and calendar remain usable", async ({page}) => {
  await page.setViewportSize({width:320,height:680});
  await vehicleFixture(page);
  await page.route("**/api/auth/me",r=>r.fulfill({json:{user:{id:"11b9d260-8ccf-4128-8531-e1b862e75505"},messagingEnabled:true}}));
  await page.route("**/api/couples/{photos,albums}*",r=>r.fulfill({json:{photos:[],albums:[]}}));
  await page.goto("/space?tab=profile");
  await expect(page.locator(".nav-item")).toHaveCount(5);
  const fits = async () => {
    await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth &&
      [...document.querySelectorAll(".nav-item")].every(el=>el.clientWidth>=44 && el.scrollWidth<=el.clientWidth+1 &&
       el.getBoundingClientRect().right<=innerWidth))).toBe(true);
  };
  await fits();
  await page.getByRole("tab",{name:"Желания"}).click();
  await expect(page.getByText("Новое желание")).toBeVisible();
  await fits();
  await page.locator(".nav-item").filter({hasText:"Фото"}).click();
  await expect(page.getByRole("button",{name:"Добавить фото"})).toBeInViewport();
  await page.getByRole("button",{name:"Записать историю"}).click();
  const story = page.getByRole("dialog",{name:"Записать историю"});
  await expect(story.getByLabel("Название")).toBeVisible();
  await closeDialogAndWaitForHistory(page,()=>story.getByRole("button",{name:"Закрыть окно"}).click());
  await page.getByRole("button",{name:"Добавить фото"}).click();
  await expect(page.locator("#couple-photo-file")).toBeInViewport();
  await page.locator(".nav-item").filter({hasText:"Дела"}).click();
  await expect(page.locator(".module-card")).toHaveCount(18);
  await expect(page.getByRole("heading",{name:"Личное и общее"})).toBeVisible();
  const search = page.getByRole("searchbox", {name:"Поиск по разделам"});
  await search.fill("  ССЫЛК  ");
  await expect(page.locator(".module-card")).toHaveCount(1);
  await expect(page.locator(".module-card")).toContainText("Ссылки");
  await search.fill("несуществующий раздел");
  await expect(page.locator(".module-card")).toHaveCount(0);
  await search.clear();
  await page.locator(".module-card").filter({hasText:"Заметки"}).click();
  await page.getByRole("button",{name:"← Вся коллекция"}).click();
  await expect(page.getByRole("region",{name:"Недавно открытые разделы"})).toContainText("Заметки");
  await page.getByRole("button",{name:"Календарь",exact:true}).click();
  await expect(page.locator("#calendar-year")).toBeHidden();
  await page.locator('[aria-controls="calendar-period"]').click();
  await expect(page.locator("#calendar-year")).toBeVisible();
  await expect(page.locator("button[data-adjacent]").filter({hasText:"янв."})).toHaveCount(1);
  await fits();
});

test("device hint follows a saved reminder and respects dismissal", async ({page}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "standalone", {configurable:true,value:true});
    Object.defineProperty(window, "PushManager", {configurable:true,value:class {}});
    Object.defineProperty(window, "Notification", {configurable:true,value:{
      permission:"default",
      requestPermission:()=>{throw Error("No automatic permission request");}
    }});
    if (!navigator.serviceWorker) Object.defineProperty(navigator,"serviceWorker",{value:new EventTarget()});
  });
  await vehicleFixture(page);
  await page.route("**/api/calendar/events",route=>route.fulfill({status:201,json:{}}));
  await page.goto("/space?tab=home");
  const hint = page.getByRole("complementary",{name:"Подсказка об уведомлениях"});
  await expect(page.locator('[data-space-tab="home"]')).toBeVisible();
  await expect(hint).toHaveCount(0);
  await page.locator(".nav-item").filter({hasText:"Календарь"}).click();
  async function save() {
    await page.getByRole("button",{name:"Добавить событие",exact:true}).click();
    const modal = page.getByRole("dialog",{name:"Новое событие"});
    await modal.getByLabel("Название").fill("Вечер вдвоём");
    await closeDialogAndWaitForHistory(page,()=>modal.getByRole("button",{name:"Сохранить событие"}).click());
  }
  await save();
  await expect(hint).toContainText("напоминание о событии");
  await hint.getByRole("button",{name:"Скрыть подсказку об уведомлениях"}).click();
  await save();
  await expect(hint).toHaveCount(0);
});

test("saved personal photo stays until explicitly removed, without any catalog requests",async({page})=>{
  const cars=await vehicleFixture(page);
  const photoId="e47a1d85-1504-4139-bffd-38fe5de7a4cd";
  cars().push({
    id:"8c2bb0f7-a8c7-4bfc-a0af-22aefb3bf895",isOwner:true,revision:1,scope:"personal",
    make:"Toyota",model:"Camry",osago:null,kasko:null,service:null,
    files:[{kind:"photo",id:photoId,name:"Автомобиль.webp"}],
  });
  const requests:string[]=[];
  page.on("request",r=>{if(r.url().includes("/api/vehicles/catalog-photo")) requests.push(r.url());});
  const photoUrl=new RegExp("^/api/vehicles/files[?]id="+photoId+"(?:&dpl=[^&]+)?$");
  await page.route(url=>photoUrl.test(url.pathname+url.search),r=>r.fulfill({
    contentType:"image/png",
    body:Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=","base64"),
  }));
  await page.goto("/space?tab=profile&vehicles=1");
  const car=page.getByRole("region",{name:"Автомобиль",exact:true}).getByRole("article");
  const sourcePattern=new RegExp("^(?:"+new URL(page.url()).origin.replaceAll(".","\\.")+")?"+photoUrl.source.slice(1));
  await expect(car.getByRole("img")).toHaveAttribute("src",sourcePattern);
  await expect.poll(()=>car.getByRole("img").evaluate((img:HTMLImageElement)=>img.naturalWidth)).toBeGreaterThan(0);
  await car.getByRole("button",{name:"Изменить"}).click();
  const dialog=page.getByRole("dialog");
  await dialog.getByLabel("Модель").selectOption("Corolla");
  await expect(dialog.getByRole("img")).toHaveAttribute("src",sourcePattern);
  await dialog.getByRole("button",{name:"Убрать",exact:true}).click();
  await expect(dialog.locator("img")).toHaveCount(0);
  await dialog.getByRole("button",{name:"Вернуть",exact:true}).click();
  await expect(dialog.getByRole("img")).toBeVisible();
  expect(requests).toEqual([]);
});
