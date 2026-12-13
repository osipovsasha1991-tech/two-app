const publicOrigin = "https://only-two.ru";
const invitation = /^\/join\/[a-f0-9]{64}$/;
const tabs = new Set(["home", "calendar", "collection", "memories", "profile"]);
const modules = new Set(["recipe", "shopping", "task", "trips", "finance", "place", "note", "link", "goal", "habit", "date_idea", "media"]);

export function localRoute(value: string) {
  if (!value.startsWith("/") || /[\\\s#]/.test(value) || value.startsWith("//")) return null;
  const { pathname, searchParams } = new URL(value, publicOrigin);
  const keys = [...searchParams.keys()];
  if (new Set(keys).size !== keys.length) return null;
  const only = (...allowed: string[]) => keys.every(key => allowed.includes(key));
  const next = searchParams.get("next");
  if (next !== null && !["/", "/setup", "/space"].includes(next) && !invitation.test(next)) return null;

  if (pathname === "/space") {
    const tab = searchParams.get("tab") ?? "home";
    if (!tabs.has(tab)) return null;
    const allowed = tab === "memories" ? ["photo", "album", "albumTab"]
      : tab === "collection" ? ["entry", "trip", "module"]
      : tab === "calendar" ? ["event", "eventDate", "createEvent"]
      : tab === "profile" ? ["settings"] : [];
    if (!only("tab", ...allowed)) return null;
    if (searchParams.has("module") && !modules.has(searchParams.get("module")!)) return null;
    if (searchParams.has("albumTab") && !["all", "personal", "shared", "trips"].includes(searchParams.get("albumTab")!)) return null;
    for (const flag of ["settings", "createEvent"]) {
      if (searchParams.has(flag) && searchParams.get(flag) !== "1") return null;
    }
    for (const key of ["entry", "trip", "event", "photo", "album"]) {
      if (searchParams.has(key) && !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(searchParams.get(key)!)) return null;
    }
    const date = searchParams.get("eventDate");
    if (date !== null && (!/^\d{4}-\d{2}-\d{2}(T[\d:.+Z-]+)?$/.test(date) || !Number.isFinite(Date.parse(date)))) return null;
  } else if (pathname === "/auth") {
    if (!only("next", "verified") || (searchParams.has("verified") && searchParams.get("verified") !== "1")) return null;
  } else if (pathname === "/auth/verify-email" || pathname === "/auth/reset-password") {
    if (!only("token", "next") || !/^[a-f0-9]{64}$/.test(searchParams.get("token") ?? "")) return null;
  } else if (keys.length || (pathname !== "/setup" && !invitation.test(pathname))) {
    return null;
  }
  return pathname + (keys.length ? "?" + searchParams : "");
}

export function notificationRoute(path: unknown) {
  if (typeof path !== "string" || !/^\/space(?:\?|$)/.test(path)) return null;
  const route = localRoute(path);
  return route?.split("?")[0] === "/space" ? route : null;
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
