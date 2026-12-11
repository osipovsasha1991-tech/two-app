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
const greenBackground = /bg-\[var\(--forest\)\]|bg-\[#29483a\]/iu;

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
test("primary button variant keeps white text and inherited icon color through interaction states", async () => {
  const css = await readFile(path.join(sourceRoot, "app/globals.css"), "utf8");
  assert.match(css, /\.two-button--primary[\s\S]*?color:\s*#fff\s*!important/iu);
  assert.match(css, /button\[data-button-variant="primary"\][\s\S]*?color:\s*#fff\s*!important/iu);
  assert.match(css, /\.two-button--primary\s+:where\(\*\)[\s\S]*?color:\s*#fff\s*!important/iu);
  assert.match(css, /button\[data-button-variant="primary"\]:where\(:hover, :focus-visible, :active, :disabled\)/u);
  assert.match(css, /\.nav-item\.active\s*\{[^}]*background:\s*var\(--forest\);[^}]*color:\s*#fff\s*!important/isu);
  assert.match(css, /html\[data-theme="dark"\][\s\S]*?--forest:\s*#38604b/iu);
});

test("profile exposes four content tabs and keeps account security in the settings view", async () => {
  const page = await readFile(path.join(sourceRoot, "app/space/page.tsx"), "utf8");
  const panels = await readFile(path.join(sourceRoot, "app/space/profile-panels.tsx"), "utf8");
  for (const [id, label] of [["basic", "Основное"], ["preferences", "Предпочтения"], ["wishlist", "Желания"], ["we", "Мы"]]) {
    assert.ok(page.includes(`["${id}", "${label}"]`), `missing ${label} tab`);
    assert.ok(page.includes(`profileSection === "${id}"`), `missing content switch for ${label}`);
  }
  assert.match(page, /profile-panel-\$\{profileSection\}/u);
  assert.match(page, /id="profile-panel-basic" role="tabpanel"/u);
  assert.match(page, /id="profile-panel-we" role="tabpanel"/u);
  assert.match(page, /aria-label="Настройки аккаунта"/u);
  assert.match(page, /profileSettings \? <section/u);
  assert.match(page, /handlePasswordChange/u);
  assert.match(panels, /sectionHeading = tab === "preferences" \? "Предпочтения" : tab === "wishlist" \? "Желания" : "Мы"/u);
  assert.match(panels, /key !== "flowers" \|\| gender === "woman"/u);
  assert.match(panels, /first_sex: "Первая близость"/u);
  assert.doesNotMatch(page, /activeTab === "collection"[\s\S]{0,800}ProfilePanels/u);
});
