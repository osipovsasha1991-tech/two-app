import { localRoute } from "./routes";

const change = "two:screen";
let afterSignIn: string | null = null;

function navigate(path: string, replace: boolean) {
  let route = localRoute(path);
  if (!route) return;
  const previous = location.pathname;
  // Space redirects guests to /auth?next=/ and the shared sign-in screen
  // returns paired users to /space. Remember a deep link for this one hop.
  if (previous === "/space" && route === "/auth?next=%2F") {
    afterSignIn = localRoute(previous + location.search);
  } else {
    if (previous === "/auth" && route === "/space" && afterSignIn) route = afterSignIn;
    afterSignIn = null;
  }
  history[replace ? "replaceState" : "pushState"]({}, "", route);
  window.dispatchEvent(new Event(change));
  // Space owns tab selection, trip history and the two:navigate event.
  if (previous === "/space" && location.pathname === "/space") {
    window.dispatchEvent(new PopStateEvent("popstate"));
  }
  window.scrollTo(0, 0);
}

const router = {
  push: (path: string) => navigate(path, false),
  replace: (path: string) => navigate(path, true),
  // There is no RSC cache. Screens fetch on mount and update local state on writes.
  refresh: () => window.dispatchEvent(new Event(change)),
};

export function useRouter() { return router; }
export function useParams<T extends { token: string }>() { return { token: location.pathname.slice("/join/".length) } as T; }

export function subscribe(callback: () => void) {
  window.addEventListener(change, callback);
  window.addEventListener("popstate", callback);
  return () => {
    window.removeEventListener(change, callback);
    window.removeEventListener("popstate", callback);
  };
}

export function screen() {
  return location.pathname === "/space" ? "/space" : location.pathname + location.search;
}

export function back() {
  if (Array.isArray(history.state?.__twoDialogStack) && history.state.__twoDialogStack.length) {
    // TWO 3.3.3 gives each dialog its own entry. Escape would close nested dialogs together.
    history.back();
  } else if (document.querySelector('[role="dialog"],dialog[open]')) {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  } else if (history.length > 1) {
    history.back();
  } else if (location.pathname === "/space" && location.search) {
    const params = new URLSearchParams(location.search);
    if (params.get("trip")) router.replace("/space?tab=collection&module=trips");
    else if ([...params.keys()].some(key => key !== "tab")) router.replace("/space?tab=" + (params.get("tab") ?? "home"));
    else router.replace("/space");
  } else if (location.pathname !== "/space" && location.pathname !== "/auth") {
    router.replace("/auth");
  }
}
