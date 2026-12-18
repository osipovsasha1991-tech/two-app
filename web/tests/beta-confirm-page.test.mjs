import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { betaConfirmPage } from "../src/lib/beta-confirm-page.mjs";
import { isValidPassword } from "../src/lib/security-core.mjs";

const token = "ab".repeat(32);
const page = "/api/beta/confirm";

// Exercise the exact inline script, including the gap before the document is ready.
async function open(hash, respond = () => Response.json({ success: true })) {
  const html = await betaConfirmPage().text();
  const elements = Object.fromEntries([...html.matchAll(/ id="(\w+)"/g)].map(([, id]) =>
    [id, { value: "", hidden: true, addEventListener }]));
  const events = {};
  const calls = [];
  function addEventListener(name, callback) { events[name] = callback; }
  const location = { hash };
  const history = {
    replaceState(state, title, path) {
      assert.deepEqual([state, title, path], [null, "", page]);
      location.hash = "";
    },
  };
  runInNewContext(html.match(/<script nonce="[^"]+">([\s\S]+?)<\/script>/)[1], {
    document: { addEventListener, getElementById: id => elements[id] },
    window: { addEventListener }, location, history, TextEncoder,
    fetch(path, options) {
      calls.push({ path, ...options, headers: { ...options.headers }, body: JSON.parse(options.body) });
      return respond();
    },
  });
  assert.equal(location.hash, "");
  events.DOMContentLoaded?.();
  assert.equal(calls.length, 0);
  return { ...elements, events, calls, click: () => events.click({ isTrusted: true }) };
}

test("beta page is a GET-only staging opt-in, with a different CSP nonce per request", async () => {
  const route = await readFile(new URL("../src/app/api/beta/confirm/route.ts", import.meta.url), "utf8");
  assert.match(route, /if \(!isBetaEnabled\(process\.env\)\)[\s\S]+status: 404[\s\S]+return betaConfirmPage\(\)/);
  assert.doesNotMatch(route, /function (POST|PATCH|PUT|DELETE)\b/);
  const response = betaConfirmPage();
  const html = await response.text();
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  assert.equal(response.headers.get("x-frame-options"), "DENY");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  const csp = response.headers.get("content-security-policy");
  const nonce = html.match(/<script nonce="([a-zA-Z0-9+/]{24})">/)[1];
  for (const directive of ["default-src 'none'", "form-action 'none'", "frame-ancestors 'none'",
    "base-uri 'none'", "connect-src 'self'", `script-src 'nonce-${nonce}'`, `style-src 'nonce-${nonce}'`]) {
    assert.ok(csp.split("; ").includes(directive));
  }
  assert.ok(html.includes(`<style nonce="${nonce}">`));
  assert.ok(!(await betaConfirmPage().text()).includes(nonce));
  assert.doesNotMatch(html, /\b(?:src|href)=|localStorage|sessionStorage|document\.cookie|innerHTML|<form/i);
});

test("invalid or ambiguous fragments leave both actions disabled", async () => {
  for (const hash of ["", "#verify=bad", "#reset=" + token + "a", "#unknown=" + token,
    "#verify=" + token + "&reset=" + token, "#verify=" + token + "&next=/", "#verify=" + token.toUpperCase()]) {
    const form = await open(hash);
    assert.equal(form.events.click, undefined);
    assert.equal(form.submit.hidden, true);
    assert.equal(form.fields.hidden, true);
  }
});

const options = {
  method: "POST", mode: "same-origin", credentials: "omit", cache: "no-store", redirect: "error",
  referrerPolicy: "same-origin", headers: { "Content-Type": "application/json", "X-TWO-Beta": "1" },
};

test("only an explicit click verifies the address, even on repeated interaction", async () => {
  const form = await open("#verify=" + token);
  assert.equal(form.fields.hidden, true);
  assert.equal(form.submit.hidden, false);
  await form.events.click({ isTrusted: false });
  assert.equal(form.calls.length, 0);
  await Promise.all([form.click(), form.click()]);
  await form.click();
  assert.deepEqual(form.calls, [{ ...options, path: "/api/auth/verify-email", body: { token } }]);
  assert.equal(form.title.textContent, "Почта подтверждена");
  assert.match(form.note.textContent, /Вернитесь в TWO Stage/);
  assert.equal(form.submit.hidden, true);
});

test("reset checks both entries against the server policy and clears them after success", async () => {
  const form = await open("#reset=" + token);
  assert.equal(form.fields.hidden, false);
  for (const password of ["", "abcde", "x".repeat(73), "я".repeat(37)]) {
    assert.equal(isValidPassword(password), false);
    form.password.value = form.repeat.value = password;
    await form.click();
    assert.match(form.error.textContent, /72/);
  }
  const password = "я".repeat(36);
  assert.equal(isValidPassword(password), true);
  form.password.value = password;
  await form.click();
  assert.match(form.error.textContent, /не совпадают/);
  assert.equal(form.calls.length, 0);
  form.repeat.value = password;
  await form.click();
  assert.deepEqual(form.calls, [{ ...options, path: "/api/auth/reset-password", body: { token, password } }]);
  assert.equal(form.title.textContent, "Пароль изменён");
  assert.equal(form.password.value + form.repeat.value, "");
  assert.equal(form.fields.hidden, true);
});

test("errors never echo server data and pagehide discards credentials", async () => {
  for (const status of [200, 400, 429, 500]) {
    const form = await open("#reset=" + token, () => Response.json({ error: token }, { status }));
    form.password.value = form.repeat.value = "example";
    await form.click();
    for (const element of [form.title, form.note, form.error, form.submit]) {
      assert.ok(!element.textContent.includes(token));
    }
    if (status === 400) assert.equal(form.submit.hidden, true);
    else assert.ok(form.error.textContent.length > 0);
    form.events.pagehide();
    assert.equal(form.password.value + form.repeat.value, "");
    await form.click();
    assert.equal(form.calls.length, 1);
  }
});
