import { Camera, MediaTypeSelection, type MediaResult } from "@capacitor/camera";
import { Haptics, NotificationType } from "@capacitor/haptics";
import { listenForNotifications } from "./notifications";
import { widgetDates } from "./widgets";
import { createImageUploader } from "./upload";
import { App } from "@capacitor/app";
import { Calendar } from "@capacitor/calendar";
import { Keyboard } from "@capacitor/keyboard";
import { Network } from "@capacitor/network";
import { Share } from "@capacitor/share";
import type { DeviceActions } from "@/components/device-actions";
import { calendarDraft } from "./calendar";
import { api, serviceOrigin, uploadAttachment } from "./api";
import { back } from "./navigation";
import { incomingRoute } from "./routes";

// Preserve the local Capacitor scheme loader before the authenticated API transport is installed.
const localFile = window.fetch.bind(window);

async function selectedFile(media: MediaResult, index: number) {
  const url = new URL(media.webPath ?? "");
  if (url.protocol !== "capacitor:" || url.host !== "localhost" || !url.pathname.startsWith("/_capacitor_file_/")) {
    throw new Error("Фото недоступно.");
  }
  const response = await localFile(url);
  if (!response.ok) throw new Error("Фото недоступно.");
  const blob = await response.blob();
  const format = /^image\/(jpeg|png|webp|heic|heif)$/.test(blob.type)
    ? blob.type.slice(6) : url.pathname.split(".").at(-1)?.toLowerCase();
  if (!format || !/^(jpe?g|png|webp|heic|heif)$/.test(format) || !blob.size) throw new Error("Формат недоступен.");
  return new File([blob], `TWO-${index + 1}.${format}`, { type: "image/" + (format === "jpg" ? "jpeg" : format) });
}

export async function syncWidgets(optIn = false) {
  const state = await api.privacy({ action: "status" });
  if (!state.widgets && !optIn) return state;
  const get = async (path: string) => {
    const response = await fetch(path, { cache: "no-store" });
    if (!response.ok) throw new Error();
    return response.json();
  };
  if (!(await get("/api/couples/mine")).couple) {
    await api.privacy({ action: "clearWidgets" });
    throw new Error();
  }
  const now = new Date();
  const range = new URLSearchParams({ from: now.toISOString(), to: new Date(+now + 366 * 86400000).toISOString() });
  const [{ dates }, { events }] = await Promise.all([
    get("/api/couples/milestones"), get("/api/calendar/events?" + range),
  ]);
  return api.privacy({ action: "publish", revision: state.revision, ...widgetDates(dates, events, now) });
}

export const actions: DeviceActions = {
  uploadImage: createImageUploader(api),
  async pickPhotos(source) {
    try {
      const items = source === "camera"
        ? [await Camera.takePhoto({ saveToGallery: false, includeMetadata: false, correctOrientation: true })]
        : (await Camera.chooseFromGallery({
          mediaType: MediaTypeSelection.Photo, allowMultipleSelection: true, limit: 5, includeMetadata: false,
        })).results;
      const files: File[] = [];
      for (const item of items) files.push(await selectedFile(item, files.length));
      return files;
    } catch (error) {
      if (["OS-PLUG-CAMR-0006", "OS-PLUG-CAMR-0020"].includes((error as { code: string }).code)) return [];
      throw error;
    }
  },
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
  await Network.addListener("networkStatusChange", status => online(status.connected));
  online((await Network.getStatus()).connected);
  await Keyboard.addListener("keyboardWillShow", () => document.body.classList.add("keyboard-open"));
  await Keyboard.addListener("keyboardWillHide", () => document.body.classList.remove("keyboard-open"));
  await Keyboard.addListener("keyboardDidShow", () => {
    document.activeElement?.scrollIntoView({ block: "nearest" });
  });
  window.addEventListener("two:saved", () => {
    void Haptics.notification({ type: NotificationType.Success }).catch(() => undefined);
    void syncWidgets().catch(() => undefined);
  });
  await listenForNotifications(open);
}
