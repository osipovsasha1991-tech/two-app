import { test as base } from "@playwright/test";
import { createHash } from "node:crypto";
import { connect } from "node:tls";

// Chromium validates service worker scripts separately from page navigation.
// Pin the same local leaf key as the PWA transition checks, after CA validation.
export const test = base.extend({
  launchOptions: async ({browserName, launchOptions}, provide) => {
    if (browserName !== "chromium" || process.env.TWO_E2E_DOCKER !== "1" ||
        process.env.TWO_E2E_APP_URL !== "https://two.test:13443") return provide(launchOptions);
    const pin = await new Promise<string>((resolve, reject) => {
      const socket = connect(13443, "two.test", {servername:"two.test",rejectUnauthorized:true}, () => {
        const key = socket.getPeerX509Certificate()!.publicKey.export({type:"spki",format:"der"});
        socket.end();
        resolve(createHash("sha256").update(key).digest("base64"));
      });
      socket.setTimeout(10000, () => socket.destroy(new Error("Local Caddy timeout")));
      socket.on("error", reject);
    });
    await provide({...launchOptions, args:[...launchOptions.args ?? [], "--ignore-certificate-errors-spki-list=" + pin]});
  }
});
