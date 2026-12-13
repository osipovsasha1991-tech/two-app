import { PushNotifications } from "@capacitor/push-notifications";
import { notificationRoute } from "./routes";

const endpoint = "/api/notifications/apns";
type Registration = { available: boolean; subscribed: boolean };

// Web Push stores a VAPID subscription, never an APNs token. No permission prompt
// until the authenticated backend explicitly advertises an APNs provider.
export async function notificationStatus(): Promise<Registration> {
  const response = await fetch(endpoint, { cache: "no-store" });
  if (!response.ok) return { available: false, subscribed: false };
  const settings = await response.json();
  return { available: settings.available === true, subscribed: settings.subscribed === true };
}

let pending = false;
export async function listenForNotifications(open: (path: string) => void) {
  await PushNotifications.addListener("pushNotificationActionPerformed", ({ notification }) => {
    const route = notificationRoute(notification.data?.path);
    if (route) open(route);
  });
  const result = (enabled: boolean) => {
    pending = false;
    window.dispatchEvent(new CustomEvent("two:apns", { detail: enabled }));
  };
  await PushNotifications.addListener("registrationError", () => result(false));
  await PushNotifications.addListener("registration", async ({ value }) => {
    if (!pending) return;
    try {
      const reply = await fetch(endpoint, {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: value }),
      });
      if (reply.ok && (await reply.json()).subscribed === true) return result(true);
    } catch { /* No automatic replay. */ }
    await PushNotifications.unregister().catch(() => undefined);
    result(false);
  });
}

export async function setNotifications(enabled: boolean) {
  const state = await notificationStatus();
  if (!state.available) throw new Error();
  if (!enabled) {
    const reply = await fetch(endpoint, { method: "DELETE" });
    if (!reply.ok) throw new Error();
    await PushNotifications.unregister();
    return;
  }
  if ((await PushNotifications.requestPermissions()).receive !== "granted") throw new Error();
  await new Promise<void>((resolve, reject) => {
    const finish = (event?: Event) => {
      pending = false;
      window.clearTimeout(timer);
      window.removeEventListener("two:apns", finish);
      if ((event as CustomEvent | undefined)?.detail === true) resolve();
      else reject(new Error());
    };
    const timer = window.setTimeout(finish, 20000);
    window.addEventListener("two:apns", finish);
    pending = true;
    void PushNotifications.register().catch(() => finish());
  });
}
