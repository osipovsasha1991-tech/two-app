import { defineConfig } from "@playwright/test";

const configuredUrl = process.env.TWO_E2E_APP_URL;
if (!configuredUrl) throw new Error("TWO_E2E_APP_URL must point to an already-running local TWO test app.");
const dockerE2e = process.env.TWO_E2E_DOCKER === "1";

let baseURL: string;
try {
  const parsed = new URL(configuredUrl);
  const allowedTarget = dockerE2e
    ? parsed.hostname === "two.test" && parsed.protocol === "https:" && parsed.port === "13443"
    : parsed.hostname === "127.0.0.1" && parsed.protocol === "http:";
  if (!allowedTarget || parsed.username || parsed.password || parsed.pathname !== "/" || parsed.search || parsed.hash) {
    throw new Error();
  }
  baseURL = parsed.origin;
} catch {
  throw new Error("TWO_E2E_APP_URL must be the fixed localhost test origin; remote URLs are refused.");
}

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: false,
  workers: 1,
  forbidOnly: true,
  retries: 0,
  timeout: 30_000,
  reporter: "list",
  outputDir: dockerE2e ? "test-results/e2e-docker" : "test-results/e2e",
  use: {
    baseURL,
    ignoreHTTPSErrors: dockerE2e,
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
    video: "retain-on-failure",
    locale: "ru-RU",
    timezoneId: "Europe/Moscow",
    serviceWorkers: "block",
  },
  projects: [
    { name: "chromium-desktop", use: { browserName: "chromium", viewport: { width: 1440, height: 1000 } } },
    { name: "chromium-iphone-15-pro-max", use: { browserName: "chromium", viewport: { width: 430, height: 932 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true } },
    { name: "webkit-iphone-16-pro-max", use: { browserName: "webkit", viewport: { width: 440, height: 956 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true } },
    { name: "webkit-compact-mobile", use: { browserName: "webkit", viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true } },
  ],
  ...(!dockerE2e ? { webServer: {
    command: "node scripts/e2e-server.mjs",
    url: `${baseURL}/api/health`,
    reuseExistingServer: false,
    timeout: 120_000,
    stdout: "pipe",
    stderr: "pipe",
  } } : {}),
});
