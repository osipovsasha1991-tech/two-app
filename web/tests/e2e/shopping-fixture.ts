import { createHash } from "node:crypto";
import { expect, type Route } from "@playwright/test";

// Mirror the scoped shopping endpoint, including its non-authentication selector.
export async function mockShopping(route: Route, scope: string, lists: { name: string; bought: boolean[] }[]) {
  expect(route.request().headers()["x-two-shopping"]).toBe(scope);
  const selector = createHash("sha256").update(scope).digest("hex");
  const rows = lists.flatMap(({name, bought}, i) => {
    const id = "560ed2f9-ce77-45ca-956a-" + String(i).padStart(12, "0");
    return [
      {id, name},
      ...bought.map((purchased, n) => ({
        id: "7296ca33-bd77-45ca-956a-" + String(i * 100 + n).padStart(12, "0"),
        name: "Товар " + n, listId: id, details: {purchased},
      })),
    ];
  });
  return route.fulfill({ json: {scope, rows}, headers: {"Set-Cookie": "two_shopping=" + selector + "; Path=/; SameSite=Lax"} });
}
