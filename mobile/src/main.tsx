import { lazy, Suspense, useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import Auth from "@/app/auth/page";
import ResetPassword from "@/app/auth/reset-password/reset-password-form";
import VerifyEmail from "@/app/auth/verify-email/verify-email-form";
import Join from "@/app/join/[token]/page";
import Setup from "@/app/setup/page";
import { AccountSettings, PrivacyPolicy } from "./settings";
import { DeviceActionsContext, MobileShellContext } from "@/components/device-actions";
import { api, installTransport, ios } from "./api";
import { actions, connectDevice, syncWidgets } from "./device";
import { screen, subscribe, useRouter } from "./navigation";
import { localRoute } from "./routes";
import { SpaceBoundary, tabIcons } from "./space-ui";
import "./mobile.css";

const Space = lazy(() => import("@/app/space/page"));

function Screen() {
  const current = useSyncExternalStore(subscribe, screen);
  const query = new URLSearchParams(location.search);
  const token = query.get("token") ?? "";
  if (current === "/space") return <SpaceBoundary><Space /></SpaceBoundary>;
  if (location.pathname === "/setup") return <><Setup /><footer className="two-footer"><AccountSettings /></footer></>;
  if (location.pathname.startsWith("/join/")) return <Join key={current} />;
  if (location.pathname === "/auth/reset-password") return <ResetPassword key={current} initialToken={token} />;
  if (location.pathname === "/auth/verify-email") {
    return <VerifyEmail key={current} initialToken={token} initialNext={query.get("next") ?? "/setup"} />;
  }
  return <><Auth key={current} /><footer className="two-footer"><PrivacyPolicy /></footer></>;
}

function Skeleton() {
  return <section role="status" className="two-skeleton" aria-label="Открываем TWO">
    <p className="brand">TWO</p>
    <div aria-hidden="true"><i /><i /><i /><i /></div>
  </section>;
}

type Outage = "offline" | "restored" | "server";

function Client() {
  const router = useRouter();
  const [outage, setOutage] = useState<Outage | null>(navigator.onLine ? null : "offline");
  const [busy, setBusy] = useState(false);
  const [deviceError, setDeviceError] = useState(false);
  const [startup, setStartup] = useState(0);
  const [refresh, setRefresh] = useState<Record<string, number>>({});
  const pending = useRef(false);

  const reload = useCallback(async (trigger: "resume" | "retry" | "pull") => {
    if (pending.current) return;
    if (trigger !== "retry" && location.pathname !== "/space") return;
    if (trigger === "pull" && document.querySelector('[role="dialog"], input:focus, textarea:focus')) return;
    pending.current = true;
    setBusy(true);
    try {
      const session = await fetch("/api/auth/me", { cache: "no-store" });
      if (session.status === 401) {
        if (["/space", "/setup"].includes(location.pathname)) router.replace("/auth");
      } else if (!session.ok) {
        throw new Error();
      } else if (location.pathname === "/auth" && trigger === "retry") {
        const mine = await fetch("/api/couples/mine", { cache: "no-store" });
        if (!mine.ok) throw new Error();
        router.replace((await mine.json()).couple ? "/space" : "/setup");
      } else if (location.pathname === "/space") {
        window.dispatchEvent(new Event("two:calendar-data-updated"));
        const panel = document.querySelector<HTMLElement>("[data-space-tab]:not([hidden])");
        if (!panel) setStartup(value => value + 1);
        const tab = panel?.dataset.spaceTab;
        if (trigger !== "resume" && (tab === "collection" || tab === "memories") &&
            !panel?.querySelector("form, [role=dialog], [aria-busy=true]")) {
          setRefresh(prev => ({ ...prev, [tab]: (prev[tab] ?? 0) + 1 }));
        }
        if (ios) void syncWidgets().catch(() => undefined);
      }
      setOutage(null);
    } catch { setOutage(navigator.onLine ? "server" : "offline"); }
    finally { setBusy(false); pending.current = false; }
  }, [router]);

  useEffect(() => {
    const change = (online: boolean) => setOutage(old => online ? old === "offline" ? "restored" : old : "offline");
    const network = () => change(navigator.onLine);
    const server = () => setOutage(navigator.onLine ? "server" : "offline");
    const resume = () => void reload("resume");
    const pull = () => void reload("pull").finally(() => {
      if (ios) void api.endRefresh().catch(() => setDeviceError(true));
    });
    if (ios) void connectDevice(router.replace, change).catch(() => setDeviceError(true));
    window.addEventListener("online", network);
    window.addEventListener("offline", network);
    window.addEventListener("two:unavailable", server);
    window.addEventListener("two:resume", resume);
    window.addEventListener("two:pull", pull);
    return () => {
      window.removeEventListener("online", network);
      window.removeEventListener("offline", network);
      window.removeEventListener("two:unavailable", server);
      window.removeEventListener("two:resume", resume);
      window.removeEventListener("two:pull", pull);
    };
  }, [router, reload]);

  return <DeviceActionsContext.Provider value={ios ? actions : null}>
    <MobileShellContext.Provider value={{ tabIcons, settings: <AccountSettings />, loading: <Skeleton />, refresh }}>
      <div inert={!!outage} aria-hidden={outage ? true : undefined} className="two-client">
        <Suspense fallback={<Skeleton />}><Screen key={startup} /></Suspense>
      </div>
      {deviceError && <aside className="connection-notice" role="status">
        Часть функций устройства недоступна.
        <button onClick={() => setDeviceError(false)}>Закрыть</button>
      </aside>}
      {outage && <section className="two-outage" aria-labelledby="outage-title">
        <div className="two-copy">
          <p className="brand">TWO</p>
          <h1 id="outage-title" role="status" aria-live="polite" tabIndex={-1} ref={title => { title?.focus(); }}>
            {outage === "offline" ? "Нет соединения" : outage === "restored" ? "Связь восстановлена" : "Сервер TWO недоступен"}
          </h1>
          <p>{outage === "offline" ? "Проверьте Wi-Fi или мобильную сеть." : "Обновите экран, чтобы продолжить."} Несохранённые изменения не отправятся автоматически.</p>
          <button type="button" className="two-primary" disabled={busy} onClick={() => void reload("retry")}>
            {busy ? "Проверяем…" : "Обновить экран"}
          </button>
          <button type="button" disabled={busy} onClick={() => {
            if (document.querySelector(".two-skeleton") && location.pathname === "/space") router.replace("/auth");
            setOutage(null);
          }}>Вернуться к экрану</button>
        </div>
      </section>}
    </MobileShellContext.Provider>
  </DeviceActionsContext.Provider>;
}

installTransport();
history.replaceState({}, "", localRoute(location.pathname + location.search) ?? "/auth");
createRoot(document.getElementById("root")!).render(<Client />);
