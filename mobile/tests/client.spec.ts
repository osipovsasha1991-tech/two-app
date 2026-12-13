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
