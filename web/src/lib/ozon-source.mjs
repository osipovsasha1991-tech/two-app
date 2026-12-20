import { productLink, rubles } from "./ozon-price.mjs";

export function offerPrice(html, url) {
  const sku = url.split("/").at(-2);
  for (const match of html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    let root;
    try { root = JSON.parse(match[1]); } catch { continue; }
    for (const item of [root?.["@graph"] ?? root].flat()) {
      if (item?.["@type"] !== "Product" || String(item.sku ?? item.productID) !== sku) continue;
      const offer = Array.isArray(item.offers) && item.offers.length === 1 ? item.offers[0] : item.offers;
      if (offer?.["@type"] !== "Offer" || offer.priceCurrency !== "RUB") continue;
      if (!/^(https?:\/\/schema\.org\/)?InStock$/.test(offer.availability)) continue;
      const cents = rubles(offer.price);
      if (cents) return cents;
    }
  }
  return null;
}

// Follow only redirects to the same SKU. Never forward cookies, user headers or query parameters.
export async function publicPrice(link, request = fetch) {
  let url = productLink(link);
  const seen = new Set();
  const signal = AbortSignal.timeout(10000);
  while (url && seen.size < 4 && !seen.has(url)) {
    seen.add(url);
    const response = await request(url, { redirect: "manual", signal, cache: "no-store", headers: { Accept: "text/html" } });
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      const destination = new URL(response.headers.get("location") || "", url);
      const canonical = productLink(destination.href);
      if (!canonical || !canonical.includes("/product/") || (url.includes("/product/") && canonical !== productLink(url))) return null;
      url = destination.origin + destination.pathname;
      continue;
    }
    if (!response.ok || !response.headers.get("content-type")?.includes("text/html") || !url.includes("/product/")) {
      await response.body?.cancel();
      return null;
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let html = "";
    let bytes = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return offerPrice(html + decoder.decode(), productLink(url));
      bytes += value.byteLength;
      if (bytes > 3_000_000) { await reader.cancel(); return null; }
      html += decoder.decode(value, { stream: true });
    }
  }
  return null;
}
