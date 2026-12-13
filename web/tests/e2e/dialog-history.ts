import { expect, type Page } from "@playwright/test";

// AppDialog unmounts before its same-URL history.back() completes. Reloading
// in between can strand a second settings/album entry in browser history.
export async function closeDialogAndWaitForHistory(page: Page, close: () => Promise<unknown>) {
  const depth = () => page.evaluate(() => window.history.state?.__twoDialogStack?.length ?? 0);
  await expect.poll(depth, { message: "open dialog must have a history entry" }).toBeGreaterThan(0);
  const before = await depth();
  await close();
  await expect.poll(depth, { message: "dialog history must unwind before the next navigation" }).toBe(before - 1);
}
