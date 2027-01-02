import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../src/app/space/", import.meta.url);
const css = await readFile(new URL("../src/app/globals.css", import.meta.url), "utf8");
const page = await readFile(new URL("page.tsx", root), "utf8");
const calendar = await readFile(new URL("calendar-view.tsx", root), "utf8");
const photos = await readFile(new URL("couple-photos.tsx", root), "utf8");
const collection = await readFile(new URL("collection-workspace.tsx", root), "utf8");
const dialog = await readFile(new URL("../src/components/app-dialog.tsx", import.meta.url), "utf8");

test("calendar dates keep at least 44px touch height after compaction", () => {
  assert.match(calendar, /min-h-12[\s\S]*sm:min-h-14/u);
  assert.match(css, /min-height:\s*44px/u);
});

test("memories and collection use compact headings and denser module cards", () => {
  assert.match(photos, /<h1>Истории<\/h1>[\s\S]+<AlbumCarousel\b[\s\S]+<h2>Фотолента<\/h2>/u);
  assert.match(photos, /function AlbumCarousel\b[\s\S]+<h2>Альбомы<\/h2>[\s\S]+role="group" aria-label="Альбомы"/u);
  assert.match(photos, /Сортировка и месяц/u);
  assert.match(photos, /Действия с альбомом/u);
  assert.match(photos, /className="memories-workspace mt-8/u);
  assert.match(collection, /className="collection-workspace two-catalog"/u);
  assert.match(collection, /className="collection-workspace two-module"/u);
  assert.match(collection, /module-card group min-h-\[60px\]/u);
  assert.match(css, /\.collection-workspace \.module-card\s*\{[^}]*min-height:\s*100px/isu);
  assert.match(css, /@media \(max-width: 639px\)\s*\{\s*\.collection-workspace \.module-card\s*\{[^}]*min-height:\s*60px/isu);
  assert.match(css, /@media \(min-width:\s*440px\)[\s\S]*?@media \(min-width:\s*1024px\)/u);
});

test("application stays light and retains browser text-size protection", () => {
  assert.match(css, /color-scheme:\s*only light/u);
  assert.match(css, /@supports\s*\(-webkit-touch-callout:\s*none\)[\s\S]*?font-size:\s*16px/u);
  assert.match(css, /html\[data-theme="dark"\]/u);
});

test("compact layout reserves room for fixed bottom navigation and safe area", () => {
  const shell = css.match(/\.app-shell\s*\{([^}]*)\}/u)?.[1] ?? "";
  const nav = css.match(/\.bottom-nav\s*\{([^}]*)\}/u)?.[1] ?? "";
  assert.match(shell, /padding-bottom:\s*calc\(76px \+ env\(safe-area-inset-bottom\)\)/u);
  assert.match(nav, /position:\s*fixed/u);
  assert.match(nav, /safe-area-inset-bottom/u);
  assert.match(nav, /min-height:\s*calc\(60px \+ env\(safe-area-inset-bottom\)\)/u);
  assert.match(page, /<nav className="bottom-nav"/u);
  assert.match(page, /home-content-grid/u);
  assert.match(css, /\.home-content-grid\s*\{[^}]*display:\s*grid[^}]*gap:\s*var\(--space-3\)/u);
  assert.match(css, /@media \(min-width:\s*1024px\)[\s\S]*?\.home-content-grid\s*\{[^}]*grid-template-columns:\s*repeat\(2/u);
  assert.match(dialog, /max-w-md rounded-\[1\.75rem\] p-4 sm:p-5/u);
  assert.match(css, /\.two-dialog:not\(\.two-dialog--fullscreen\)\s*\{[^}]*padding:\s*16px/u);
});
