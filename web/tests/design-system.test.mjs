import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import test from "node:test";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sourceRoot = path.join(root, "src");
const greenBackground = /bg-\[var\(--(?:forest|color-primary)\)\]|bg-\[#29483a\]/iu;

function parseToken(css, name, scope = ":root") {
  const block = css.match(new RegExp(`${scope.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}\\s*\\{([^}]*)\\}`, "u"));
  assert.ok(block, `missing CSS scope ${scope}`);
  const token = block[1].match(new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`, "iu"));
  assert.ok(token, `missing --${name} in ${scope}`);
  return token[1];
}

function luminance(hex) {
  const channels = hex.slice(1).match(/.{2}/gu).map((part) => parseInt(part, 16) / 255).map((value) => (
    value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  ));
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function contrast(foreground, background) {
  const values = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (values[0] + 0.05) / (values[1] + 0.05);
}

async function tsxFiles(directory) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await tsxFiles(fullPath));
    else if (entry.name.endsWith(".tsx")) files.push(fullPath);
  }
  return files;
}

test("green buttons and links declare the shared primary variant", async () => {
  const violations = [];
  for (const file of await tsxFiles(sourceRoot)) {
    const text = await readFile(file, "utf8");
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    function inspect(node) {
      if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && ["button", "a"].includes(node.tagName.getText(source))) {
        const properties = node.attributes.properties;
        const className = properties.find((item) => ts.isJsxAttribute(item) && item.name.getText(source) === "className");
        const variant = properties.find((item) => ts.isJsxAttribute(item) && item.name.getText(source) === "data-button-variant");
        if (className && greenBackground.test(className.getText(source)) && !variant) {
          const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
          violations.push(`${path.relative(root, file)}:${line}`);
        }
      }
      ts.forEachChild(node, inspect);
    }
    inspect(source);
  }
  assert.deepEqual(violations, []);
});
test("primary button variant uses one white foreground contract without specificity hacks", async () => {
  const css = await readFile(path.join(sourceRoot, "app/globals.css"), "utf8");
  assert.match(css, /\.two-button--primary,[\s\S]*?color:\s*var\(--color-on-primary\)/iu);
  assert.match(css, /button\[data-button-variant="primary"\][\s\S]*?color:\s*var\(--color-on-primary\)/iu);
  assert.match(css, /\.two-button--primary\s+:where\(\*\)[\s\S]*?color:\s*var\(--color-on-primary\)/iu);
  assert.match(css, /\.primary-cta\s*\{[^}]*color:\s*var\(--color-on-primary\)/isu);
  assert.match(css, /\.primary-cta span\s*\{[^}]*color:\s*var\(--color-on-primary\)/isu);
  assert.match(css, /button\[data-button-variant="primary"\]:where\(:hover, :focus-visible, :active, :disabled\)/u);
  assert.match(css, /\.nav-item\.active\s*\{[^}]*background:\s*var\(--forest\);[^}]*color:\s*var\(--color-on-primary\)/isu);
  assert.doesNotMatch(css, /(?:two-button--primary|data-button-variant="primary")[^}]*!important/iu);
  assert.match(css, /button\[data-button-variant="primary"\]:disabled\s*\{[^}]*background-color:\s*var\(--color-disabled-background\);[^}]*color:\s*var\(--color-disabled-text\)/isu);
  assert.match(css, /html\[data-theme="dark"\][\s\S]*?--color-primary:\s*#38604b/iu);
});

test("semantic text, status, focus and control-border tokens meet their contrast targets", async () => {
  const css = await readFile(path.join(sourceRoot, "app/globals.css"), "utf8");
  const background = parseToken(css, "color-background");
  const surface = parseToken(css, "color-surface");
  const secondarySurface = parseToken(css, "color-surface-secondary");
  const textTokens = ["color-text-primary", "color-text-secondary", "color-text-muted", "color-accent"];
  for (const token of textTokens) {
    const foreground = parseToken(css, token);
    for (const backdrop of [background, surface, secondarySurface]) {
      assert.ok(contrast(foreground, backdrop) >= 4.5, `${token} fails 4.5:1 on ${backdrop}`);
    }
  }
  const controlBorder = parseToken(css, "color-control-border");
  for (const backdrop of [background, surface, secondarySurface]) {
    assert.ok(contrast(controlBorder, backdrop) >= 3, `control border fails 3:1 on ${backdrop}`);
  }
  assert.ok(contrast(parseToken(css, "color-primary"), "#ffffff") >= 4.5);
  assert.ok(contrast(parseToken(css, "color-primary-hover"), "#ffffff") >= 4.5);
  assert.ok(contrast(parseToken(css, "color-accent-on-primary"), parseToken(css, "color-primary")) >= 4.5);
  assert.ok(contrast(parseToken(css, "color-accent-on-primary"), parseToken(css, "color-primary-hover")) >= 4.5);
  assert.ok(contrast(parseToken(css, "color-disabled-text"), parseToken(css, "color-disabled-background")) >= 4.5);
  assert.ok(contrast(parseToken(css, "color-error"), secondarySurface) >= 4.5);
  assert.ok(contrast(parseToken(css, "color-success"), secondarySurface) >= 4.5);
  assert.ok(contrast(parseToken(css, "color-warning"), secondarySurface) >= 4.5);
});

test("profile exposes the five iOS sections and keeps account security in the settings view", async () => {
  const page = await readFile(path.join(sourceRoot, "app/space/page.tsx"), "utf8");
  const panels = await readFile(path.join(sourceRoot, "app/space/profile-panels.tsx"), "utf8");
  for (const [id, label] of [["basic", "Участники"], ["preferences", "Предпочтения"], ["wishlist", "Желания и сюрпризы"], ["dates", "Памятные даты"], ["we", "Наше пространство"]]) {
    assert.ok(page.includes(`["${id}", "${label}",`), `missing ${label} tab`);
    assert.ok(page.includes(`profileSection === "${id}"`), `missing content switch for ${label}`);
  }
  assert.match(page, /profile-panel-\$\{profileSection\}/u);
  assert.match(page, /id="profile-panel-basic" role="tabpanel"/u);
  assert.match(page, /initialTab="shared" showTabs=\{false\} panelId="profile-panel-dates"/u);
  assert.match(page, /id="profile-panel-we" role="tabpanel"/u);
  assert.match(page, /aria-label="Настройки аккаунта"/u);
  assert.match(page, /profileSettings \? <section/u);
  assert.match(page, /handlePasswordChange/u);
  assert.match(panels, /sectionHeading = tab === "preferences" \? "Предпочтения" : tab === "wishlist" \? "Желания и сюрпризы" : "Памятные даты"/u);
  assert.match(panels, /key !== "flowers" \|\| gender === "woman"/u);
  assert.match(panels, /first_sex: "Первая близость"/u);
  const entries = await readFile(path.join(sourceRoot, "app/space/couple-entries.tsx"), "utf8");
  assert.match(entries, /aria-pressed=\{myRating === rating\}/u);
  assert.doesNotMatch(page, /activeTab === "collection"[\s\S]{0,800}ProfilePanels/u);
});

test("workspace compact-density tokens retain readable baseline spacing", async () => {
  const css = await readFile(path.join(sourceRoot, "app/globals.css"), "utf8");
  for (const [name, value] of [["space-1", "4px"], ["space-2", "8px"], ["space-3", "12px"], ["space-4", "16px"], ["space-5", "20px"], ["space-6", "24px"], ["page-gutter", "16px"], ["card-padding", "16px"]]) {
    assert.match(css, new RegExp(`--${name}:\\s*${value}`, "u"));
  }
  assert.match(css, /\.content\s*\{[^}]*padding:\s*16px var\(--page-gutter\) 24px/isu);
  assert.match(css, /\.topbar\s*\{[^}]*height:\s*calc\(54px \+ env\(safe-area-inset-top\)\)/isu);
  assert.match(css, /\.days-card\s*\{[^}]*padding:\s*16px/isu);
  assert.match(css, /\.quick-card\s*\{[^}]*min-height:\s*82px/isu);
  assert.match(css, /\.nav-item\s*\{[^}]*min-height:\s*44px/isu);
  assert.match(css, /@media \(min-width:\s*1024px\)[\s\S]*?\.home-overview\s*\{[^}]*grid-template-columns/u);
  assert.match(css, /@supports\s*\(-webkit-touch-callout:\s*none\)[\s\S]*?font-size:\s*16px/u);
});

test("home offers creation and notifications while sign-out stays in profile settings", async () => {
  const page = await readFile(path.join(sourceRoot, "app/space/page.tsx"), "utf8");
  const headerStart = page.indexOf('<header className="topbar">');
  const headerEnd = page.indexOf("</header>", headerStart);
  assert.ok(headerStart >= 0 && headerEnd > headerStart);
  assert.doesNotMatch(page.slice(headerStart, headerEnd), /Выйти/u);
  assert.match(page.slice(headerStart, headerEnd), /Добавить событие[\s\S]*?<NotificationCenter \/>/u);
  assert.ok(page.includes('activeTab!=="home" && <NotificationCenter />'));
  for (const tab of ["home", "calendar", "memories", "collection", "profile"]) {
    assert.match(page, new RegExp(`visitedTabs\\.includes\\("${tab}"\\) && <div data-space-tab="${tab}" hidden=\\{activeTab !== "${tab}"\\}>`, "u"));
  }
  const homeStart = page.indexOf('data-space-tab="home"');
  const calendarStart = page.indexOf('data-space-tab="calendar"', homeStart);
  const profileStart = page.indexOf('data-space-tab="profile"');
  assert.ok(homeStart >= 0 && calendarStart > homeStart && profileStart > calendarStart);
  assert.doesNotMatch(page.slice(homeStart, calendarStart), /NotificationCenter/u);
  assert.match(page.slice(profileStart), /settings-notifications[\s\S]*?<NotificationCenter \/>/u);
  assert.match(page, /settings-notifications[\s\S]*?<NotificationCenter \/>/u);
  assert.match(page, /settings-signout[\s\S]*?handleSignOut\(\)/u);
  assert.match(page, /navigator\.serviceWorker\.getRegistration\(\)[\s\S]*?subscription\.unsubscribe\(\)/u);
});
