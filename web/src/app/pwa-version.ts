// Compiled into the page bundle. The version of a pending release is never displayed.
export const APP_VERSION = "3.4.11";
const buildId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
// 3.4.4 did not publish a build header. Only recognise its exact SW (normalised LF).
const legacy = "6dd32d1182b68c36923f25b1fc25547b8d53b25e35d89ce5d9d85e4b44fc0659";

export async function publishedBuild(signal: AbortSignal) {
  const request = { cache: "no-store", redirect: "error", signal } as const;
  const response = await fetch("/sw.js", { ...request, method: "HEAD" });
  if (!response.ok || !response.headers.get("content-type")?.includes("javascript")) throw Error("worker");
  const id = response.headers.get("x-two-build");
  if (id && buildId.test(id)) return id;
  if (!id && process.env.NODE_ENV === "production") {
    const script = await fetch("/sw.js", request);
    const bytes = new TextEncoder().encode((await script.text()).replaceAll("\r\n", "\n"));
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    if (script.ok && Array.from(hash, n => n.toString(16).padStart(2, "0")).join("") === legacy) return legacy;
  }
  throw Error("version");
}

// Do not replace a working document with a maintenance response, an incomplete
// rollout or a shell whose Next.js scripts/styles aren't available yet.
export async function preparePage(target: string, signal: AbortSignal) {
  const response = await fetch(location.pathname, { signal, redirect: "error", cache: "no-store" });
  if (!response.ok || !response.headers.get("content-type")?.includes("text/html")) return false;
  const html = new DOMParser().parseFromString(await response.text(), "text/html");
  if ((html.documentElement.dataset.twoBuild ?? legacy) !== target) return false;
  const assets = new Set<string>();
  for (const tag of html.querySelectorAll("script[src], link[rel=stylesheet]")) {
    const url = new URL(tag.getAttribute("src") ?? tag.getAttribute("href")!, location.origin);
    if (url.origin !== location.origin || !url.pathname.startsWith("/_next/static/")) continue;
    if (target !== legacy && url.searchParams.get("dpl") !== target) return false;
    assets.add(url.href);
  }
  if (!assets.size) return false;
  await Promise.all([...assets].map(async url => {
    const asset = await fetch(url, { signal, redirect: "error" });
    const kind = new URL(url).pathname.endsWith(".css") ? "text/css" : "javascript";
    if (!asset.ok || !asset.headers.get("content-type")?.includes(kind) || !(await asset.arrayBuffer()).byteLength) throw Error("asset");
  }));
  return await publishedBuild(signal) === target;
}

const transition = "two.pwa.transition";
export function rememberTransition(current: string, target: string) {
  // Per-window brake, including when a proxy continues serving the old HTML.
  // Never start an unguarded reload if the storage area is unavailable.
  const key = current + ">" + target;
  if (sessionStorage.getItem(transition) === key) return false;
  sessionStorage.setItem(transition, key);
  return true;
}
