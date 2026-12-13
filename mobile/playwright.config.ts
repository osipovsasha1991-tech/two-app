import { defineConfig } from "@playwright/test";

const baseURL = "http://127.0.0.1:4178";

export default defineConfig({
  testDir: "./tests",
  testMatch: "*.spec.ts",
  use: {
    baseURL, viewport: { width: 390, height: 844 },
    hasTouch: true, isMobile: true, locale: "ru-RU",
  },
  projects: [
    { name: "chromium", use: { browserName: "chromium" } },
    { name: "webkit", use: { browserName: "webkit" } },
  ],
  webServer: {
    command: "npm exec -- vite preview --host 127.0.0.1 --port 4178 --strictPort",
    url: baseURL,
    reuseExistingServer: false,
  },
});
