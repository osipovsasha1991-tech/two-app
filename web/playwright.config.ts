import { defineConfig } from "@playwright/test";

const configuredUrl = process.env.TWO_E2E_APP_URL;
if (!configuredUrl) throw new Error("TWO_E2E_APP_URL must point to an already-running local TWO test app.");

let baseURL: string;
try {
  const parsed = new URL(configuredUrl);
  if (parsed.hostname !== "127.0.0.1" ||
      parsed.protocol !== "http:" || parsed.username || parsed.password || parsed.pathname !== "/" || parsed.search || parsed.hash) {
    throw new Error();
  }
  baseURL = parsed.origin;
} catch {
  throw new Error("TWO_E2E_APP_URL must be an HTTP origin on 127.0.0.1; remote URLs are refused.");
}

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: false,
  forbidOnly: true,
  retries: 0,
  timeout: 30_000,
  reporter: "list",
  outputDir: "test-results/e2e",
  use: {
    baseURL,
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
    video: "retain-on-failure",
    locale: "ru-RU",
    timezoneId: "Europe/Moscow",
  },
  projects: [
    { name: "chromium-desktop", use: { browserName: "chromium", viewport: { width: 1440, height: 1000 } } },
    { name: "chromium-iphone-emulation", use: { browserName: "chromium", viewport: { width: 430, height: 932 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true } },
    { name: "webkit-iphone-emulation", use: { browserName: "webkit", viewport: { width: 430, height: 932 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true } },
  ],
  webServer: {
    command: "node scripts/e2e-server.mjs",
    url: `${baseURL}/api/health`,
    reuseExistingServer: false,
    timeout: 120_000,
    stdout: "pipe",
    stderr: "pipe",
  },
});
