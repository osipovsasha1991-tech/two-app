import { expect, test, type Page } from "@playwright/test";

async function localAPI(page: Page, session = false, paired = true) {
  const unexpected: string[] = [];
  const requests: string[] = [];
  page.on("pageerror", error => unexpected.push(error.name));
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (url.origin !== "http://127.0.0.1:4178") {
      unexpected.push("non-local request");
      return route.abort();
    }
    if (!path.startsWith("/api/")) return route.continue();
    requests.push(path);
    switch (path) {
      case "/api/auth/me":
        return route.fulfill({ status: session ? 200 : 401, json: { user: session ? { id: "local" } : null } });
      case "/api/auth/check-email":
        return route.fulfill({ json: { success: true, accountExists: true } });
      case "/api/auth/login":
        if (route.request().method() !== "POST") return route.abort();
        session = true;
        return route.fulfill({ json: { success: true } });
      case "/api/couples/mine":
        if (!paired) return route.fulfill({ json: { couple: null, members: [] } });
        return route.fulfill({ json: { couple: { id: "local", name: "Наша пара", role: "owner" }, members: [] } });
      case "/api/profile":
        return route.fulfill({ json: { profile: { id: "local", displayName: "Анна" } } });
      case "/api/home/summary":
        return route.fulfill({ json: { daysTogether: 12, nextEvents: [], nextTasks: [] } });
      case "/api/calendar/events":
        return route.fulfill({ json: { events: [] } });
      case "/api/couples/entries":
        return route.fulfill({ json: { entries: [] } });
      case "/api/notifications":
        return route.fulfill({ json: { notifications: [], unreadCount: 0, settings: {} } });
      case "/api/notifications/push-subscription":
        return route.fulfill({ json: { available: false } });
      default:
        unexpected.push(path);
        return route.fulfill({ status: 501, json: {} });
    }
  });
  return { requests, unexpected };
}

test("local Russian sign-in, no worker or external assets", async ({ page }) => {
  const { unexpected } = await localAPI(page);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Введите email" })).toBeVisible();
  expect(await page.locator("html").getAttribute("lang")).toBe("ru");
  expect(await page.evaluate(async () => (await navigator.serviceWorker?.getRegistrations())?.length ?? 0)).toBe(0);
  await page.locator('input[type="email"]').fill("reader@example.invalid");
  await page.getByRole("button", { name: "Продолжить" }).click();
  await expect(page.getByRole("heading", { name: "С возвращением!" })).toBeVisible();
  expect(unexpected).toEqual([]);
});

test("a local login response opens setup for an unpaired account", async ({ page }) => {
  const { requests, unexpected } = await localAPI(page, false, false);
  await page.goto("/");
  await page.locator('input[type="email"]').fill("reader@example.invalid");
  await page.getByRole("button", { name: "Продолжить" }).click();
  await page.locator('input[type="password"]').fill(crypto.randomUUID());
  await page.locator('input[type="password"]').press("Enter");
  await expect(page.getByRole("heading", { name: "Ваш общий мир" })).toBeVisible();
  await expect(page).toHaveURL(/\/setup$/);
  expect(requests.filter(path => path === "/api/auth/login")).toHaveLength(1);
  expect(unexpected).toEqual([]);
});

test("a guest returns to the requested calendar after sign-in", async ({ page }) => {
  const { unexpected } = await localAPI(page);
  await page.goto("/space?tab=calendar");
  await page.locator('input[type="email"]').fill("reader@example.invalid");
  await page.getByRole("button", { name: "Продолжить" }).click();
  await page.locator('input[type="password"]').fill(crypto.randomUUID());
  await page.locator('input[type="password"]').press("Enter");
  await expect(page.getByText("На эту дату событий нет.")).toBeVisible();
  await expect(page).toHaveURL(/\/space\?tab=calendar$/);
  expect(unexpected).toEqual([]);
});

test("shared Space, five tabs, calendar and history", async ({ page }) => {
  const { requests, unexpected } = await localAPI(page, true);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Наша пара" })).toBeVisible();
  const tabs = page.getByRole("navigation", { name: "Основная навигация" });
  await expect(tabs.getByRole("button")).toHaveCount(5);
  await expect(tabs).toHaveCSS("position", "fixed");
  await tabs.getByText("Календарь").click();
  await expect(page).toHaveURL(/\/space\?tab=calendar$/);
  await expect(page.getByText("На эту дату событий нет.")).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Наша пара" })).toBeVisible();
  expect(requests).toContain("/api/calendar/events");
  expect(unexpected).toEqual([]);
});

test("offline warning and explicit refresh without replay", async ({ page, context }) => {
  const { requests, unexpected } = await localAPI(page);
  await page.goto("/");
  await expect(page.getByText("Введите email")).toBeVisible();
  await context.setOffline(true);
  await expect(page.getByRole("status")).toContainText("Нет соединения");
  await context.setOffline(false);
  await expect(page.getByRole("status")).toContainText("Связь восстановлена");
  expect(requests).toEqual(["/api/auth/me"]);
  await page.getByRole("button", { name: "Обновить экран" }).click();
  await expect.poll(() => requests.length).toBe(2);
  expect(unexpected).toEqual([]);
});

test("3.3.3 collection drill-down and back preserve navigation and focus", async ({ page }) => {
  const { unexpected } = await localAPI(page, true);
  await page.goto("/space");
  const tabs = page.getByRole("navigation", { name: "Основная навигация" });
  await tabs.getByRole("button", { name: "Коллекция" }).click();
  await page.getByRole("button", { name: /^Заметки,/ }).click();
  await expect(page).toHaveURL(/tab=collection&module=note/);
  await expect(page.getByRole("heading", { name: "Заметки", level: 1 })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Коллекция", level: 1 })).toBeVisible();
  await expect(tabs.locator('[aria-current="page"]')).toHaveAccessibleName("Коллекция");
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Наша пара" })).toBeVisible();
  expect(unexpected).toEqual([]);
});

test("profile settings, privacy dialog, back, disabled account deletion and large type", async ({ page }) => {
  const { unexpected } = await localAPI(page, true);
  await page.route("**/api/auth/delete-account", route => route.fulfill({ json: { available: false } }));
  await page.goto("/space");
  await page.getByRole("button", { name: "Профиль", exact: true }).click();
  await page.getByRole("button", { name: "Настройки аккаунта" }).click();
  await page.getByRole("button", { name: "Политика конфиденциальности" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page).toHaveURL(/tab=profile&settings=1/);
  await page.getByRole("button", { name: "Удалить аккаунт" }).click();
  await expect(page.getByRole("dialog")).toContainText("временно недоступен");
  await expect(page.getByRole("dialog").locator('input[type="password"]')).toHaveCount(0);
  await page.goBack();
  await page.goBack();
  await expect(page).toHaveURL(/tab=profile$/);
  await page.evaluate(() => { document.documentElement.style.fontSize = "24px"; });
  const nav = page.getByRole("navigation");
  await expect(nav.getByRole("button")).toHaveCount(5);
  expect(await nav.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  expect(unexpected).toEqual([]);
});

test("deletion requires explicit confirmation and reports acceptance without claiming completion", async ({ page }) => {
  const { unexpected } = await localAPI(page, true);
  let submissions = 0;
  await page.route("**/api/auth/delete-account", route => {
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON();
      if (body.days === 14 && body.confirm && body.currentPassword) submissions++;
      return route.fulfill({ status: 202, json: { accepted: true, days: 14 } });
    }
    return route.fulfill({ json: { available: true, days: 14 } });
  });
  await page.goto("/space?tab=profile&settings=1");
  await page.getByRole("button", { name: "Удалить аккаунт" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("14");
  await dialog.getByLabel("Текущий пароль").fill(crypto.randomUUID());
  await dialog.getByRole("button", { name: "Подтвердить удаление" }).click();
  expect(submissions).toEqual(0);
  await dialog.getByRole("checkbox").check();
  await dialog.getByRole("button", { name: "Подтвердить удаление" }).click();
  await expect(dialog).toContainText("Аккаунт пока активен");
  expect(submissions).toEqual(1);
  expect(unexpected).toEqual([]);
});

test("auth server outage and retry keep the email draft", async ({ page }) => {
  await localAPI(page);
  await page.route("**/api/auth/me", route => route.fulfill({ status: 503, json: {} }), { times: 1 });
  await page.goto("/");
  await expect(page.getByRole("status")).toContainText("Сервер TWO недоступен");
  await page.getByRole("button", { name: "Вернуться к экрану" }).click();
  await page.getByLabel("Email", { exact: true }).or(page.locator("input[type=email]")).first().fill("example@example.invalid");
  await page.evaluate(() => window.dispatchEvent(new Event("two:unavailable")));
  await page.getByRole("button", { name: "Обновить экран" }).click();
  await expect(page.locator("input[type=email]")).toHaveValue("example@example.invalid");
});

test("native refresh events revalidate, refresh the data and handle session expiry", async ({ page }) => {
  const { requests, unexpected } = await localAPI(page, true);
  await page.goto("/space");
  await expect(page.locator(".days-number")).toHaveText("12");
  await page.evaluate(() => window.dispatchEvent(new Event("two:pull")));
  await expect.poll(() => requests.filter(path => path === "/api/home/summary").length).toBe(2);
  await page.route("**/api/auth/me", route => route.fulfill({ status: 401, json: { user: null } }));
  await page.evaluate(() => window.dispatchEvent(new Event("two:resume")));
  await expect(page.getByRole("heading", { name: "Введите email" })).toBeVisible();
  expect(unexpected).toEqual([]);
});

test("a server outage while opening a deep link keeps the requested tab across retries", async ({ page }) => {
  const { unexpected } = await localAPI(page, true);
  await page.route("**/api/couples/mine", route => route.fulfill({ status: 503, json: {} }), { times: 1 });
  await page.goto("/space?tab=calendar");
  await expect(page.getByRole("status")).toContainText("Сервер TWO недоступен");
  await page.getByRole("button", { name: "Обновить экран" }).click();
  await expect(page.getByText("На эту дату событий нет.")).toBeVisible();
  await expect(page).toHaveURL(/tab=calendar$/);
  expect(unexpected).toEqual([]);
});

test("a missing entries array leaves the rest of the space usable", async ({ page }) => {
  const { unexpected } = await localAPI(page, true);
  await page.route("**/api/couples/entries?**", route => route.fulfill({ json: {} }));
  await page.goto("/space");
  await expect(page.getByText("Не удалось загрузить записи.")).toBeVisible();
  await page.getByRole("navigation").getByRole("button", { name: "Календарь" }).click();
  await expect(page.getByText("На эту дату событий нет.")).toBeVisible();
  expect(unexpected).toEqual([]);
});

test("a render failure in Space offers a read-only restart", async ({ page }) => {
  const { unexpected } = await localAPI(page, true);
  const writes: string[] = [];
  page.on("request", request => { if (request.method() !== "GET") writes.push(request.method()); });
  await page.route("**/api/home/summary", route => route.fulfill({ json: { nextTasks: { length: 1 } } }), { times: 1 });
  await page.goto("/space");
  await expect(page.getByRole("alert")).toContainText("Не удалось открыть пространство");
  await page.getByRole("button", { name: "Открыть заново" }).click();
  await expect(page.locator(".days-number")).toHaveText("12");
  expect(writes).toEqual([]);
  expect(unexpected).toEqual([]);
});
