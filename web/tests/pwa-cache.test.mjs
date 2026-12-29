import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";
import vm from "node:vm";

const serviceWorker = await readFile(new URL("../public/sw.js", import.meta.url), "utf8");
const runtime = await readFile(new URL("../src/app/pwa-runtime.tsx", import.meta.url), "utf8");
const globals = await readFile(new URL("../src/app/globals.css", import.meta.url), "utf8");
const layout = await readFile(new URL("../src/app/layout.tsx", import.meta.url), "utf8");
const manifest = await readFile(new URL("../src/app/manifest.ts", import.meta.url), "utf8");
const offline = await readFile(new URL("../public/offline.html", import.meta.url), "utf8");
const logout = await readFile(new URL("../src/app/space/page.tsx", import.meta.url), "utf8");

test("service worker caches only public immutable assets and never private API or navigation responses", () => {
  assert.match(serviceWorker, /const CACHE_NAME = "two-public-static-v4"/u);
  assert.match(serviceWorker, /url\.pathname\.startsWith\("\/api\/"\) \|\| request\.mode === "navigate"/u);
  assert.match(serviceWorker, /const isImmutableAsset = url\.pathname\.startsWith\("\/_next\/static\/"\)/u);
  assert.match(serviceWorker, /const isPublicIcon = .*manifest\.webmanifest/u);
  assert.doesNotMatch(serviceWorker, /caches\.open\([^)]*api/u);
  assert.match(serviceWorker, /two-public-static-/u);
  assert.doesNotMatch(serviceWorker, /caches\.delete|unregister\(|unsubscribe\(/u);
});

test("offline privacy warning remains, updates are automatic, no prompt or unconditional reload", () => {
  assert.match(runtime, /Офлайн доступны сохранённые покупки/u);
  assert.match(serviceWorker, /data-shopping-shell="1"/u);
  assert.match(serviceWorker, /credentials:"omit"/u);
  assert.match(runtime, /waiting\?\.postMessage\("TWO_SKIP_WAITING"\)/u);
  assert.doesNotMatch(runtime, /Обновить|Доступно обновление|Вышла новая версия|confirm\(/u);
  assert.match(runtime, /updateBlocked\(\)[\s\S]*rememberTransition\(current, target\)[\s\S]*location.reload\(/u);
  assert.match(runtime, /"visibilitychange"/u);
  assert.match(runtime, /"online","pageshow","focus"/u);
  assert.match(logout, /Версия приложения \{APP_VERSION\}/u);
});

test("a stale node cannot loop reloads, a new tab and rollback have independent transitions", async () => {
  const source = await readFile(new URL("../src/app/pwa-version.ts", import.meta.url), "utf8");
  function windowInstance() {
    const state = new Map(), exports = {};
    vm.runInNewContext(ts.transpile(source, {module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}),
      {exports,sessionStorage:{getItem:k=>state.get(k),setItem:(k,v)=>state.set(k,v)}});
    return exports.rememberTransition;
  }
  const first=windowInstance(), second=windowInstance();
  assert.equal(first("A","B"),true);
  assert.equal(first("A","B"),false);
  assert.equal(second("A","B"),true);
  assert.equal(first("B","A"),true);
  assert.equal(first("A","B"),true);
});

test("unfinished operations and a dirty form survive failed saves until explicit success", async () => {
  const source=await readFile(new URL("../src/app/pwa-activity.ts",import.meta.url),"utf8");
  let time=0, finish;
  const exports={}, handlers={}, window={fetch:()=>new Promise(resolve=>{finish=resolve;})};
  const document={addEventListener:(name,fn)=>{handlers[name]=fn;},querySelector:()=>null};
  class Form {}
  class Input {form=new Form();isConnected=true;closest(){return null;}}
  vm.runInNewContext(ts.transpile(source,{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}),
    {exports,window,document,require:()=>({}),HTMLInputElement:Input,HTMLFormElement:Form,
     AbortController,Request,Date:{now:()=>time},setTimeout});
  const stop=exports.observeActivity();
  const draft=new Input();
  const release=exports.holdUpdate();
  time+=5000;
  assert.equal(exports.updateBlocked(),true);
  release();time+=2000;
  assert.equal(exports.updateBlocked(),false);
  handlers.input({target:draft});
  for(const ok of [false,true]){
    time+=3000;
    assert.equal(exports.updateBlocked(),true);
    handlers.submit({target:draft.form});
    const save=window.fetch("/save",{method:"POST"});
    time+=5000;
    assert.equal(exports.updateBlocked(),true);
    finish({ok});await save;
    time+=3000;
    assert.equal(exports.updateBlocked(),!ok);
  }
  stop();
});

test("push notifications stay neutral and clicks open the authenticated space", () => {
  assert.match(serviceWorker, /showNotification\("TWO"/u);
  assert.match(serviceWorker, /В TWO есть новое напоминание/u);
  assert.match(serviceWorker, /two-\[a-f0-9\]\{24\}/u);
  assert.match(serviceWorker, /new URL\("\/space", self\.location\.origin\)/u);
  assert.match(logout, /api\/notifications\/push-subscription[\s\S]*?method: "DELETE"[\s\S]*?subscription\.unsubscribe\(\)/u);
});

test("application and PWA force light appearance and retain an explicit future dark-theme hook", () => {
  assert.match(globals, /:root\s*\{[^}]*color-scheme:\s*only light;/su);
  assert.match(globals, /html\s*\{[^}]*color-scheme:\s*only light;/su);
  assert.doesNotMatch(globals, /prefers-color-scheme/u);
  assert.match(globals, /html\[data-theme="dark"\]\s*\{/u);
  assert.match(globals, /html\[data-theme="dark"\][\s\S]*?--color-background:\s*#191d19/u);
  assert.doesNotMatch(layout, /prefers-color-scheme/u);
  assert.match(layout, /themeColor:\s*"#f8f6f0"/u);
  assert.match(layout, /colorScheme:\s*"only light"/u);
  assert.match(layout, /viewportFit:\s*"cover"/u);
  assert.match(layout, /statusBarStyle:\s*"default"/u);
  assert.match(manifest, /background_color:\s*"#f8f6f0"/u);
  assert.match(manifest, /theme_color:\s*"#f8f6f0"/u);
  assert.match(offline, /<meta name="color-scheme" content="light">/u);
  assert.match(offline, /viewport-fit=cover/u);
  assert.match(offline, /<meta name="theme-color" content="#f8f6f0">/u);
  assert.match(offline, /html\s*\{\s*color-scheme:\s*only light;/u);
});
