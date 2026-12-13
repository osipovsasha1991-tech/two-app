import { randomBytes, randomUUID } from "node:crypto";
import { expect, test, type BrowserContext } from "@playwright/test";
import sharp from "sharp";

const appOrigin = process.env.TWO_E2E_APP_URL;
const mailpitOrigin = process.env.TWO_E2E_MAILPIT_URL;
const workerSecret = process.env.NOTIFICATION_WORKER_SECRET;

if (!appOrigin || !mailpitOrigin || !workerSecret) {
  throw new Error("Local E2E application, Mailpit, and worker settings are required.");
}

type JsonRecord = Record<string, unknown>;

function asRecord(value: unknown): JsonRecord {
  return value && typeof value === "object" && !Array.isArray(value) ? value as JsonRecord : {};
}

async function api(
  context: BrowserContext,
  method: string,
  path: string,
  body?: unknown,
  expectedStatus = 200,
  extraHeaders: Record<string, string> = {},
) {
  const response = await context.request.fetch(`${appOrigin}${path}`, {
    method,
    ...(body === undefined ? {} : { data: body }),
    headers: { origin: appOrigin as string, ...extraHeaders },
    timeout: 20_000,
  });
  expect(response.status(), `${method} ${path}`).toBe(expectedStatus);
  const contentType = response.headers()["content-type"] ?? "";
  const data = contentType.includes("application/json") ? await response.json() as JsonRecord : {};
  return { response, data };
}

async function waitForMailToken(email: string): Promise<string> {
  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline) {
    const listResponse = await fetch(`${mailpitOrigin}/api/v1/messages?limit=100`, { signal: AbortSignal.timeout(3000) });
    if (listResponse.ok) {
      const payload = await listResponse.json() as { messages?: JsonRecord[] };
      const summary = (payload.messages ?? []).find((message) => JSON.stringify(message).includes(email));
      const id = summary?.ID ?? summary?.Id ?? summary?.id;
      if (typeof id === "string") {
        const detailResponse = await fetch(`${mailpitOrigin}/api/v1/message/${encodeURIComponent(id)}`, { signal: AbortSignal.timeout(3000) });
        if (detailResponse.ok) {
          const serialized = JSON.stringify(await detailResponse.json());
          const token = serialized.match(/token=([a-f0-9]{64})/u)?.[1];
          if (token) return token;
        }
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error("Mailpit did not capture the expected local auth email before the timeout.");
}

async function registerAndVerify(context: BrowserContext, displayName: string) {
  const email = `two-e2e-${randomUUID()}@example.invalid`;
  const password = "E2e!test-pass-123";
  const checked = await api(context, "POST", "/api/auth/check-email", { email }, 200);
  expect(checked.data.accountExists).toBe(false);
  await api(context, "POST", "/api/auth/register", { email, password, displayName }, 202);
  await api(context, "POST", "/api/auth/resend-verification", { email }, 200);
  const token = await waitForMailToken(email);
  await api(context, "POST", "/api/auth/verify-email", { token }, 200);
  const me = await api(context, "GET", "/api/auth/me", undefined, 200);
  expect(Boolean(me.data.user ?? me.data.id)).toBe(true);
  return { email, password };
}

async function uploadPhoto(context: BrowserContext, options: {
  albumId: string;
  visibility?: "shared" | "private";
  confirmShare?: boolean;
  bytes: Buffer;
  name: string;
}) {
  const request = await api(context, "POST", "/api/couples/photos", {
    action: "upload",
    contentType: "image/png",
    albumId: options.albumId,
    ...(options.visibility ? { visibility: options.visibility } : {}),
    ...(options.confirmShare ? { confirmShare: true } : {}),
  }, 200);
  const upload = request.data as { id: string; url: string; fields: Record<string, string>; visibility: string };
  expect(typeof upload.id).toBe("string");
  expect(upload.visibility).toBe(options.visibility ?? "shared");

  const form = new FormData();
  for (const [key, value] of Object.entries(upload.fields)) form.append(key, value);
  const blobBytes = new ArrayBuffer(options.bytes.byteLength);
  new Uint8Array(blobBytes).set(options.bytes);
  form.append("file", new Blob([blobBytes], { type: "image/png" }), options.name);
  const stored = await fetch(upload.url, { method: "POST", body: form, redirect: "error", signal: AbortSignal.timeout(20_000) });
  expect([200, 201, 204]).toContain(stored.status);

  await api(context, "POST", "/api/couples/photos", { action: "complete", id: upload.id, caption: options.name }, 201);
  return upload.id;
}

test("two-user auth, pair data, media, travel, notifications, persistence and responsive home", async ({ page, browser }, testInfo) => {
  test.setTimeout(180_000);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "onLine", { configurable: true, get: () => true });
  });
  const owner = page.context();
  const partner = await browser.newContext({ baseURL: appOrigin, ignoreHTTPSErrors: true, locale: "ru-RU", timezoneId: "Europe/Moscow", serviceWorkers: "block" });
  const otherUser = await browser.newContext({ baseURL: appOrigin, ignoreHTTPSErrors: true, locale: "ru-RU", timezoneId: "Europe/Moscow", serviceWorkers: "block" });

  try {
    const health = await api(owner, "GET", "/api/health", undefined, 204);
    expect(health.response.headers()["cache-control"]).toContain("no-store");
    const readiness = await api(owner, "GET", "/api/health/readiness", undefined, 204);
    expect(readiness.response.status()).toBe(204);

    const first = await registerAndVerify(owner, "TWO E2E One");
    await api(owner, "POST", "/api/auth/logout", {}, 200);
    const badLogin = await api(owner, "POST", "/api/auth/login", { email: first.email, password: "wrong-password" }, 401);
    expect(Boolean(badLogin.data.success)).toBe(false);
    await api(owner, "POST", "/api/auth/login", { email: first.email, password: first.password }, 200);

    const forgot = await api(owner, "POST", "/api/auth/forgot-password", { email: first.email }, 200);
    expect(forgot.data.success).toBe(true);
    const resetToken = await waitForMailToken(first.email);
    const newPassword = "E2e!reset-pass-456";
    await api(owner, "POST", "/api/auth/reset-password", { token: resetToken, password: newPassword }, 200);
    await api(owner, "GET", "/api/auth/me", undefined, 401);
    await api(owner, "POST", "/api/auth/login", { email: first.email, password: newPassword }, 200);
    const accountCheck = await api(owner, "POST", "/api/auth/check-email", { email: first.email }, 200);
    expect(accountCheck.data.accountExists).toBe(true);

    const space = await api(owner, "POST", "/api/couples/create", { name: "TWO E2E shared space" }, 201);
    const coupleId = String(asRecord(space.data.couple).id ?? "");
    const inviteLink = String(asRecord(space.data.invite).link ?? "");
    expect(/^[0-9a-f-]{36}$/iu.test(coupleId)).toBe(true);
    const inviteToken = new URL(inviteLink).pathname.split("/").at(-1) ?? "";
    expect(/^[a-f0-9]{64}$/u.test(inviteToken)).toBe(true);

    const second = await registerAndVerify(partner, "TWO E2E Two");
    expect(second.email.endsWith("@example.invalid")).toBe(true);
    await api(partner, "POST", "/api/couples/join", { token: inviteToken }, 200);
    const sharedCouple = await api(partner, "GET", "/api/couples/mine", undefined, 200);
    expect(Boolean(sharedCouple.data.couple ?? sharedCouple.data.id ?? sharedCouple.data.members)).toBe(true);

    const relationshipStart = new Date(Date.now() - 3 * 365 * 86400_000).toISOString().slice(0, 10);
    await api(owner, "PATCH", "/api/profile", { displayName: "TWO E2E One", birthday: "1992-11-01", birthdayVisibility: "partner" }, 200);
    await api(partner, "PATCH", "/api/profile", { displayName: "TWO E2E Two", birthday: "1994-11-02", birthdayVisibility: "partner" }, 200);
    const savedMilestone = await api(owner, "POST", "/api/couples/milestones", {
      kind: "relationship_start", title: "TWO E2E relationship", date: relationshipStart,
      showInCalendar: true, showOnHome: true,
    }, 201);
    const milestoneId = String(asRecord(savedMilestone.data.date).id ?? "");
    const savedMilestones = await api(owner, "GET", "/api/couples/milestones", undefined, 200);
    expect((savedMilestones.data.dates as JsonRecord[]).some((item) => item.id === milestoneId && item.eventDate === relationshipStart)).toBe(true);

    const plannedEvent = await api(owner, "POST", "/api/calendar/events", {
      scope: "couple", title: "TWO E2E calendar event", description: "Synthetic local test",
      startsAt: "2026-12-31T12:00:00.000Z", allDay: false, category: "other",
      timeZone: "Europe/Moscow", recurrence: { frequency: "none", interval: 1 }, reminders: [],
    }, 201);
    const plannedEventId = String(asRecord(plannedEvent.data.event).id ?? "");
    expect(/^[0-9a-f-]{36}$/iu.test(plannedEventId)).toBe(true);

    const trip = await api(owner, "POST", "/api/couples/trips", {
      title: "TWO E2E winter trip", country: "Россия", cities: ["Москва", "Санкт-Петербург"],
      startsOn: "2026-12-30", endsOn: "2027-01-04", description: "Synthetic date-boundary test", status: "planned",
    }, 201);
    const tripId = String(asRecord(trip.data.trip).id ?? "");
    expect(String(asRecord(trip.data.trip).startsOn).slice(0, 10)).toBe("2026-12-30");
    expect(String(asRecord(trip.data.trip).endsOn).slice(0, 10)).toBe("2027-01-04");

    const itinerary = await api(owner, "POST", "/api/couples/trips/items", {
      type: "itinerary", tripId, title: "TWO E2E New Year route", tripDate: "2026-12-31", startsAt: "12:00",
      location: "Санкт-Петербург", description: "Synthetic itinerary", url: "",
    }, 201);
    expect(String(asRecord(itinerary.data.item).tripDate).slice(0, 10)).toBe("2026-12-31");

    const booking = await api(owner, "POST", "/api/couples/trips/items", {
      type: "booking", tripId, bookingType: "lodging", title: "TWO E2E hotel",
      startsAt: "2026-12-30T14:00:00.000Z", endsAt: "2027-01-04T10:00:00.000Z",
      address: "Local test only", reference: "E2E", amount: "1000", currency: "RUB", url: "", status: "planned",
    }, 201);
    const bookingId = String(asRecord(booking.data.item).id ?? "");
    expect(/^[0-9a-f-]{36}$/iu.test(bookingId)).toBe(true);

    const pdf = Buffer.from("%PDF-1.4\n% TWO local synthetic attachment\n1 0 obj<</Type/Catalog>>endobj\n%%EOF\n", "ascii");
    const attachmentResponse = await owner.request.post(`${appOrigin}/api/couples/trips/bookings/${bookingId}/attachments`, {
      headers: { origin: appOrigin },
      multipart: { file: { name: "two-e2e-synthetic.pdf", mimeType: "application/pdf", buffer: pdf } },
      timeout: 20_000,
    });
    expect(attachmentResponse.status(), "POST booking attachment").toBe(201);
    const attachmentData = await attachmentResponse.json() as JsonRecord;
    const attachmentId = String(asRecord(attachmentData.attachment).id ?? "");
    expect(/^[0-9a-f-]{36}$/iu.test(attachmentId)).toBe(true);
    const attachmentList = await api(owner, "GET", `/api/couples/trips/bookings/${bookingId}/attachments`, undefined, 200);
    expect((attachmentList.data.attachments as JsonRecord[]).some((item) => item.id === attachmentId)).toBe(true);
    const download = await owner.request.get(`${appOrigin}/api/couples/trips/attachments/${attachmentId}?download=1`);
    expect(download.status(), "GET booking attachment").toBe(200);
    expect(Buffer.from(await download.body())).toEqual(pdf);

    const task = await api(owner, "POST", "/api/couples/trips/items", {
      type: "task", mode: "create", tripId, title: "TWO E2E packing task", description: "Synthetic task",
      dueDate: "2026-12-31", priority: "high", assignee: "both", reminderDaysBefore: 0,
    }, 201);
    expect(asRecord(task.data.task).title).toBe("TWO E2E packing task");

    const expense = await api(owner, "POST", "/api/couples/finance", {
      kind: "expense", title: "TWO E2E shared expense", amount: "1250.00", currency: "RUB",
      category: "Путешествие", paidOn: "2026-12-12", splitMethod: "equal", tripId,
      comment: "Synthetic local test",
    }, 201);
    expect(/^[0-9a-f-]{36}$/iu.test(String(expense.data.id ?? ""))).toBe(true);

    const tripState = await api(owner, "GET", "/api/couples/trips", undefined, 200);
    const savedTrip = (tripState.data.trips as JsonRecord[]).find((item) => item.id === tripId);
    expect(String(savedTrip?.startsOn).slice(0, 10)).toBe("2026-12-30");
    expect(String(savedTrip?.endsOn).slice(0, 10)).toBe("2027-01-04");
    expect((tripState.data.tasks as JsonRecord[]).some((item) => item.id === asRecord(task.data.task).id)).toBe(true);
    await api(owner, "GET", "/api/couples/finance", undefined, 200);

    const album = await api(owner, "POST", "/api/couples/albums", {
      title: "TWO E2E shared album", description: "Synthetic local album", startsOn: null, endsOn: null, visibility: "shared",
    }, 201);
    const privateAlbum = await api(owner, "POST", "/api/couples/albums", {
      title: "TWO E2E private album", description: "Synthetic local private album", startsOn: null, endsOn: null, visibility: "private",
    }, 201);
    const png = await sharp({ create: { width: 96, height: 64, channels: 3, background: "#456" } }).png().toBuffer();
    const sharedPhotoId = await uploadPhoto(owner, {
      albumId: String(asRecord(album.data.album).id), confirmShare: true, bytes: png, name: "two-e2e-shared.png",
    });
    const privatePhotoId = await uploadPhoto(owner, {
      albumId: String(asRecord(privateAlbum.data.album).id), visibility: "private", bytes: png, name: "two-e2e-private.png",
    });
    const ownerPhotos = await api(owner, "GET", "/api/couples/photos", undefined, 200);
    expect((ownerPhotos.data.photos as JsonRecord[]).some((item) => item.id === sharedPhotoId && item.visibility === "shared")).toBe(true);
    expect((ownerPhotos.data.photos as JsonRecord[]).some((item) => item.id === privatePhotoId && item.visibility === "private")).toBe(true);
    const partnerPhotos = await api(partner, "GET", "/api/couples/photos", undefined, 200);
    expect((partnerPhotos.data.photos as JsonRecord[]).some((item) => item.id === sharedPhotoId)).toBe(true);
    expect((partnerPhotos.data.photos as JsonRecord[]).some((item) => item.id === privatePhotoId)).toBe(false);
    const deniedPrivatePhoto = await partner.request.get(`${appOrigin}/api/couples/photos/${privatePhotoId}`);
    expect(deniedPrivatePhoto.status(), "private photo must remain private to its owner").toBe(404);
    const sharedPhoto = await partner.request.get(`${appOrigin}/api/couples/photos/${sharedPhotoId}`);
    expect(sharedPhoto.status(), "shared photo must be available to the other member").toBe(200);
    expect(sharedPhoto.headers()["content-type"]).toMatch(/^image\//u);

    const calendar = await api(owner, "GET", "/api/calendar/events?from=2026-12-01T00%3A00%3A00.000Z&to=2027-01-15T00%3A00%3A00.000Z", undefined, 200);
    const calendarEvents = calendar.data.events as JsonRecord[];
    expect(calendarEvents.some((item) => item.id === plannedEventId)).toBe(true);
    expect(calendarEvents.some((item) => item.title === "TWO E2E winter trip" && String(item.startsAt).startsWith("2026-12-30"))).toBe(true);
    const relationshipCalendarDiagnostics = calendarEvents.filter((item) => item.category === "relationship")
      .map((item) => ({ date: String(item.startsAt).slice(0, 10), generatedTitle: String(item.title).startsWith("Вашим отношениям ") }));
    expect(calendarEvents.some((item) => item.category === "relationship"
      && String(item.title).startsWith("Вашим отношениям ")
      && String(item.startsAt).startsWith(`2026-${relationshipStart.slice(5)}`)), JSON.stringify(relationshipCalendarDiagnostics)).toBe(true);

    const summary = await api(owner, "GET", "/api/home/summary", undefined, 200);
    expect(summary.data.daysFromRelationshipStart).toBe(true);
    expect(typeof summary.data.daysTogether).toBe("number");
    expect(Number(summary.data.daysTogether)).toBeGreaterThan(0);
    expect(summary.data.relationshipDuration).toMatchObject({ years: expect.any(Number), months: expect.any(Number), days: expect.any(Number) });
    expect(summary.data.errors ?? []).not.toContain("relationship");
    expect(summary.data.errors ?? []).not.toContain("nextEvents");

    const pushEvent = await api(owner, "POST", "/api/calendar/events", {
      scope: "couple", title: "TWO E2E push reminder", description: "Synthetic notification delivery",
      startsAt: new Date(Date.now() + 60_000).toISOString(), allDay: false, category: "other",
      timeZone: "Europe/Moscow", recurrence: { frequency: "none", interval: 1 }, reminders: [5],
    }, 201);
    expect(typeof asRecord(pushEvent.data.event).id).toBe("string");
    const settings = { eventsEnabled: true, birthdaysEnabled: true, anniversariesEnabled: true, travelEnabled: true, tasksEnabled: true, timeZone: "Europe/Moscow", quietHoursStart: null, quietHoursEnd: null };
    await api(owner, "POST", "/api/notifications", { action: "settings", settings }, 200);
    const p256dh = randomBytes(65).toString("base64url");
    const auth = randomBytes(16).toString("base64url");
    const pushEndpointId = randomUUID();
    await api(owner, "POST", "/api/notifications/push-subscription", {
      subscription: { endpoint: `http://push-sink:8765/push/${pushEndpointId}`, keys: { p256dh, auth } },
    }, 200);
    const ownerNotifications = await api(owner, "GET", "/api/notifications", undefined, 200);
    expect(Array.isArray(ownerNotifications.data.notifications)).toBe(true);
    const worker = await api(owner, "POST", "/api/internal/notification-delivery", undefined, 200, { authorization: `Bearer ${workerSecret}` });
    expect(worker.data.ok).toBe(true);
    await expect.poll(async () => (await fetch(`http://push-sink:8765/received/${pushEndpointId}`)).status, { timeout: 10_000 }).toBe(204);
    const partnerNotifications = await api(partner, "GET", "/api/notifications", undefined, 200);
    expect((partnerNotifications.data.notifications as JsonRecord[]).some((item) => item.title === "Партнёр добавил общее событие")).toBe(true);

    const third = await registerAndVerify(otherUser, "TWO E2E Other Pair");
    const replay = await api(otherUser, "POST", "/api/couples/join", { token: inviteToken }, 404);
    expect(Boolean(replay.data.success)).toBe(false);
    await api(otherUser, "POST", "/api/couples/create", { name: "TWO E2E isolated space" }, 201);
    const isolatedPhotos = await api(otherUser, "GET", "/api/couples/photos", undefined, 200);
    expect((isolatedPhotos.data.photos as JsonRecord[]).length).toBe(0);
    const isolatedTrips = await api(otherUser, "GET", "/api/couples/trips", undefined, 200);
    expect((isolatedTrips.data.trips as JsonRecord[]).length).toBe(0);
    const isolatedPhoto = await otherUser.request.get(`${appOrigin}/api/couples/photos/${sharedPhotoId}`);
    expect(isolatedPhoto.status(), "different pair must not fetch another pair's image").toBe(404);
    expect(third.email.endsWith("@example.invalid")).toBe(true);

    const tripAfterRefresh = await api(owner, "GET", "/api/couples/trips", undefined, 200);
    expect((tripAfterRefresh.data.trips as JsonRecord[]).some((item) => item.id === tripId)).toBe(true);
    await api(owner, "POST", "/api/auth/logout", {}, 200);
    await api(owner, "GET", "/api/auth/me", undefined, 401);
    await api(owner, "POST", "/api/auth/login", { email: first.email, password: newPassword }, 200);
    await api(owner, "GET", "/api/auth/me", undefined, 200);

    await page.goto(`${appOrigin}/space`);
    await expect(page.locator("main.app-shell")).toBeVisible();
    await expect(page.locator(".days-card h2", { hasText: "Дней вместе" })).toBeVisible();
    const featureGrid = page.locator(".home-feature-grid");
    const daysCard = featureGrid.locator(":scope > .days-card");
    const nextCard = featureGrid.locator(':scope > section[aria-label="Ближайшее событие"]');
    await expect(daysCard).toBeVisible();
    await expect(nextCard).toBeVisible();
    await expect(nextCard).not.toContainText("Не удалось загрузить ближайшее событие");
    const daysBounds = await daysCard.boundingBox();
    const nextBounds = await nextCard.boundingBox();
    const promptBounds = await page.locator(".home-actions-grid .create-event-prompt").boundingBox();
    expect(daysBounds && nextBounds && promptBounds).toBeTruthy();
    expect(await daysCard.evaluate((element) => element.compareDocumentPosition(element.parentElement?.querySelector('[aria-label="Ближайшее событие"]') as Node) & Node.DOCUMENT_POSITION_FOLLOWING)).toBeTruthy();
    if (testInfo.project.name === "chromium-desktop") {
      expect(Math.abs(nextBounds!.y - daysBounds!.y)).toBeLessThan(8);
    } else {
      expect(nextBounds!.y).toBeGreaterThanOrEqual(daysBounds!.y + daysBounds!.height - 1);
    }
    expect(promptBounds!.y).toBeGreaterThanOrEqual(nextBounds!.y + nextBounds!.height - 1);
    const viewport = await page.evaluate(() => ({ width: document.documentElement.clientWidth, scrollWidth: document.documentElement.scrollWidth }));
    expect(viewport.scrollWidth).toBeLessThanOrEqual(viewport.width + 1);
    await expect(page.getByText("Следующее событие", { exact: false })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`two-user-flow-${testInfo.project.name}.png`), fullPage: true });
    await page.reload();
    await expect(page.locator("main.app-shell")).toBeVisible();
    await expect(page.locator(".days-card h2", { hasText: "Дней вместе" })).toBeVisible();
    await page.locator('nav[aria-label="Основная навигация"] button').filter({ hasText: "Коллекция" }).click();
    await page.getByRole("button", { name: "Путешествия" }).click();
    await page.getByRole("button", { name: "TWO E2E winter trip" }).click();
    await page.getByRole("button", { name: "Воспоминания", exact: true }).click();
    await expect(page.getByRole("link", { name: "Все воспоминания" })).toBeVisible();
    await expect(page.getByRole("tablist", { name: "Разделы воспоминаний" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Добавить фото" })).toBeVisible();
    const tripAlbumId = String(savedTrip?.albumId ?? "");
    expect(/^[0-9a-f-]{36}$/iu.test(tripAlbumId)).toBe(true);
    await page.getByRole("button", { name: "Добавить фото", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Новая загрузка" })).toBeVisible();
    await expect(page.getByLabel("Альбом")).toHaveValue(tripAlbumId);
    await page.getByRole("button", { name: "Закрыть форму загрузки" }).click();
    await page.locator('nav[aria-label="Основная навигация"] button').filter({ hasText: "Профиль" }).click();
    await page.getByRole("button", { name: "Настройки аккаунта" }).click();
    await page.getByRole("button", { name: /^Уведомления/ }).click();
    const notificationDialog = page.getByRole("dialog", { name: "Ваши уведомления" });
    await expect(notificationDialog).toBeVisible();
    const markAllRead = notificationDialog.getByRole("button", { name: "Прочитать всё" });
    if (await markAllRead.isEnabled()) await markAllRead.click();
    await notificationDialog.getByRole("button", { name: "Закрыть уведомления" }).click();
    await expect(notificationDialog).toHaveCount(0);
    await page.getByRole("button", { name: "← Назад в профиль" }).click();
    await page.getByRole("tab", { name: "Мы" }).click();
    await expect(page.getByText("В паре уже два участника — приглашение недоступно.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Создать новое приглашение" })).toHaveCount(0);
  } finally {
    await otherUser.close();
    await partner.close();
  }
});
