import { expect, test, type Page } from "@playwright/test";
import sharp from "sharp";

type Upload = { id: string; visibility: string; confirmShare: boolean };

// Keep both the API and the signed storage form local to the test page.
async function openGallery(page: Page, interrupt: "invalid" | "limit" | "cancel") {
  const id = "11b9d260-8ccf-4128-8531-e1b862e75505";
  const couple = { id, name: "Двое" };
  const starts: Upload[] = [];
  const saved: string[] = [];
  let release = () => {};
  const paused = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/**", async route => {
    const request = route.request();
    const url = new URL(request.url());
    const json = (body: object, status = 200) => route.fulfill({ json: body, status });
    switch (url.pathname) {
      case "/api/health": return route.fulfill({ status: 204 });
      case "/api/auth/me": return json({ user: { id } });
      case "/api/couples/mine": return json({ couple, members: [] });
      case "/api/couples/entries": return json({ entries: [] });
      case "/api/couples/shopping-lists": return json({ lists: [] });
      case "/api/profile": return json({ profile: { id, displayName: "Саша" } });
      case "/api/home/summary": return json({ couple, nextEvents: [] });
      case "/api/calendar/events": return json({ events: [] });
      case "/api/couples/albums": return json({ albums: [] });
      case "/api/test-gallery-transfer":
        if (starts.length === 6 && interrupt === "cancel") await paused;
        return route.fulfill({ status: 204 });
      case "/api/couples/photos": {
        if (request.method() === "GET") return json({ photos: [], nextCursor: null });
        const body = request.postDataJSON();
        if (body.action === "upload") {
          starts.push(body);
          if (starts.length === 6 && interrupt === "limit") return json({}, 429);
          return json({ id: body.id, url: url.origin + "/api/test-gallery-transfer", fields: {} });
        }
        if (body.action === "complete") {
          if (starts.length === 6 && interrupt === "invalid") return json({ error: "Ошибка снимка." }, 400);
          saved.push(body.id);
        }
        return json({ success: true });
      }
      default: return json({});
    }
  });
  await page.goto("/space?tab=memories");
  await page.getByRole("button", { name: "Добавить фото", exact: true }).first().click();
  const form = page.getByRole("form", { name: "Новая загрузка" });
  const buffer = await sharp({ create: { width: 20, height: 20, channels: 3, background: "#354" } }).png().toBuffer();
  await form.locator("#couple-photo-file").setInputFiles(Array.from({ length: 12 }, (_, i) =>
    ({ name: "image-" + i + ".png", mimeType: "image/png", buffer })));
  await expect(form.getByText(/Выбрано · 12/)).toBeVisible();
  await expect(form.locator("img")).toHaveCount(5);
  return { form, starts, saved, release };
}

test("one confirmation covers three batches and retry only resends the rejected photo", async ({ page }) => {
  const { form, starts, saved } = await openGallery(page, "invalid");
  const confirm = page.getByRole("dialog").getByRole("button", { name: "Загрузить фото", exact: true });
  await form.getByRole("button", { name: "Загрузить фотографии" }).click();
  await expect(confirm).toBeVisible();
  expect(starts).toHaveLength(0);
  await confirm.click();
  await expect(page.getByText(/Сохранено 11 из 12/)).toBeVisible();
  expect(starts).toHaveLength(12);
  expect(saved).toHaveLength(11);
  await form.getByRole("button", { name: "Повторить загрузку оставшихся" }).click();
  await confirm.click();
  await expect(form).toBeHidden();
  expect(starts.every(item => item.visibility === "shared" && item.confirmShare)).toBe(true);
  expect(starts).toHaveLength(13);
  expect(starts[12].id).toBe(starts[5].id);
  expect(new Set(saved).size).toBe(12);
});

for (const reason of ["limit", "cancel"] as const) {
  test("resume only the remaining private photos after " + reason, async ({ page }) => {
    const { form, starts, saved, release } = await openGallery(page, reason);
    await form.getByRole("combobox", { name: "Доступ", exact: true }).selectOption("private");
    await form.getByRole("button", { name: "Загрузить фотографии" }).click();
    if (reason === "cancel") {
      try {
        await expect(form.getByText(/Показана партия 2 из 3/)).toBeVisible();
        await expect.poll(() => starts.length).toBe(6);
        await form.getByRole("button", { name: "Отменить текущую загрузку" }).click();
        await expect(page.getByText(/Загрузка остановлена/)).toBeVisible();
      } finally { release(); }
    } else await expect(page.getByText(/Достигнут часовой лимит/)).toBeVisible();
    expect(saved).toHaveLength(5);
    expect(starts).toHaveLength(6);
    await form.getByRole("button", { name: "Повторить загрузку оставшихся" }).click();
    await expect(form).toBeHidden();
    expect(starts.every(item => item.visibility === "private" && !item.confirmShare)).toBe(true);
    expect(starts[6].id).toBe(starts[5].id);
    expect(saved).toHaveLength(12);
    expect(new Set(saved).size).toBe(12);
  });
}
