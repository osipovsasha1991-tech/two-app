const publicOrigin = "https://only-two.ru";
const invitation = /^\/join\/[a-f0-9]{64}$/;
const tabs = new Set(["home", "calendar", "collection", "memories", "profile"]);

export function localRoute(value: string) {
  if (!value.startsWith("/") || /[\\\s#]/.test(value) || value.startsWith("//")) return null;
  const { pathname, searchParams } = new URL(value, publicOrigin);
  const keys = [...searchParams.keys()];
  if (new Set(keys).size !== keys.length) return null;
  const only = (...allowed: string[]) => keys.every(key => allowed.includes(key));
  const next = searchParams.get("next");
  if (next !== null && !["/", "/setup", "/space"].includes(next) && !invitation.test(next)) return null;

  if (pathname === "/space") {
    if (!only("tab", "entry", "trip", "event", "eventDate")) return null;
    if (!tabs.has(searchParams.get("tab") ?? "home")) return null;
    for (const key of ["entry", "trip", "event"]) {
      if (searchParams.has(key) && !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(searchParams.get(key)!)) return null;
    }
    const date = searchParams.get("eventDate");
    if (date && (!/^\d{4}-\d{2}-\d{2}(T[\d:.+Z-]+)?$/.test(date) || !Number.isFinite(Date.parse(date)))) return null;
  } else if (pathname === "/auth") {
    if (!only("next", "verified") || (searchParams.has("verified") && searchParams.get("verified") !== "1")) return null;
  } else if (pathname === "/auth/verify-email" || pathname === "/auth/reset-password") {
    if (!only("token", "next") || !/^[a-f0-9]{64}$/.test(searchParams.get("token") ?? "")) return null;
  } else if (keys.length || (pathname !== "/setup" && !invitation.test(pathname))) {
    return null;
  }
  return pathname + (keys.length ? "?" + searchParams : "");
}

// Custom schemes are not exclusive to our app. Secrets arrive only via HTTPS.
export function incomingRoute(raw: string, origin = publicOrigin) {
  try {
    const url = new URL(raw);
    if (url.username || url.password || url.hash) return null;
    if (url.protocol === "two:" && url.host === "space" && (!url.pathname || url.pathname === "/")) {
      return localRoute("/space" + url.search);
    }
    if (url.origin !== origin || url.protocol !== "https:" || url.pathname === "/auth") return null;
    return localRoute(url.pathname + url.search);
  } catch {
    return null;
  }
}
