import { Capacitor, registerPlugin } from "@capacitor/core";

export const ios = Capacitor.getPlatform() === "ios";
type RequestData = { path: string; method: string; body?: string; timeZone?: string; multipart?: string };
type Reply = { status: number; json?: string; imageURL?: string };

export type Privacy = { face: boolean; widgets: boolean; revision: string };
export const api = registerPlugin<{
  transfer(options: { id: string; action: "cancel" | "send" }
    | { id: string; action: "start"; url: string; type: string; size: number }
    | { id: string; action: "append"; data: string }): Promise<void>;
  addListener(name: "transferProgress", handler: (data: { id: string; percent: number }) => void):
    Promise<{ remove(): Promise<void> }>;
  endRefresh(): Promise<void>;
  privacy(options: { action: "status" | "clearWidgets" } | { action: "face"; enabled: boolean }
    | ({ action: "publish"; revision: string } & import("./widgets").WidgetDates)): Promise<Privacy>;
  environment(): Promise<{ origin: string }>;
  request(options: RequestData): Promise<Reply>;
  exportFile(options: { path: string }): Promise<void>;
}>("TwoAPI");

export async function serviceOrigin() {
  const { origin } = await api.environment();
  if (!["https://only-two.ru", "https://stage.only-two.ru"].includes(origin)) throw new Error("Неизвестный сервер.");
  return origin;
}

export const offlineMessage = "Нет соединения. Проверьте сеть и повторите действие.";

export function apiPath(input: string | URL, base: string) {
  const local = new URL(base);
  const url = new URL(input, local);
  if (url.protocol !== local.protocol || url.host !== local.host || url.username || url.password || url.hash
    || !/^\/api\/(auth|couples|calendar|home|notifications|profile)(\/[a-zA-Z0-9-]+)*$/.test(url.pathname)) {
    throw new TypeError("Недопустимый адрес запроса.");
  }
  return url.pathname + url.search;
}

export function nativeFetch(request: typeof api.request, base: string): typeof fetch {
  return async (input, init = {}) => {
    if (input instanceof Request || (init.body != null && typeof init.body !== "string")) {
      throw new TypeError("Ожидается запрос TWO в формате JSON.");
    }
    const path = apiPath(input, base);
    if (path.split("?")[0] === "/api/notifications/push-subscription") {
      // APNs is a separate channel. Never subscribe this device to Web Push.
      return Response.json({ available: false }, { status: 501 });
    }
    init.signal?.throwIfAborted();
    if (navigator.onLine === false) throw new Error(offlineMessage);
    const reply = await request({
      path, method: init.method ?? "GET", body: init.body ?? undefined,
      timeZone: new Headers(init.headers).get("X-Two-Time-Zone") ?? undefined,
    }).catch(() => { throw new Error("Не удалось связаться с TWO. Повторите попытку."); });
    init.signal?.throwIfAborted();
    if (!reply.json) throw new Error("Сервер вернул неожиданный ответ.");
    return new Response(reply.json, { status: reply.status, headers: { "Content-Type": "application/json" } });
  };
}

export function installTransport() {
  const send = ios ? nativeFetch(options => api.request(options), location.href) : window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const path = String(input).split("?")[0];
    const core = ["/api/auth/me", "/api/couples/mine", "/api/auth/login", "/api/home/summary"].includes(path);
    try {
      const response = await send(input, init);
      if (core && response.status >= 500) window.dispatchEvent(new Event("two:unavailable"));
      if (response.ok && init?.method && init.method !== "GET") {
        if (["/api/auth/login", "/api/auth/change-password", "/api/auth/delete-account",
          "/api/calendar/events", "/api/couples/milestones", "/api/couples/create"].includes(path)) {
          window.dispatchEvent(new Event("two:saved"));
        }
      }
      return response;
    } catch (error) {
      if (core && !init?.signal?.aborted) window.dispatchEvent(new Event("two:unavailable"));
      throw error;
    }
  };
  if (!ios) return;
  document.addEventListener("click", event => {
    const link = event.target instanceof Element && event.target.closest("a");
    const href = link && link.getAttribute("href");
    if (!href || !href.startsWith("/api/")) return;
    event.preventDefault();
    void api.exportFile({ path: apiPath(href, location.href) })
      .catch(() => window.alert("Не удалось открыть файл. Повторите попытку."));
  });
}

export async function resolveImage(src: string) {
  const path = apiPath(src, location.href);
  const { imageURL } = await api.request({ method: "GET", path });
  if (!imageURL || new URL(imageURL).origin !== "https://s3.twcstorage.ru") throw new Error("Фото недоступно.");
  return imageURL;
}

export async function uploadAttachment(bookingId: string, file: File) {
  if (!file.size || file.size > 20 * 1024 * 1024) throw new Error("Проверьте размер файла.");
  const form = new FormData();
  form.append("file", file, file.name);
  const encoded = new Response(form);
  const multipart = encoded.headers.get("Content-Type");
  if (!multipart) throw new Error("Не удалось подготовить файл.");
  const body = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = reject;
    void encoded.blob().then(blob => reader.readAsDataURL(blob)).catch(reject);
  });
  const result = await api.request({
    method: "POST", path: `/api/couples/trips/bookings/${bookingId}/attachments`, multipart, body,
  });
  if (result.status < 200 || result.status >= 300) throw new Error("Не удалось загрузить файл.");
}
