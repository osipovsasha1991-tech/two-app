import { expect, test } from "@playwright/test";

test("Оформление главной сохраняется отдельно для каждого аккаунта", async ({ page }) => {
  test.setTimeout(120_000);
  let id = "person-a";
  const couple = { id: "pair", name: "Наш мир", created_at: "2025-01-01", role: "owner" };
  const members = [{ user_id: id, display_name: "Саша" }, { user_id: "person-b", display_name: "Алина" }];
  await page.route("**/api/**", route => {
    const responses: Record<string, unknown> = {
      "/api/auth/me": { user: { id } },
      "/api/couples/mine": { couple, members },
      "/api/profile": { profile: { id, displayName: "Саша" } },
      "/api/couples/entries": { entries: [] },
      "/api/home/summary": {
        couple, daysTogether: 365, daysFromRelationshipStart: true,
        nextEvents: [{ id: "date", title: "Ужин вдвоём", startsAt: "2027-01-10T16:00:00Z", allDay: false }],
      },
    };
    return route.fulfill({ json: responses[new URL(route.request().url()).pathname] ?? {} });
  });

  await page.goto("/space");
  const classic = page.locator(".home-overview");
  await expect(classic).toBeVisible();
  for (const design of ["night", "editorial", "today", "classic"]) {
    await page.locator(".bottom-nav").getByText("Профиль").click();
    await page.getByRole("button", { name: "Настройки аккаунта" }).click();
    await page.locator(`input[name="home-design"][value="${design}"]`).check();
    await page.locator(".bottom-nav").getByText("Главная").click();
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
    if (design === "night") {
      id = "person-b";
      await page.reload();
      await expect(classic).toBeVisible();
      id = "person-a";
      await page.reload();
      await expect(page.locator("main")).toHaveAttribute("data-home-design", "night");
    }
  }
});
