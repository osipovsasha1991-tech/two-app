"use client";

import { useEffect, useState } from "react";

export default function PwaRuntime() {
  const [offline, setOffline] = useState(false);
  const [waitingWorker, setWaitingWorker] = useState<ServiceWorker | null>(null);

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

    if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
      void navigator.serviceWorker.register("/sw.js", { scope: "/" }).then((registration) => {
        if (registration.waiting) setWaitingWorker(registration.waiting);
        registration.addEventListener("updatefound", () => {
          const worker = registration.installing;
          worker?.addEventListener("statechange", () => {
            if (worker.state === "installed" && navigator.serviceWorker.controller) setWaitingWorker(worker);
          });
        });
        void registration.update().catch(() => undefined);
      }).catch(() => undefined);
    }

    return () => {
      active=false;
      window.removeEventListener("online", updateStatus);
      window.removeEventListener("offline", updateStatus);
    };
  }, []);

  function activateUpdate() {
    if (!waitingWorker) return;
    const reloadOnControl = () => window.location.reload();
    navigator.serviceWorker.addEventListener("controllerchange", reloadOnControl, { once: true });
    waitingWorker.postMessage("TWO_SKIP_WAITING");
  }

  if (!offline && !waitingWorker) return null;
  return <div role="status" className="fixed inset-x-3 top-3 z-[100] flex items-center justify-center gap-3 rounded-xl bg-[var(--color-primary)] px-4 py-3 text-center text-sm text-white shadow-lg">
    {offline && <span>Нет соединения. Личные данные не сохраняются на устройстве.</span>}
    {waitingWorker && <><span>Доступно обновление приложения.</span><button type="button" onClick={activateUpdate} className="rounded-full border border-white/60 px-3 py-1">Обновить</button></>}
  </div>;
}
