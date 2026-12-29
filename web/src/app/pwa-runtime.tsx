"use client";

import { useEffect, useState } from "react";
import { observeActivity, updateBlocked } from "./pwa-activity";
import { preparePage, publishedBuild, rememberTransition } from "./pwa-version";

// Worker activation is independent of page replacement. A second window can
// keep editing with the same registration and its original immutable assets.
function monitorBuild() {
  const events = new AbortController();
  const options = { signal: events.signal };
  const current = process.env.NEXT_PUBLIC_TWO_BUILD;
  const workers = navigator.serviceWorker;
  const stopObserving = observeActivity();
  let registration: ServiceWorkerRegistration | undefined;
  let timer: number | undefined;
  let inFlight = false;
  let reloading = false;
  let requested = false;
  let retry = 5000;
  let candidate: string | undefined;
  let lastCheck = 0;

  function activateWaiting() {
    registration?.waiting?.postMessage("TWO_SKIP_WAITING");
  }
  function installing() {
    const next = registration?.installing;
    next?.addEventListener("statechange", () => {
      if (next.state === "installed") activateWaiting();
    }, options);
  }
  function schedule(delay: number) {
    window.clearTimeout(timer);
    if (!events.signal.aborted && !reloading && !document.hidden) timer = window.setTimeout(check, delay);
  }
  function wake() {
    if (document.hidden || reloading) return;
    if (inFlight) requested = true;
    else schedule(100);
  }
  async function check() {
    if (document.hidden || inFlight || reloading || events.signal.aborted) return;
    inFlight = true;
    let delay = 120000;
    try {
      if (workers && !registration) {
        registration = await navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" });
        if (events.signal.aborted) return;
        registration.addEventListener("updatefound", installing, options);
        installing();
        activateWaiting();
      }
      if (!current) return;
      if (candidate && updateBlocked()) { delay = 1500; return; }
      const signal = AbortSignal.timeout(20000);
      const target = await publishedBuild(signal);
      if (target === current) registration?.active?.postMessage({type:"TWO_PREPARE_SHOPPING",build:current});
      if (registration && (target !== current || Date.now() - lastCheck > 3600000)) {
        await registration.update();
        lastCheck = Date.now();
        activateWaiting();
      }
      candidate = target !== current ? target : undefined;
      if (candidate) {
        if (updateBlocked() || registration?.installing) { delay = 1500; return; }
        if (!await preparePage(target, signal)) throw Error("not ready");
        if (document.hidden || events.signal.aborted || updateBlocked()) { delay = 1500; return; }
        if (!rememberTransition(current, target)) return;
        reloading = true;
        window.dispatchEvent(new Event("two:before-update"));
        window.location.reload();
      }
      retry = 5000;
    } catch {
      delay = retry;
      retry = Math.min(120000, retry * 2);
    } finally {
      inFlight = false;
      schedule(requested ? 300 : delay);
      requested = false;
    }
  }
  for (const name of ["online","pageshow","focus"]) window.addEventListener(name, wake, options);
  document.addEventListener("visibilitychange", wake, options);
  workers?.addEventListener("controllerchange", wake, options);
  workers?.addEventListener("message", e => {
    if (e.data === "TWO_NAVIGATION_CHECK") e.ports[0]?.postMessage(!updateBlocked());
  }, options);
  wake();
  return () => {
    events.abort();
    window.clearTimeout(timer);
    stopObserving();
  };
}

export default function PwaRuntime() {
  const [offline, setOffline] = useState(false);
  useEffect(monitorBuild, []);

  useEffect(() => {
    let active=true;
    let revision=0;
    const updateStatus = () => {
      const current=++revision;
      if(navigator.onLine){setOffline(false);return;}
      // Private networks may have access to TWO without Internet connectivity.
      void fetch("/api/health",{cache:"no-store",signal:AbortSignal.timeout(4000)})
        .then(response=>response.status===204,()=>false)
        .then(ok=>{if(active && current===revision)setOffline(!ok);});
    };
    window.addEventListener("online", updateStatus);
    window.addEventListener("offline", updateStatus);
    updateStatus();

    return () => {
      active=false;
      window.removeEventListener("online", updateStatus);
      window.removeEventListener("offline", updateStatus);
    };
  }, []);

  if (!offline || document.querySelector("[data-shopping-shell]")) return null;
  return <div role="status" data-offline-banner="" className="pointer-events-none fixed inset-x-3 top-3 z-[100] flex items-center justify-center gap-3 rounded-xl bg-[var(--color-primary)] px-4 py-3 text-center text-sm text-white shadow-lg">
    <span>Нет соединения. Офлайн доступны сохранённые покупки, календарь, коллекции, фото, документы и чат.</span>
  </div>;
}
