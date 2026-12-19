import { expect, test } from "@playwright/test";

test("landing and Email-first entry render without horizontal overflow", async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "onLine", { configurable: true, get: () => true });
  });
  const health = await page.request.get("/api/health");
  expect(health.status()).toBe(204);
  expect(health.headers()["cache-control"]).toContain("no-store");
  const landing = await page.goto("/");
  expect(landing?.status()).toBe(200);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  for (const link of await page.getByRole("link", { name: /войти/i }).all()) {
    await expect(link).toBeVisible();
    expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }
  await page.getByRole("link", { name: /войти/i }).first().click();
  await expect(page.getByRole("heading", { name: "Введите email" })).toBeVisible();
  await expect(page.locator('input[type="email"]')).toBeVisible();
  await expect(page.getByRole("button", { name: "Продолжить" })).toBeVisible();
  await expect(page.getByRole("tab")).toHaveCount(0);

  const viewport = await page.evaluate(() => ({
    width: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }));
  expect(viewport.scrollWidth).toBeLessThanOrEqual(viewport.width + 1);
  await page.screenshot({ path: testInfo.outputPath("email-first-shell.png"), fullPage: true });
});

test("separate browser contexts do not share cookies", async ({ browser, baseURL }) => {
  const first = await browser.newContext();
  const second = await browser.newContext();
  try {
    await first.addCookies([{ name: "two-e2e-isolation-probe", value: "context-a", url: baseURL! }]);
    expect((await first.cookies()).some((cookie) => cookie.name === "two-e2e-isolation-probe")).toBe(true);
    expect((await second.cookies()).some((cookie) => cookie.name === "two-e2e-isolation-probe")).toBe(false);
  } finally {
    await first.close();
    await second.close();
  }
});
