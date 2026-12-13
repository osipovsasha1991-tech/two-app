import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const page = await readFile(new URL("../src/app/space/page.tsx", import.meta.url), "utf8");
const css = await readFile(new URL("../src/app/globals.css", import.meta.url), "utf8");

test("the authorized shell includes chats between collection and profile without waiting for profile data", () => {
  assert.match(page,/id: "collection"[\s\S]*id: "chats"[\s\S]*id: "profile"/u);
  const expectedTabs = [
    '{ id: "home", icon: "⌂", label: "Главная" }',
    '{ id: "calendar", icon: "▦", label: "Календарь" }',
    '{ id: "memories", icon: "♡", label: "Воспоминания" }',
    '{ id: "collection", icon: "◇", label: "Коллекция" }',
    '{ id: "profile", icon: "∞", label: "Профиль" }',
  ];
  for (const tab of expectedTabs) assert.ok(page.includes(tab), `missing tab ${tab}`);

  const accessReady = page.indexOf("setCheckingAuth(false);");
  const profileRequest = page.indexOf('const profileResponse = await fetch("/api/profile"');
  const navigation = page.indexOf('<nav className="bottom-nav"');
  const content = page.lastIndexOf('<div className="content">', navigation);
  assert.ok(accessReady >= 0 && profileRequest > accessReady, "profile fetch must not gate access-ready state");
  assert.ok(navigation > profileRequest && content >= 0, "navigation must render in the authorized app shell outside its scroll content");
  assert.match(page.slice(content, navigation), /<\/div>\s*$/u);
  assert.match(page, /aria-current=\{activeTab === tab\.id \? "page" : undefined\}/u);
});

test("fixed navigation uses safe-area and dynamic viewport layout without transform positioning", () => {
  const nav = css.match(/\.bottom-nav\s*\{([^}]*)\}/u)?.[1];
  assert.ok(nav, "missing base .bottom-nav rule");
  assert.match(nav, /position:\s*fixed/u);
  assert.match(nav, /bottom:\s*0/u);
  assert.match(nav, /left:\s*0/u);
  assert.match(nav, /right:\s*0/u);
  assert.match(nav, /safe-area-inset-bottom/u);
  assert.doesNotMatch(nav, /transform\s*:/u);
  assert.match(css, /min-height:\s*100vh;\s*min-height:\s*100svh;\s*min-height:\s*100dvh;/u);
  assert.match(css, /padding-bottom:\s*calc\(76px \+ env\(safe-area-inset-bottom\)\)/u);
  assert.match(css, /height:\s*calc\(54px \+ env\(safe-area-inset-top\)\)/u);
  assert.match(css, /\.nav-item\s*\{[^}]*min-height:\s*44px/isu);
  assert.match(css, /@supports\s*\(-webkit-touch-callout:\s*none\)[\s\S]*?font-size:\s*16px/u);
  assert.match(css, /input:not\(\[type="checkbox"\]\):not\(\[type="radio"\]\),\s*textarea,\s*select\s*\{[^}]*color:\s*var\(--color-text-primary\);[^}]*border-color:\s*var\(--color-control-border\)/su);
  assert.match(css, /button:focus-visible:not\(\[data-button-variant="primary"\]\)[\s\S]*?outline:\s*2px solid var\(--color-focus-ring\)/u);
});

test("this source-level regression is explicit about not substituting for browser geometry checks", () => {
  assert.match(page, /Основная навигация/u);
  assert.match(css, /\.bottom-nav\s*\{/u);
});
