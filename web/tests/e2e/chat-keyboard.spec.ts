import { expect, test, type Page } from "@playwright/test";
import { closeDialogAndWaitForHistory } from "./dialog-history";

const id = "11b9d260-8ccf-4128-8531-e1b862e75505";

// Exercise the real chat layout with deterministic history, without needing a live partner.
async function openChat(page: Page, options: {
  archived?: boolean;
  unread?: boolean;
  releasePhoto?: Promise<void>;
  releaseCard?: Promise<void>;
  shortReplies?: boolean;
} = {}) {
  const { releasePhoto, releaseCard, shortReplies } = options;
  const card = { v: 1, type: "photo", id };
  const messages = Array.from({ length: 24 }, (_, i) => ({
    id: String(i + 1), seq: String(i + 1), mine: i !== 22 && !(options.unread && i === 6),
    files: releasePhoto && i === 22 ? [{ id, kind: "photo", name: "test.png", mime: "image/png", size: 100 }] : [],
    deleted: i === 18,
    reactions: !shortReplies && i === 20 ? [{ symbol: "❤️", mine: false }] : [],
    pinned: !shortReplies && i === 20, version: !shortReplies && i === 20 ? 2 : 1,
    createdAt: "2026-12-18T10:00:00Z",
    text: i === 19 ? "" : !shortReplies && i === 21 ? "Длинное сообщение\n" + "а".repeat(90) : "Сообщение " + (i + 1),
    card: i === 19 ? card : undefined,
  }));
  const chat = { id, partner: "Партнёр", unread: options.unread ? 2 : 0, peerSeen: "24", peerDelivered: "24",
    archived: options.archived, closedAt: "2026-12-18T12:00:00Z",
    cursor: "24", last: "24", seen: options.unread ? "6" : "24", revision: "1", more: false };
  await page.route("**/api/**", async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/health") return route.continue();
    if (path === "/api/auth/me") return route.fulfill({ json: { user: { id }, messagingEnabled: true } });
    if (path === "/api/couples/mine") return route.fulfill({ json: { couple: { id }, members: [] } });
    if (path === "/api/profile") return route.fulfill({ json: { profile: { id, displayName: "Тест" } } });
    if (path === "/api/couples/entries") return route.fulfill({ json: { entries: [] } });
    if (path === "/api/couples/shopping-lists") return route.fulfill({ json: { lists: [] } });
    if (releasePhoto && path.endsWith("/files/" + id)) {
      await releasePhoto;
      return route.fulfill({ contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="360" height="180"><rect width="360" height="180" fill="#246"/></svg>' });
    }
    if (releaseCard && path.endsWith("/cards")) await releaseCard;
    if (path.endsWith("/messages")) return route.fulfill({ json: { data: { ...chat, messages } } });
    if (path.endsWith("/cards")) {
      const info = releaseCard ? "Семейный альбом. ".repeat(10) : undefined;
      return route.fulfill({ json: { data: { items: [{ ref: card, title: "Фотография", info }] } } });
    }
    if (path.endsWith("/sync")) {
      const cursor = Number(new URL(route.request().url()).searchParams.get("cursor"));
      return route.fulfill({ json: { data: { ...chat, messages: messages.slice(cursor) } } });
    }
    return route.fulfill({ json: { data: { items: [], unread: 0 } } });
  });
  await page.goto("/space?tab=chats&conversation=" + id);
  await expect(page.locator(".chat-history article")).toHaveCount(messages.length);
  if (!releaseCard && !options.unread && !options.archived) await expect(page.locator(".two-card strong")).toHaveText("Фотография",{timeout:15000});
  return async (text: string) => {
    const seq = String(messages.length + 1);
    messages.push({ ...messages[0], mine: false, text, id: seq, seq });
    chat.cursor = chat.last = seq;
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(page.locator("#msg-" + seq + " p")).toHaveText(text);
  };
}

// The iPhone keyboard shrinks and can pan the visual viewport without resizing the window.
async function keyboard(page: Page, heights: number[], pendingScroll = false) {
  await page.evaluate(async ({ sizes, pendingScroll }) => {
    const viewport = window.visualViewport!;
    for (const height of sizes) {
      Object.defineProperties(viewport, {
        height: { configurable: true, value: height },
        offsetTop: { configurable: true, value: height < innerHeight ? 12 : 0 },
      });
      viewport.dispatchEvent(new Event("resize"));
      viewport.dispatchEvent(new Event("scroll"));
      // WebKit can deliver the previous programmatic scroll after resize but
      // before ResizeObserver. The reader hasn't moved the history.
      if (pendingScroll) document.querySelector(".chat-history")!.dispatchEvent(new Event("scroll"));
      await new Promise(requestAnimationFrame);
    }
    await new Promise(requestAnimationFrame);
  }, { sizes: heights, pendingScroll });
  await expect.poll(() => page.locator(".chat-room").evaluate(el => el.clientHeight)).toBe(heights.at(-1));
}

async function expectLatest(page: Page) {
  await expect.poll(() => page.locator(".chat-history").evaluate(el => {
    const last = el.querySelector("article:last-child")!.getBoundingClientRect();
    const composer = document.querySelector(".chat-compose")!.getBoundingClientRect();
    const view = window.visualViewport!;
    return {
      pinned: Math.abs(el.scrollHeight - el.clientHeight - el.scrollTop) <= 2,
      visible: last.top >= el.getBoundingClientRect().top && last.bottom <= composer.top,
      canType: composer.bottom <= view.height + view.offsetTop + 1,
    };
  })).toEqual({ pinned: true, visible: true, canType: true });
}

test("empty composer drops undo after erase and send without losing the next draft", async ({page}) => {
  await openChat(page);
  const input = page.locator(".chat-compose textarea");
  const undo = (isComposing = false) => input.evaluate((field, composing) =>
    field.dispatchEvent(new InputEvent("beforeinput", { inputType:"historyUndo", cancelable:true, bubbles:true, isComposing:composing })), isComposing);
  await input.focus();
  await page.keyboard.type("Draft");
  expect(await undo()).toBe(true);
  await input.selectText();
  await input.press("Backspace");
  await expect(input).toHaveValue("");
  await expect(input).toBeFocused();
  expect(await undo()).toBe(false);
  expect(await undo(true)).toBe(true);
  await input.press("Control+z");
  await expect(input).toHaveValue("");
  await page.route("**/messages", route => route.request().method() === "POST"
    ? route.fulfill({ json:{ data:{ message:{
      id:"25", seq:"25", text:"Sent", version:1, files:[], mine:true, reactions:[], createdAt:new Date().toISOString(),
    } } } }) : route.fallback());
  await page.keyboard.type("Sent");
  await input.evaluate(node => node.closest("form")!.requestSubmit());
  await expect(input).toHaveValue("");
  await expect(input).toBeFocused();
  expect(await undo()).toBe(false);
  await input.press("Meta+z");
  await expect(input).toHaveValue("");
  await page.keyboard.type("Next");
  await expect(input).toHaveValue("Next");
  expect(await undo()).toBe(true);
});

test("chat keeps the latest message above the keyboard and a growing draft", async ({ page }) => {
  await openChat(page);
  await expectLatest(page);
  const input = page.locator(".chat-compose textarea");
  await input.focus();
  await keyboard(page, [740, 610, 540, 510]);
  await expectLatest(page);
  const singleLineHeight = await input.evaluate(el => el.clientHeight);
  const draft = "Первая\nВторая\nТретья\nЧетвёртая";
  await input.fill(draft);
  await expect.poll(() => input.evaluate(el => el.clientHeight)).toBeGreaterThan(singleLineHeight);
  await expectLatest(page);
  await input.blur();
  await keyboard(page, [540, 610, page.viewportSize()!.height]);
  await expectLatest(page);
  await input.focus();
  await keyboard(page, [610, 530, 480]);
  await expectLatest(page);
  await expect(input).toBeFocused();
  await expect(input).toHaveValue(draft);
  await page.getByRole("button", { name: "Назад к чатам" }).click();
  await expect(page.locator(".chat-room")).toHaveCount(0);
  expect(await page.evaluate(() => {
    window.dispatchEvent(new Event("resize"));
    return ["--chat-h", "--chat-y"].map(key => document.documentElement.style.getPropertyValue(key));
  })).toEqual(["", ""]);
});

test("opening a photo twice reads the original once during the session", async ({ page }) => {
  let originals=0;
  page.on("request",request=>{
    if(request.url().endsWith("/files/"+id)) originals++;
  });
  await openChat(page,{releasePhoto:Promise.resolve()});
  for(let i=0;i<2;i++){
    await page.locator("#msg-23 .chat-files img").click();
    const dialog=page.getByRole("dialog");
    await expect(dialog.locator("img")).toBeVisible();
    await dialog.locator("img").evaluate((el:HTMLImageElement)=>el.decode());
    await closeDialogAndWaitForHistory(page,()=>dialog.getByRole("button",{name:"Закрыть окно"}).click());
  }
  expect(originals).toBe(1);
});

test("a late thumbnail above the newest message cannot push it behind the composer", async ({ page }) => {
  const photo = Promise.withResolvers<void>();
  await openChat(page, { releasePhoto: photo.promise });
  const image = page.locator("#msg-23 .chat-files img");
  await page.locator(".chat-compose textarea").focus();
  await keyboard(page, [660, 540]);
  await expectLatest(page);
  const before = await image.evaluate(el => el.clientHeight);
  photo.resolve();
  await expect.poll(() => image.evaluate(el => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  expect(before).toBeGreaterThan(60);
  await expect.poll(() => image.evaluate(el => el.clientHeight)).toBe(before);
  await expectLatest(page);
});

test("the four replies after a photo and new messages stay visible during typing", async ({ page }) => {
  const receive = await openChat(page, { shortReplies: true });
  const input = page.locator(".chat-compose textarea");
  await input.focus();
  await keyboard(page, [700, 610, 540]);
  await expectLatest(page);
  await expect(page.locator("#msg-21")).toBeInViewport({ ratio: 1 });
  await input.fill("Черновик");
  await receive("Уже иду!");
  await expectLatest(page);
  await expect(input).toHaveValue("Черновик");
  await expect(input).toBeFocused();
});

test("a late card keeps the end visible but does not interrupt reading history", async ({ page }) => {
  const card = Promise.withResolvers<void>();
  const photo = Promise.withResolvers<void>();
  await openChat(page, { releaseCard: card.promise, releasePhoto: photo.promise, shortReplies: true });
  const history = page.locator(".chat-history");
  const input = page.locator(".chat-compose textarea");
  await input.focus();
  await keyboard(page, [660, 540], true);
  await expectLatest(page);
  const placeholder = history.locator("#msg-20 .two-card");
  const height = await placeholder.evaluate(el => el.clientHeight);
  card.resolve();
  await expect(placeholder.locator("strong")).toHaveText("Фотография");
  await expect.poll(() => placeholder.evaluate(el => el.clientHeight)).toBeGreaterThan(height);
  await expectLatest(page);
  const image = history.locator("#msg-23 .chat-files img");
  const before = await image.evaluate(el => el.clientHeight);
  await history.evaluate(el => { el.scrollTop -= 90; });
  await expect(page.locator(".chat-down")).toBeVisible();
  const top = await history.evaluate(el => el.scrollTop);
  photo.resolve();
  await expect.poll(() => image.evaluate(el => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  expect(before).toBeGreaterThan(60);
  await expect.poll(() => image.evaluate(el => el.clientHeight)).toBe(before);
  await expect(page.locator(".chat-down")).toBeVisible();
  expect(await history.evaluate(el => el.scrollTop)).toBeCloseTo(top, 0);
  await page.locator(".chat-down").click();
  await expectLatest(page);
});

test("chat keeps the reading position until the user returns to the latest message", async ({ page }) => {
  const receive = await openChat(page);
  const history = page.locator(".chat-history");
  await history.evaluate(el => { el.scrollTop = 320; });
  const down = page.locator(".chat-down");
  await expect(down).toBeVisible();
  await page.locator(".chat-compose textarea").focus();
  await keyboard(page, [700, 530]);
  await receive("Пока читаю историю");
  await expect(down).toBeVisible();
  expect(await history.evaluate(el => el.scrollTop)).toBeCloseTo(320, 0);
  await down.click();
  await expectLatest(page);
  await keyboard(page, [490, 460]);
  await expectLatest(page);
});

test("short messages share a row with an accessible time button, even at 320px", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await openChat(page);
  const history = page.locator(".chat-history");
  await expectLatest(page);
  for (const selector of ["#msg-23", "#msg-24"]) {
    const bubble = history.locator(selector);
    const stamp = bubble.getByRole("button", { name: "Действия сообщения", exact: true });
    await expect(stamp).toHaveAttribute("aria-haspopup", "dialog");
    await expect(stamp).toHaveAccessibleDescription(/\d\d:\d\d/);
    const metrics = await bubble.evaluate(el => {
      const text = el.querySelector("p")!;
      const time = el.querySelector("button")!.getBoundingClientRect();
      const box = text.getBoundingClientRect();
      return {
        height: el.getBoundingClientRect().height, size: getComputedStyle(text).fontSize,
        inline: box.right <= time.left && time.top < box.bottom && time.bottom > box.top,
        target: Math.min(time.width, time.height),
      };
    });
    expect(metrics.height).toBeLessThanOrEqual(48);
    expect(metrics.size).toBe("16px");
    expect(metrics.inline).toBe(true);
    expect(metrics.target).toBeGreaterThanOrEqual(44);
    await expect(bubble).not.toContainText("•••");
  }
  await expect(history.locator("#msg-24 button")).toHaveAccessibleDescription(/Прочитано/);
  await expect(history.locator("#msg-24 .chat-seen [aria-hidden]")).toHaveText(/^✓✓$/);
  await expect(history.locator("#msg-20 .chat-seen [aria-hidden]")).toHaveText(/^✓✓$/);
  await expect(history.locator("#msg-19 button, #msg-20 p")).toHaveCount(0);
  await expect(history.locator("#msg-20 a")).toHaveAttribute("href", "/space?tab=memories&photo=" + id);
  await expect(page.getByRole("button", { name: "Меню переписки" })).toHaveText("•••");
  await expect(history.locator("#msg-21 .chat-meta")).toContainText("❤️");
  await expect(history.locator("#msg-21 .chat-stamp")).toContainText("Закреплено · Изменено");
  expect(await history.evaluate(el => [el, ...el.querySelectorAll("article")].every(
    node => node.scrollWidth <= node.clientWidth + 1,
  ))).toBe(true);

  const dialog = page.getByRole("dialog", { name: "Сообщение", exact: true });
  await history.locator("#msg-24 .chat-stamp").click();
  await expect(dialog.getByRole("button", { name: "Изменить" })).toBeVisible();
  await closeDialogAndWaitForHistory(page, () => page.keyboard.press("Escape"));
  await history.locator("#msg-23 .chat-stamp").press("Enter");
  await expect(dialog.getByRole("button", { name: "Ответить" })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Изменить" })).toHaveCount(0);
});

test("scrolling up one compact bubble opts out of keyboard auto-scroll", async ({ page }) => {
  await openChat(page);
  const history = page.locator(".chat-history");
  await expectLatest(page);
  const top = await history.evaluate(el => {
    el.scrollTop -= el.querySelector("article:last-child")!.clientHeight;
    return el.scrollTop;
  });
  await expect(page.locator(".chat-down")).toBeVisible();
  await page.locator(".chat-compose textarea").focus();
  await keyboard(page, [660, 540]);
  expect(await history.evaluate(el => el.scrollTop)).toBeCloseTo(top, 0);
});

test("incoming messages keep the caret and the end of oversized replies in view", async ({ page }) => {
  const receive = await openChat(page);
  const input = page.locator(".chat-compose textarea");
  await input.focus();
  await expect(page.locator(".chat-room")).toHaveJSProperty("clientHeight", page.viewportSize()!.height);
  await keyboard(page, [610, 540]);
  await input.fill("Мой ответ");
  await input.evaluate((field: HTMLTextAreaElement) => field.setSelectionRange(3, 3));
  await receive("Я рядом");
  await expectLatest(page);
  await receive("https://example.invalid/" + "текст".repeat(90) + "\n" + "💬".repeat(240));
  const history = page.locator(".chat-history");
  await expect.poll(() => history.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeCloseTo(0, 0);
  await keyboard(page, [495, 460], true);
  const last = history.locator("article").last();
  await expect(last.locator(".chat-stamp")).toBeInViewport({ ratio: 1 });
  expect(await last.evaluate(el => el.clientHeight > el.parentElement!.clientHeight && el.scrollWidth <= el.clientWidth)).toBe(true);
  await expect(input).toHaveValue("Мой ответ");
  await expect(input).toBeFocused();
  await expect(input).toHaveJSProperty("selectionStart", 3);
  await expect(input).toHaveJSProperty("selectionEnd", 3);
});

test("message actions respect taps, holds, context menu and archive permissions", async ({ page }) => {
  await openChat(page);
  const dialog = page.getByRole("dialog", { name: "Сообщение", exact: true });
  const close = () => closeDialogAndWaitForHistory(page, () => page.keyboard.press("Escape"));
  const text = page.locator("#msg-24 p");
  await text.click();
  await expect(dialog).toHaveCount(0);
  await text.click({ button: "right" });
  await expect(dialog.getByText("Удалить у всех")).toBeVisible();
  await close();
  const incoming = page.locator("#msg-23 p");
  await incoming.dispatchEvent("pointerdown", { pointerType: "touch" });
  await expect(dialog.getByText("Ответить")).toBeVisible();
  await incoming.dispatchEvent("pointerup", { pointerType: "touch" });
  await expect(dialog.getByText("Удалить у всех")).toHaveCount(0);
  await close();
  await page.locator("#msg-24 .chat-stamp").press("Space");
  await expect(dialog.getByText("Изменить")).toBeVisible();
  await close();
  await page.unroute("**/api/**");
  await openChat(page, { archived: true });
  await expect(page.locator(".chat-compose")).toHaveCount(0);
  await page.locator("#msg-24 .chat-stamp").click();
  await expect(dialog.getByText("Копировать текст")).toBeVisible();
  await expect(dialog.getByText(/Ответить|Изменить|Удалить|Закрепить/)).toHaveCount(0);
});

test("open at latest even with unread messages, preserve a manual scroll to the unread marker", async ({ page }) => {
  await openChat(page, { unread: true });
  await expectLatest(page);
  await expect(page.locator(".chat-down")).toHaveCount(0);
  await page.locator(".chat-compose textarea").focus();
  await keyboard(page, [690, 540]);
  await expectLatest(page);
  const unread = page.locator("#msg-7");
  const marker = page.locator(".chat-unread");
  await expect(marker).toHaveText("Новые сообщения");
  await marker.evaluate(el => el.scrollIntoView({ block: "start" }));
  await expect(unread).toBeInViewport();
  await expect(page.locator(".chat-down")).toBeVisible();
  await keyboard(page, [510, 480]);
  await expect(marker).toBeInViewport();
  await expect(unread).toBeInViewport();
  await expect(page.locator("#msg-24")).not.toBeInViewport();
  await page.locator(".chat-down").click();
  await expectLatest(page);
});

test("return to latest stays above a multiline draft while reading history", async ({ page }) => {
  await openChat(page, { shortReplies: true });
  const history = page.locator(".chat-history");
  const input = page.locator(".chat-compose textarea");
  const down = page.locator(".chat-down");
  await history.evaluate(el => { el.scrollTop = 320; });
  await expect(down).toBeVisible();
  await input.focus();
  await keyboard(page, [660, 540]);
  const draft = "Кофе с собой или в кафе?\nЯ уже рядом.\nПодожду у входа.\nДо встречи!";
  await input.fill(draft);
  await expect.poll(() => input.evaluate(el => el.clientHeight)).toBeGreaterThan(85);
  const checkButton = async () => {
    const button = await down.boundingBox();
    const list = await history.boundingBox();
    if (!button || !list) throw new Error("Missing chat navigation or message list");
    expect(button.y + button.height).toBeLessThanOrEqual(list.y + 1);
    expect(Math.min(button.width, button.height)).toBeGreaterThanOrEqual(44);
    await expect(down).toHaveAccessibleName("К последнему сообщению");
  };
  await checkButton();
  await input.blur();
  await keyboard(page, [700, page.viewportSize()!.height]);
  await checkButton();
  expect(await history.evaluate(el => el.scrollTop)).toBeCloseTo(320, 0);
  await input.focus();
  await keyboard(page, [610, 480]);
  await checkButton();
  await page.setViewportSize({ width: 320, height: 800 });
  await keyboard(page, [480]);
  await checkButton();
  expect(await page.locator(".chat-room header").evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await down.click();
  await expectLatest(page);
  await expect(down).toHaveCount(0);
  await expect(input).toHaveValue(draft);
});
