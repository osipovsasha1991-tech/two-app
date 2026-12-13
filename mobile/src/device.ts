import { App } from "@capacitor/app";
import { Calendar } from "@capacitor/calendar";
import { Keyboard } from "@capacitor/keyboard";
import { Network } from "@capacitor/network";
import { Share } from "@capacitor/share";
import type { DeviceActions } from "@/components/device-actions";
import { calendarDraft } from "./calendar";
import { serviceOrigin, uploadAttachment } from "./api";
import { back } from "./navigation";
import { incomingRoute } from "./routes";

export const actions: DeviceActions = {
  uploadAttachment,
  async addToCalendar(event) {
    // One occurrence, explicitly confirmed in Apple's editor. No calendar read access.
    try {
      await Calendar.createEventInteractively(calendarDraft(event));
    } catch (error) {
      if ((error as { code?: string }).code !== "OS-PLUG-CLDR-0006") throw error;
    }
  },
  async sharePhoto(path, title) {
    if (!/^\/api\/couples\/photos\/[a-f0-9-]{36}$/i.test(path)) throw new Error("Неверная ссылка.");
    try {
      await Share.share({ title, url: (await serviceOrigin()) + path });
    } catch (error) {
      if (!(error instanceof Error && error.message === "Share canceled")) throw error;
    }
  },
};

// Installed once per WebView. No push registration without backend support and consent.
export async function connectDevice(open: (path: string) => void, online: (connected: boolean) => void) {
  const origin = await serviceOrigin();
  const handle = ({ url }: { url: string }) => {
    const route = incomingRoute(url, origin);
    if (route) open(route);
  };
  await App.addListener("appUrlOpen", handle);
  const launch = await App.getLaunchUrl();
  if (launch) handle(launch);
  await App.addListener("edgeGesture", ({ phase, swipeEdge }) => {
    if (phase === "commit" && swipeEdge === "left") back();
  });
  await App.addListener("resume", async () => {
    if (location.pathname !== "/space") return;
    try {
      const session = await fetch("/api/auth/me", { cache: "no-store" });
      if (session.status === 401 && location.pathname === "/space") open("/auth");
    } catch {
      // An interrupted connection does not establish that the session expired.
    }
  });
  await Network.addListener("networkStatusChange", status => online(status.connected));
  online((await Network.getStatus()).connected);
  await Keyboard.addListener("keyboardDidShow", () => {
    document.activeElement?.scrollIntoView({ block: "nearest" });
  });
}
