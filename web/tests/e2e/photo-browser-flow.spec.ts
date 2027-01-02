import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test, type BrowserContext, type Page, type Request } from "@playwright/test";
import sharp from "sharp";
import { closeDialogAndWaitForHistory } from "./dialog-history";

const appOrigin = process.env.TWO_E2E_APP_URL;
const mailpitOrigin = process.env.TWO_E2E_MAILPIT_URL;
if (!appOrigin || !mailpitOrigin) throw new Error("Local E2E application and Mailpit settings are required.");

type JsonRecord = Record<string, unknown>;
function record(value: unknown): JsonRecord { return value && typeof value === "object" && !Array.isArray(value) ? value as JsonRecord : {}; }

async function api(context: BrowserContext, method: string, path: string, body?: unknown, expectedStatus = 200) {
  const response = await context.request.fetch(`${appOrigin}${path}`, {
    method,
    ...(body === undefined ? {} : { data: body }),
    headers: { origin: appOrigin as string },
    timeout: 20_000,
  });
  expect(response.status(), `${method} ${path}`).toBe(expectedStatus);
  const contentType = response.headers()["content-type"] ?? "";
  return { response, data: contentType.includes("application/json") ? await response.json() as JsonRecord : {} };
}

async function mailToken(email: string) {
  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline) {
    const list = await fetch(`${mailpitOrigin}/api/v1/messages?limit=100`, { signal: AbortSignal.timeout(3000) });
    if (list.ok) {
      const payload = await list.json() as { messages?: JsonRecord[] };
      const summary = (payload.messages ?? []).find((message) => JSON.stringify(message).includes(email));
      const id = summary?.ID ?? summary?.Id ?? summary?.id;
      if (typeof id === "string") {
        const detail = await fetch(`${mailpitOrigin}/api/v1/message/${encodeURIComponent(id)}`, { signal: AbortSignal.timeout(3000) });
        if (detail.ok) {
          const serialized = JSON.stringify(await detail.json());
          const token = serialized.match(/token=([a-f0-9]{64})/u)?.[1];
          if (token) return token;
        }
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error("Mailpit did not capture the expected local auth email before the timeout.");
}

async function registerAndVerify(context: BrowserContext, name: string) {
  const email = `photo-e2e-${randomUUID()}@example.invalid`;
  const password = "E2e!photo-test-123";
  const checked = await api(context, "POST", "/api/auth/check-email", { email });
  expect(checked.data.accountExists).toBe(false);
  await api(context, "POST", "/api/auth/register", { email, password, displayName: name }, 202);
  await api(context, "POST", "/api/auth/resend-verification", { email });
  await api(context, "POST", "/api/auth/verify-email", { token: await mailToken(email) });
  const me = await api(context, "GET", "/api/auth/me");
  expect(Boolean(me.data.user ?? me.data.id)).toBe(true);
  return email;
}

async function uploadFromBrowser(context: BrowserContext, page: Page, albumId: string, image: {
  bytes: Buffer; contentType: "image/jpeg" | "image/png" | "image/webp" | "image/heic" | "image/heif"; name: string;
}, visibility: "shared" | "private" = "shared") {
  const initiated = await api(context, "POST", "/api/couples/photos", {
    action: "upload", contentType: image.contentType, albumId,
    ...(visibility === "shared" ? { confirmShare: true } : { visibility }),
  });
  const upload = initiated.data as { id: string; url: string; fields: Record<string, string>; visibility: string };
  expect(upload.visibility).toBe(visibility);
  const signedUrl = new URL(upload.url);
  expect(signedUrl.origin).toBe(appOrigin);
  expect(signedUrl.hostname).toBe("two.test");
  expect(signedUrl.pathname === "/two-local-integration" || signedUrl.pathname.startsWith("/two-local-integration/")).toBe(true);

  const posted = await page.evaluate(async ({ url, fields, bytesBase64, contentType, name }) => {
    const form = new FormData();
    for (const [key, value] of Object.entries(fields)) form.append(key, value);
    const bytes = Uint8Array.from(atob(bytesBase64), (character) => character.charCodeAt(0));
    form.append("file", new Blob([bytes], { type: contentType }), name);
    try {
      const response = await fetch(url, { method: "POST", body: form, credentials: "omit", cache: "no-store", redirect: "error" });
      return { status: response.status, origin: new URL(response.url).origin };
    } catch {
      return { status: 0, origin: "network-error" };
    }
  }, { url: upload.url, fields: upload.fields, bytesBase64: image.bytes.toString("base64"), contentType: image.contentType, name: image.name });
  expect(posted.origin).toBe(appOrigin);
  expect([200, 201, 204], "browser upload through same-origin private S3 route").toContain(posted.status);
  await api(context, "POST", "/api/couples/photos", { action: "complete", id: upload.id, caption: image.name }, 201);
  return upload.id;
}

async function decode(page: Page, src: string) {
  return page.evaluate(async (url) => {
    const image = new Image();
    image.src = url;
    try {
      await image.decode();
      return { ok: true, width: image.naturalWidth, height: image.naturalHeight, origin: new URL(image.currentSrc).origin };
    } catch {
      return { ok: false, width: image.naturalWidth, height: image.naturalHeight, origin: "decode-error" };
    }
  }, src);
}

test("private same-origin photo storage uploads and decodes JPEG, PNG, WebP, HEIC and HEIF", async ({ page, browser }) => {
  test.setTimeout(180_000);
  const owner = page.context();
  const partner = await browser.newContext({ baseURL: appOrigin, ignoreHTTPSErrors: true, locale: "ru-RU", timezoneId: "Europe/Moscow", serviceWorkers: "block" });
  const partnerPage = await partner.newPage();
  const storageResponses: Array<{ status: number; path: string }> = [];
  const storageFailures: string[] = [];
  const intentionallyAbortedStorageRequests = new WeakSet<Request>();
  let expectedPhotoFailurePath: string | null = null;
  let intentionalPhotoFailureCount = 0;
  const securityConsoleErrors: string[] = [];
  for (const target of [page, partnerPage]) {
    target.on("response", (response) => {
      const url = new URL(response.url());
      if (url.pathname.startsWith("/two-local-integration/")) storageResponses.push({ status: response.status(), path: url.pathname });
    });
    target.on("requestfailed", (request) => {
      const requestPath = new URL(request.url()).pathname;
      if (intentionallyAbortedStorageRequests.has(request)) {
        intentionallyAbortedStorageRequests.delete(request);
        intentionalPhotoFailureCount += 1;
      } else if (requestPath.startsWith("/two-local-integration/")) storageFailures.push("storage request failed");
      else if (expectedPhotoFailurePath === requestPath) intentionalPhotoFailureCount += 1;
    });
    target.on("console", (message) => {
      if (message.type() !== "error") return;
      if (/two-local-integration|two\.test|content security policy|mixed content|cors/iu.test(message.text())) securityConsoleErrors.push("browser security or storage console error");
    });
  }

  try {
    await registerAndVerify(owner, "Photo E2E One");
    const created = await api(owner, "POST", "/api/couples/create", { name: "TWO photo browser flow" }, 201);
    const couple = record(created.data.couple);
    const inviteLink = String(record(created.data.invite).link ?? "");
    const inviteToken = new URL(inviteLink).pathname.split("/").at(-1) ?? "";
    expect(/^[0-9a-f]{64}$/u.test(inviteToken)).toBe(true);

    await registerAndVerify(partner, "Photo E2E Two");
    await api(partner, "POST", "/api/couples/join", { token: inviteToken });
    const sharedAlbumResult = await api(owner, "POST", "/api/couples/albums", { title: "TWO browser photo album", description: "Synthetic browser test", startsOn: null, endsOn: null, visibility: "shared" }, 201);
    const privateAlbumResult = await api(owner, "POST", "/api/couples/albums", { title: "TWO browser private album", description: "Synthetic browser test", startsOn: null, endsOn: null, visibility: "private" }, 201);
    const sharedAlbumId = String(record(sharedAlbumResult.data.album).id ?? "");
    const privateAlbumId = String(record(privateAlbumResult.data.album).id ?? "");
    expect(String(couple.id ?? "")).not.toBe("");
    await page.goto(`${appOrigin}/space`);
    await expect(page.locator("main.app-shell")).toBeVisible();

    const baseImage = sharp({ create: { width: 96, height: 64, channels: 3, background: "#456" } });
    const images = [
      { bytes: await baseImage.clone().jpeg().toBuffer(), contentType: "image/jpeg" as const, name: "two-photo-jpeg.jpg" },
      { bytes: await baseImage.clone().png().toBuffer(), contentType: "image/png" as const, name: "two-photo-png.png" },
      { bytes: await baseImage.clone().webp().toBuffer(), contentType: "image/webp" as const, name: "two-photo-webp.webp" },
      { bytes: await readFile("tests/fixtures/heic/basic-8bit-srgb.heic"), contentType: "image/heic" as const, name: "two-photo-heic.heic" },
      { bytes: await readFile("tests/fixtures/heic/generic-mif1-brand.heif"), contentType: "image/heif" as const, name: "two-photo-heif.heif" },
    ];
    const sharedIds: string[] = [];
    for (const image of images) sharedIds.push(await uploadFromBrowser(owner, page, sharedAlbumId, image));
    const privateId = await uploadFromBrowser(owner, page, privateAlbumId, { ...images[1], name: "two-photo-private.png" }, "private");

    for (const id of sharedIds) {
      for (const variant of ["thumbnail", "full"] as const) {
        const decoded = await decode(page, `/api/couples/photos/${id}?variant=${variant}`);
        expect(decoded.ok, `${variant} image must decode`).toBe(true);
        expect(decoded.width).toBeGreaterThan(0);
        expect(decoded.height).toBeGreaterThan(0);
        expect(decoded.origin).toBe(appOrigin);
      }
    }

    const home = await api(owner, "GET", "/api/home/summary");
    const recent = (home.data.recentMemories as JsonRecord[] | undefined) ?? [];
    expect(home.data.memoryPeriod).toBe("random");
    expect(recent).toHaveLength(3);
    expect(new Set(recent.map(photo => photo.id)).size).toBe(3);
    for (const photo of recent) expect([...sharedIds, privateId]).toContain(photo.id);
    await page.reload();
    await expect(page.locator("main.app-shell")).toBeVisible();
    // Reload samples the library again. Check the rendered selection, not the previous draw.
    const homeImages = page.locator('[data-space-tab="home"] img[alt^="two-photo-"]');
    await expect(homeImages).toHaveCount(3);
    for (const homeImage of await homeImages.all()) {
      await expect(homeImage).toBeVisible();
      await homeImage.scrollIntoViewIfNeeded();
      expect(await homeImage.evaluate(async (image: HTMLImageElement) => { await image.decode(); return image.naturalWidth; })).toBeGreaterThan(0);
    }

    await page.locator('nav[aria-label="Основная навигация"] button').filter({ hasText: "Фото" }).click();
    await expect(page.getByRole("heading",{name:"Фотолента"})).toBeVisible();
    await expect(page.getByRole("group",{name:"Альбомы",exact:true})).toContainText("TWO browser photo album");
    const galleryImage = page.locator('[data-space-tab="memories"] img[alt="two-photo-jpeg.jpg"]');
    await expect(galleryImage).toBeVisible();
    await galleryImage.scrollIntoViewIfNeeded();
    expect(await galleryImage.evaluate(async (image: HTMLImageElement) => { await image.decode(); return image.naturalWidth; })).toBeGreaterThan(0);
    await page.getByRole("tab", { name: "Общие альбомы" }).click();
    await page.getByRole("button", { name: /TWO browser photo album/u }).click();
    const albumImage = page.locator('[data-space-tab="memories"] img[alt="two-photo-jpeg.jpg"]');
    await expect(albumImage).toBeVisible();
    await albumImage.scrollIntoViewIfNeeded();
    expect(await albumImage.evaluate(async (image: HTMLImageElement) => { await image.decode(); return image.naturalWidth; })).toBeGreaterThan(0);
    await page.getByRole("button", { name: "Открыть фотографию two-photo-jpeg.jpg" }).click();
    const original = page.getByRole("img", { name: "two-photo-jpeg.jpg" }).last();
    await expect(original).toBeVisible();
    await original.scrollIntoViewIfNeeded();
    expect(await original.evaluate(async (image: HTMLImageElement) => { await image.decode(); return image.naturalWidth; })).toBeGreaterThan(0);
    const photoDialog = page.getByRole("dialog", { name: "Воспоминание" });
    const closePhoto = photoDialog.getByRole("button", { name: "Закрыть окно" });
    await expect(closePhoto).toBeVisible();
    const viewport = page.viewportSize()!;
    for (const width of [320, 375, 390, 430, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      await photoDialog.evaluate((dialog) => { dialog.scrollTop = dialog.scrollHeight; });
      await expect.poll(() => closePhoto.evaluate((button) => {
        const bounds = button.getBoundingClientRect();
        const dialog = button.closest('[role="dialog"]')!;
        return {
          viewport: document.documentElement.clientWidth,
          page: document.documentElement.scrollWidth,
          overflow: dialog.scrollWidth - dialog.clientWidth,
          nested: [...dialog.querySelectorAll("*")].filter((child) =>
            /auto|scroll/.test(getComputedStyle(child).overflowY) && child.scrollHeight > child.clientHeight).length,
          canTap: button.contains(document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)),
        };
      }), { message: `Photo at ${width}px` }).toEqual({ viewport: width, page: width, overflow: 0, nested: 0, canTap: true });
    }
    await page.setViewportSize(viewport);
    await expect(closePhoto).toBeVisible();
    await photoDialog.evaluate((element) => { element.scrollTop = element.scrollHeight; });
    await expect(closePhoto).toBeInViewport();
    const closePhotoBounds = await closePhoto.boundingBox();
    expect(closePhotoBounds && closePhotoBounds.width >= 44 && closePhotoBounds.height >= 44).toBe(true);

    for (let cycle = 0; cycle < 3; cycle += 1) {
      if (cycle > 0) {
        await page.getByRole("button", { name: "Открыть фотографию two-photo-jpeg.jpg" }).click();
        await expect(photoDialog).toBeVisible();
      }
      await closeDialogAndWaitForHistory(page, async () => {
        if (cycle === 0) await page.goBack();
        else if (cycle === 1) {
          await photoDialog.evaluate((dialog) => { dialog.scrollTop = dialog.scrollHeight; });
          if (test.info().project.use.hasTouch) await closePhoto.tap({ timeout: 5000 });
          else await closePhoto.click({ timeout: 5000 });
        } else await page.keyboard.press("Escape");
      });
      await expect(photoDialog).toHaveCount(0);
      const memoriesTab = page.locator('nav[aria-label="Основная навигация"] button').filter({ hasText: "Фото" });
      await expect(memoriesTab).toHaveAttribute("aria-current", "page");
      await expect(memoriesTab).toBeVisible();
      await expect.poll(() => page.evaluate(() => document.body.style.overflow)).not.toBe("hidden");
    }
    // The document load precedes hydration and the gallery's album-specific fetch.
    const [restoredAlbum] = await Promise.all([
      page.waitForResponse((response) => {
        const url = new URL(response.url());
        const route = url.pathname === "/api/offline" ? new URL(url.searchParams.get("path") ?? "",url) : url;
        return route.pathname === "/api/couples/photos" && route.searchParams.get("albumId") === sharedAlbumId;
      }),
      page.reload(),
    ]);
    expect(restoredAlbum.status()).toBe(200);
    await expect(page.getByRole("heading", { name: "TWO browser photo album" })).toBeVisible();
    await page.getByRole("button", { name: "← Назад к альбомам" }).click();
    await expect(page.getByRole("tab", { name: "Общие альбомы" })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("button", { name: /TWO browser photo album/u })).toBeVisible();

    await partnerPage.goto(`${appOrigin}/space`);
    await expect(partnerPage.locator("main.app-shell")).toBeVisible();
    await partnerPage.locator('nav[aria-label="Основная навигация"] button').filter({ hasText: "Фото" }).click();
    const partnerImage = partnerPage.locator('[data-space-tab="memories"] img[alt="two-photo-jpeg.jpg"]');
    await expect(partnerImage).toBeVisible();
    await partnerImage.scrollIntoViewIfNeeded();
    expect(await partnerImage.evaluate(async (image: HTMLImageElement) => { await image.decode(); return image.naturalWidth; })).toBeGreaterThan(0);
    await expect(partnerPage.locator('img[alt="two-photo-private.png"]')).toHaveCount(0);
    const privateDenied = await partner.request.get(`${appOrigin}/api/couples/photos/${privateId}`);
    expect(privateDenied.status()).toBe(404);

    // Use an authenticated browser profile with no cached image, otherwise
    // reopening a thumbnail can correctly avoid the network entirely.
    const empty = await browser.newContext({baseURL:appOrigin,ignoreHTTPSErrors:true,serviceWorkers:"block",storageState:await owner.storageState()});
    try {
      const fresh=await empty.newPage();
      fresh.on("requestfailed",request=>{
        if(intentionallyAbortedStorageRequests.has(request)) intentionalPhotoFailureCount++;
      });
      const failingThumbnail = (url:URL) => {
        const route = url.pathname === "/api/offline" ? new URL(url.searchParams.get("path") ?? "",url) : url;
        return route.pathname === `/api/couples/photos/${sharedIds[0]}` && route.searchParams.get("variant") === "thumbnail";
      };
      expectedPhotoFailurePath = `/api/couples/photos/${sharedIds[0]}`;
      await fresh.route(failingThumbnail, async (route) => {
        intentionallyAbortedStorageRequests.add(route.request());
        await route.abort();
      });
      await fresh.goto(`${appOrigin}/space`);
      await fresh.locator('nav[aria-label="Основная навигация"] button').filter({ hasText: "Фото" }).click();
      const failingPhotoCard = fresh.getByRole("article",{name:"two-photo-jpeg.jpg",exact:true});
      await expect(failingPhotoCard).toBeVisible();
      await failingPhotoCard.scrollIntoViewIfNeeded();
      await expect.poll(() => intentionalPhotoFailureCount).toBe(1);
      const retry = fresh.getByRole("button", { name: "Повторить загрузку: two-photo-jpeg.jpg" });
      await expect(retry).toBeVisible();
      await retry.scrollIntoViewIfNeeded();
      await fresh.unroute(failingThumbnail);
      await retry.click();
      const retriedImage = fresh.locator('[data-space-tab="memories"] img[alt="two-photo-jpeg.jpg"]');
      await expect(retriedImage).toBeVisible();
      await retriedImage.scrollIntoViewIfNeeded();
      expect(await retriedImage.evaluate(async (image: HTMLImageElement) => { await image.decode(); return image.naturalWidth; })).toBeGreaterThan(0);
    } finally {await empty.close();}

    expect(storageFailures).toEqual([]);
    expect(intentionalPhotoFailureCount).toBe(1);
    expect(storageResponses.length).toBeGreaterThan(0);
    expect(storageResponses.some(({ status }) => status >= 400)).toBe(false);
    expect(storageResponses.some(({ status }) => status >= 200 && status < 300)).toBe(true);
    expect(securityConsoleErrors).toEqual([]);
  } finally {
    await partner.close();
  }
});
