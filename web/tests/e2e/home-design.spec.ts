import { mockShopping } from "./shopping-fixture";
import { expect, test, type Page } from "@playwright/test";

async function mockSpace(page: Page, account: () => string) {
  const couple = { id: "pair", name: "Наш мир", created_at: "2025-01-01", role: "owner" };
  const members = [{ user_id: "person-a", display_name: "Саша" }, { user_id: "person-b", display_name: "Алина" }];
  await page.route("**/api/**", route => {
    if (new URL(route.request().url()).pathname === "/api/health") return route.fulfill({ status: 204 });
    const id = account();
    if (new URL(route.request().url()).pathname === "/api/couples/shopping-lists") {
      return mockShopping(route, id + ":" + couple.id, [{name:"Для дома",bought:[true,false,false]}]);
    }
    const responses: Record<string, unknown> = {
      "/api/auth/me": { user: { id }, messagingEnabled: true },
      "/api/couples/mine": { couple, members },
      "/api/profile": { profile: { id, displayName: "Саша" } },
      "/api/couples/entries": { entries: [] },
      "/api/notifications": { notifications: [], unreadCount: 2, settings: {} },
      "/api/calendar/events": { events: [] },
      "/api/couples/photos": { photos: [] },
      "/api/couples/albums": { albums: [] },
      "/api/home/summary": {
        nextTrip: { title: "Новый год", daysUntil: 10, calendarEventId: "trip" },
        recentMemories: [{ id: "lake", caption: "Озеро", url: "/home/lake.webp" }],
        couple, daysTogether: 365, daysFromRelationshipStart: true,
        nextEvents: [{ id: "date", title: "Ужин вдвоём", startsAt: "2027-01-10T16:00:00Z", allDay: false }],
      },
    };
    return route.fulfill({ json: responses[new URL(route.request().url()).pathname] ?? { data: { items: [], unread: 0 } } });
  });
}

test("Компактная карточка календаря сохраняет действия и границы многодневного события", async ({page}) => {
  await mockSpace(page, () => "person-a");
  const day = await page.evaluate(() => new Date().toLocaleDateString("sv-SE"));
  const event = {
    id:"11b9d260-8ccf-4128-8531-e1b862e75505", title:"Блисс", category:"other", scope:"couple", visibility:"partner",
    location:"Парк & сквер", timeZone:"Europe/Moscow", startsAt:day+"T07:30:00Z", endsAt:day+"T07:45:00Z",
    canEdit:true, recurrence:{frequency:"none",interval:1}, reminders:[], exceptions:[], allDay:false,
  };
  const next = new Date(Date.parse(day+"T12:00:00Z")+86400000).toISOString().slice(0,10);
  await page.route("**/api/calendar/events?**", route => route.fulfill({json:{events:[
    event, {...event, id:"22b9d260-8ccf-4128-8531-e1b862e75505", title:"В пути", endsAt:next+"T10:00:00Z",
      canEdit:false, scope:"personal",visibility:"private",location:null},
  ]}}));
  await page.goto("/space?tab=calendar");
  const card = page.locator(".calendar-event-card").filter({hasText:"Блисс"});
  const time = card.getByText("10:30–10:45");
  const map = card.getByRole("link",{name:/Открыть в Картах/});
  const chat = card.getByRole("button",{name:"Поделиться в чате"});
  await expect(time).toBeVisible();
  await expect(map).toHaveAttribute("href","https://maps.google.com/?q="+encodeURIComponent(event.location));
  await expect(chat).toBeVisible();
  await expect(card.getByText(/Apple|\.ics/)).toHaveCount(0);
  const center = async (item:typeof card) => item.evaluate(el => el.getBoundingClientRect().top + el.getBoundingClientRect().height/2);
  for (const action of [map,chat]) {
    expect(Math.abs(await center(time)-await center(action))).toBeLessThan(3);
    expect((await action.boundingBox())!.width).toBeGreaterThanOrEqual(44);
  }
  const other = page.locator(".calendar-event-card").filter({hasText:"В пути"});
  await expect(other).toContainText(/10:30.+13:00/);
  await expect(other.locator(".calendar-action")).toHaveCount(0);
  await card.getByLabel("Действия с событием").click();
  await expect(card.getByRole("button",{name:"Удалить событие"})).toBeVisible();
  await card.getByRole("button",{name:"Изменить событие"}).click();
  await expect(page.getByLabel("Название",{exact:true})).toHaveValue("Блисс");
});

test("Оформление сохраняется отдельно для каждого аккаунта", async ({ page }) => {
  test.setTimeout(120_000);
  let id = "person-a";
  await mockSpace(page, () => id);
  await page.goto("/space");
  const classic = page.locator(".home-overview");
  await expect(page.locator("main")).toHaveAttribute("data-home-design", "night");
  for (const design of ["night", "editorial", "today", "classic"]) {
    await page.locator(".bottom-nav").getByRole("button", { name: "Профиль" }).click();
    await page.getByRole("button", { name: "Настройки аккаунта" }).click();
    await page.locator(`input[name="home-design"][value="${design}"]`).check();
    await page.locator(".bottom-nav").getByRole("button", { name: "Главная" }).click();
    await expect(page.locator("main")).toHaveAttribute("data-home-design", design);
    await page.reload();
    await expect(page.locator("main")).toHaveAttribute("data-home-design", design);
    if (design === "classic") {
      await expect(classic).toBeVisible();
      continue;
    }
    const home = page.locator("[data-space-tab=home]");
    await expect(home.getByText("365 дней вместе", { exact: true })).toBeVisible();
    await expect(home.getByText("Ужин вдвоём")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    if (design === "editorial") {
      // End the previous session before changing the account used by pending API mocks.
      await page.goto("about:blank");
      id = "person-b";
      await page.goto("/space");
      await expect(page.locator("main")).toHaveAttribute("data-home-design", "night");
      await page.goto("about:blank");
      id = "person-a";
      await page.goto("/space");
      await expect(page.locator("main")).toHaveAttribute("data-home-design", "editorial");
    }
  }
});

for (const design of ["night", "editorial", "today"]) {
  test(`Тема ${design} охватывает все вкладки и сохраняет контраст`, async ({ page }) => {
    test.setTimeout(120_000);
    await mockSpace(page, () => "person-a");
    await page.addInitScript(value => localStorage.setItem("two:home-design:person-a", value), design);
    await page.goto("/space");
    const shell = page.locator("main.app-shell");
    await expect(shell).toHaveAttribute("data-home-design", design);
    await expect(page.locator(".topbar > button > span")).toHaveText("2");
    await expect(page.locator(".home-content-grid")).toContainText("Для дома");
    await expect(page.locator("[data-home-trip]")).toHaveCSS("background-image", /webp/);
    const contrast = await page.locator(".topbar > button, .topbar > button > span, .nav-item.active > span").evaluateAll(elements => {
      function luminance(color: string) {
        const [r, g, b] = (color.match(/[\d.]+/g) ?? []).map(n => Number(n) / 255)
          .map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      }
      return elements.map(el => {
        const style = getComputedStyle(el);
        const bg = style.backgroundColor === "rgba(0, 0, 0, 0)" ? getComputedStyle(el.parentElement!).backgroundColor : style.backgroundColor;
        const a = luminance(style.color);
        const b = luminance(bg);
        return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      });
    });
    expect(contrast).toHaveLength(5);
    expect(Math.min(...contrast)).toBeGreaterThanOrEqual(4.5);
    const background = await shell.evaluate(el => getComputedStyle(el).backgroundColor);
    const themeColor = await page.locator("html").evaluate(el => getComputedStyle(el).getPropertyValue("--color-background").trim());
    await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute("content", themeColor);
    expect(await page.locator("html").evaluate(el => getComputedStyle(el).backgroundColor)).toBe(background);
    if (design === "night") {
      const colors = await page.locator(".home-content-grid > section:not([data-home-trip])")
        .evaluateAll(cards => cards.map(el => getComputedStyle(el).backgroundColor));
      expect(colors.length).toBeGreaterThanOrEqual(3);
      expect(colors.every(color => color === "rgb(25, 47, 37)")).toBe(true);
    }
    const panels = ["calendar", "memories", "collection", "chats", "profile"];
    for (const [index, tab] of panels.entries()) {
      await page.locator(".bottom-nav button").nth(index + 1).click();
      await expect(page.locator(`[data-space-tab="${tab}"]`)).toBeVisible();
      await expect(shell).toHaveAttribute("data-home-design", design);
      await expect(shell).toHaveCSS("background-color", background);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    }
    await page.getByRole("button", { name: "Настройки аккаунта" }).click();
    await expect(page.getByRole("group", { name: "Оформление приложения" })).toBeVisible();
    await expect(page.locator('input[name="home-design"]:checked')).toHaveValue(design);
  });
}

test("Вечер по умолчанию — доступные вкладки, вибрация и уменьшение движения", async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 320, height: 640 });
  await mockSpace(page, () => "person-a");
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "vibrate", { configurable: true, value: (ms: number) => {
      document.body.dataset.pulses = (document.body.dataset.pulses ?? "") + ms + ",";
      return true;
    } });
  });
  await page.goto("/space");
  const menu = page.getByRole("navigation", { name: "Основная навигация" });
  await expect(menu.locator("button svg")).toHaveCount(6);
  await menu.getByRole("button", { name: "Дела" }).click();
  await expect(menu.locator(".active")).toContainText("Дела");
  await expect(menu.locator(".active > span:last-child")).toHaveCSS("opacity", "1");
  await expect(page.locator("body")).toHaveAttribute("data-pulses", "8,");
  await menu.getByRole("button", { name: "Дела" }).click();
  await expect(page.locator("body")).toHaveAttribute("data-pulses", "8,");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.evaluate(() => Object.defineProperty(navigator, "vibrate", { value: undefined }));
  for (const width of [320, 375, 430]) {
    await page.setViewportSize({ width, height: 720 });
    for (const name of ["Главная", "Календарь", "Истории", "Дела", "Чаты", "Профиль"]) {
      const button = menu.getByRole("button", { name });
      await button.click();
      await expect(button).toHaveAttribute("aria-current", "page");
      await expect(button.locator("span").last()).toHaveCSS("opacity", "1");
      expect(await menu.evaluate(nav => [...nav.querySelectorAll("button")].every(el => {
        const label = el.lastElementChild!;
        return el.clientWidth >= 44 && el.clientHeight >= 44 && el.getBoundingClientRect().right <= innerWidth &&
          (el.hasAttribute("aria-current") ? label.clientWidth >= label.scrollWidth - 1 : label.clientWidth === 0);
      }))).toBe(true);
    }
  }
});

test("Вечер — календарь не виден под нижним меню при прокрутке", async ({ page }) => {
  await mockSpace(page, () => "person-a");
  await page.setViewportSize({ width: 440, height: 956 });
  await page.goto("/space?tab=calendar");
  const dock = page.locator(".bottom-nav");
  await expect(page.locator(".calendar-workspace")).toBeVisible();
  await expect(dock).toHaveCSS("background-color", "rgb(16, 31, 23)");
  // Emulate the space reserved for the home indicator on a phone.
  await page.addStyleTag({ content: ".app-shell { padding-bottom: calc(76px + 34px) } .app-shell[data-home-design=night] .bottom-nav.bottom-nav { padding-bottom: 34px }" });
  for (const y of [0, 100, 10000]) {
    await page.evaluate(top => window.scrollTo({ top, behavior: "instant" }), y);
    const layout = await dock.evaluate(el => {
      const box = el.getBoundingClientRect();
      const rail = el.querySelector(".nav-rail")!.getBoundingClientRect();
      return {
        flush: box.bottom === innerHeight && box.left === 0 && box.right === innerWidth,
        reserved: Math.abs(rail.bottom + 34 - innerHeight) < 1,
        covered: [1, innerWidth / 2, innerWidth - 1].every(x => document.elementFromPoint(x, innerHeight - 2) === el),
      };
    });
    expect(layout).toEqual({ flush: true, reserved: true, covered: true });
  }
  expect(await page.evaluate(() => document.querySelector(".calendar-workspace")!.getBoundingClientRect().bottom <=
    document.querySelector(".bottom-nav")!.getBoundingClientRect().top + 1)).toBe(true);
});

test("Поля дат помещаются в форму, событие на весь день сохраняет обе даты", async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 440, height: 956 });
  await mockSpace(page, () => "person-a");
  await page.goto("/space");
  const nav = page.locator(".bottom-nav");
  await nav.getByRole("button", { name: "Профиль" }).click();
  const birthday = page.locator(".profile-basic-form input[type=date]");
  await birthday.fill("1990-09-10");
  const checkWidth = async (container: string, reference: string, count: number) => {
    const form = page.locator(container);
    await expect(form.locator(".date-time-field")).toHaveCount(count);
    const ref = await form.getByLabel(reference, { exact: true }).boundingBox();
    for (const field of await form.locator(".date-time-field").all()) {
      const box = await field.boundingBox();
      const input = await field.locator("input").boundingBox();
      expect(Math.abs(box!.x - ref!.x)).toBeLessThan(1);
      expect(Math.abs(box!.width - ref!.width)).toBeLessThan(1);
      expect(input!.x + input!.width).toBeLessThanOrEqual(box!.x + box!.width);
    }
  };
  await checkWidth(".profile-basic-form", "Ваше имя", 1);
  await nav.getByRole("button", { name: "Календарь" }).click();
  await page.getByRole("button", { name: "Добавить событие" }).click();
  const form = page.locator(".two-dialog form");
  await form.getByLabel("Название", { exact: true }).fill("Прогулка");
  await form.getByLabel("Дата начала").fill("2028-01-02");
  await expect(form.getByLabel("Дата окончания")).toHaveValue("2028-01-02");
  await form.getByLabel("Дата окончания").fill("2028-01-05");
  for (const width of [320, 390, 440]) {
    await page.setViewportSize({ width, height: 844 });
    await checkWidth(".two-dialog form", "Название", 4);
  }
  const toggle = form.getByLabel("Весь день");
  await toggle.check();
  await expect(form.locator("input[type=time]")).toHaveCount(0);
  await checkWidth(".two-dialog form", "Название", 2);
  await expect(form.getByLabel("Дата окончания")).toHaveValue("2028-01-05");
  await form.getByLabel("Дата окончания").fill("2028-01-07");
  await toggle.uncheck();
  await expect(form.locator("input[type=time]")).toHaveCount(2);
  await expect(form.getByLabel("Дата окончания")).toHaveValue("2028-01-07");
  await toggle.check();
  const request = page.waitForRequest(req => req.method() === "POST" && req.url().endsWith("/api/calendar/events"));
  await form.getByRole("button", { name: "Сохранить событие" }).click();
  expect((await request).postDataJSON()).toMatchObject({
    allDay: true, startsAt: "2028-01-02T00:00:00.000Z", endsAt: "2028-01-07T23:59:59.999Z",
  });
});

test("Ближайшее событие меняется в момент окончания приёма на открытой главной", async ({page}) => {
  await page.clock.install({time: new Date("2026-12-27T19:58:00+03:00")});
  await mockSpace(page, () => "person-a");
  await page.route("**/api/home/summary", route => route.fulfill({json: {
    nextEvents:[
      {id:"old", title:"Прошедшая встреча",startsAt:"2026-12-27T15:00:00Z",endsAt:"2026-12-27T16:00:00Z",allDay:false},
      {id:"now", title:"Приём у врача",startsAt:"2026-12-27T16:00:00Z",endsAt:"2026-12-27T17:00:00Z",allDay:false},
      {id:"next",title:"Вечерняя прогулка",startsAt:"2026-12-27T19:00:00Z",endsAt:null,allDay:false}
    ],
  }}));
  await page.goto("/space");
  await expect(page.getByText("Приём у врача",{exact:true})).toBeVisible();
  await page.clock.fastForward(125000);
  await expect(page.getByText("Вечерняя прогулка",{exact:true})).toBeVisible();
  await expect(page.getByText("Приём у врача",{exact:true})).toHaveCount(0);
});

test("В пути остаются ближайший билет и следующие планы",async({page},testInfo)=>{
  await mockSpace(page,()=>"person-a");
  await page.clock.setFixedTime(new Date("2027-06-12T06:41:00Z"));
  const tripId="79080b14-c30b-4a12-a153-e67c84fd1244";
  const trip={id:tripId,title:"Сочи",country:"Россия",cities:["Сочи"],startsOn:"2027-06-12",endsOn:"2027-06-16",
    description:"",status:"planned",itineraryCount:2,bookingCount:1,packingCount:0,completedTaskCount:0,taskCount:0};
  const itinerary=["09:00","14:00"].map((time,i)=>({tripId,id:"s"+i,title:i?"Заселение":"Прилёт",tripDate:trip.startsOn,startsAt:time,location:"Отель",completed:false}));
  const bookings=[{id:"b1",tripId,title:"Ласточка",startsAt:"2027-06-12T07:15:00Z",endsAt:"2027-06-12T07:52:00Z",
    departure:"Адлер",arrival:"Сочи",status:"confirmed",reference:"Вагон 3 · места 14, 15",bookingType:"train"}];
  await page.route("**/api/couples/trips",route=>route.fulfill({json:{trips:[trip],packing:[],tasks:[],itinerary,bookings}}));
  await page.route("**/api/couples/trips/bookings/b1/attachments",route=>route.fulfill({json:{attachments:[]}}));
  await page.goto("/space?tab=collection&trip="+tripId);
  await expect(page.getByText("День 1 из 5",{exact:true})).toBeVisible();
  await expect(page.getByText("Прилёт",{exact:true})).toHaveCount(0);
  await expect(page.getByText("Через 34 мин",{exact:true})).toBeVisible();
  await page.screenshot({path:testInfo.outputPath("today.png")});
  await page.getByText("Открыть билет",{exact:true}).click();
  await expect(page.getByRole("region",{name:"Вложения бронирования"})).toBeVisible();
  const nav=page.getByRole("navigation",{name:"Разделы поездки"});
  await nav.getByRole("button",{name:"По дням"}).click();
  await expect(page.getByText("Прилёт",{exact:true})).toBeVisible();
  await nav.getByRole("button",{name:"Карта"}).click();
  await expect(page.getByText("Открыть маршрут на карте ↗")).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

test("Компактный багаж можно отмечать и дополнять без потери фокуса", async ({page}, testInfo) => {
  await mockSpace(page, () => "person-a");
  const tripId = "79080b14-c30b-4a12-a153-e67c84fd1244";
  const trip = {id:tripId,title:"К морю",country:"Россия",cities:["Сочи"],startsOn:"2027-03-05",endsOn:"2027-03-10",
    description:"",status:"planned",itineraryCount:0,bookingCount:0,packingCount:6,completedTaskCount:0,taskCount:0};
  const items = ["Паспорт","Синие брюки","Футболки","Книга","Кроссовки","Купальник"].map((title,i) =>
    ({id:String(i),tripId,title,quantity:i===2?"3.00":"1.00",category:"Прочее",ready:false}));
  await page.route("**/api/couples/trips", route => route.fulfill({json:{trips:[trip],packing:items,bookings:[],itinerary:[],tasks:[]}}));
  await page.route("**/api/couples/trips/items", route => {
    const body = route.request().postDataJSON();
    if (route.request().method()==="POST") items.push({...body,id:"added",ready:false});
    else if (route.request().method()==="PATCH") Object.assign(items.find(row => row.id===body.id)!,body);
    return route.fulfill({json:{ok:true}});
  });
  await page.goto("/space?tab=collection&trip="+tripId);
  await page.getByRole("button",{name:"Багаж",exact:true}).click();
  await expect(page.getByRole("navigation",{name:"Разделы поездки"})).toBeVisible();
  const row=page.getByRole("listitem").filter({hasText:"Синие брюки"});
  await expect(row).toBeVisible();
  expect((await row.boundingBox())!.height).toBeLessThanOrEqual(64);
  await expect(row).not.toContainText("1.00");
  await row.getByRole("checkbox").click();
  await expect(row.getByRole("checkbox")).toBeChecked();
  await expect(row.getByRole("checkbox")).toBeEnabled();
  await expect(page.getByText("Собрано 1 из 6")).toBeVisible();
  const input=page.getByLabel("Название вещи");
  await input.fill("Панама");
  await input.press("Enter");
  await expect(page.getByText("Панама",{exact:true})).toBeVisible();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("");
  await expect(page.getByText("× 3",{exact:true})).toBeVisible();
  await input.evaluate(node => node.scrollIntoView({block:"nearest"}));
  expect(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({path:testInfo.outputPath("packing.png")});
  await page.getByRole("button",{name:"Изменить · Панама"}).click();
  await page.getByLabel("Количество",{exact:true}).fill("2");
  await page.getByRole("button",{name:"Сохранить вещь"}).click();
  await expect(page.getByText("× 2",{exact:true})).toBeVisible();
  await page.getByRole("button",{name:/^(?:← )?Все путешествия$/}).click();
  await expect(page.getByRole("button",{name:/К морю/})).toBeVisible();
});
