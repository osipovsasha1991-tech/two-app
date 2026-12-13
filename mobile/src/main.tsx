import { lazy, Suspense, useEffect, useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import Auth from "@/app/auth/page";
import ResetPassword from "@/app/auth/reset-password/reset-password-form";
import VerifyEmail from "@/app/auth/verify-email/verify-email-form";
import Join from "@/app/join/[token]/page";
import Setup from "@/app/setup/page";
import { DeviceActionsContext } from "@/components/device-actions";
import { installTransport, ios, offlineMessage } from "./api";
import { actions, connectDevice } from "./device";
import { screen, subscribe, useRouter } from "./navigation";
import { localRoute } from "./routes";
import "./mobile.css";

const Space = lazy(() => import("@/app/space/page"));

function Screen() {
  const current = useSyncExternalStore(subscribe, screen);
  const query = new URLSearchParams(location.search);
  const token = query.get("token") ?? "";
  if (current === "/space") return <Space />;
  if (location.pathname === "/setup") return <Setup />;
  if (location.pathname.startsWith("/join/")) return <Join key={current} />;
  if (location.pathname === "/auth/reset-password") return <ResetPassword key={current} initialToken={token} />;
  if (location.pathname === "/auth/verify-email") {
    return <VerifyEmail key={current} initialToken={token} initialNext={query.get("next") ?? "/setup"} />;
  }
  return <Auth key={current} />;
}

function Client() {
  const router = useRouter();
  const [online, setOnline] = useState(navigator.onLine);
  const [retry, setRetry] = useState(!navigator.onLine);
  const [revision, setRevision] = useState(0);
  const [deviceError, setDeviceError] = useState(false);
  // This root lives for the lifetime of the app.
  useEffect(() => {
    const change = (connected: boolean) => {
      setOnline(connected);
      if (!connected) setRetry(true);
    };
    if (ios) {
      void connectDevice(router.replace, change).catch(() => setDeviceError(true));
      return;
    }
    const update = () => change(navigator.onLine);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, [router]);
  return <DeviceActionsContext.Provider value={ios ? actions : null}>
    {(deviceError || !online || retry) && <aside className="connection-notice" role="status">
      {!online ? offlineMessage : deviceError ? "Часть функций устройства недоступна." : "Связь восстановлена."}
      {online && retry && <button onClick={() => { setRetry(false); setRevision(value => value + 1); }}>Обновить экран</button>}
      {online && <button onClick={() => { setRetry(false); setDeviceError(false); }}>Закрыть</button>}
    </aside>}
    <Suspense fallback={<p className="connection-notice">Открываем TWO…</p>}>
      <Screen key={revision} />
    </Suspense>
  </DeviceActionsContext.Provider>;
}

installTransport();
history.replaceState({}, "", localRoute(location.pathname + location.search) ?? "/auth");
createRoot(document.getElementById("root")!).render(<Client />);
