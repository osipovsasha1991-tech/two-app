/** Keep secure production origins upgraded; local HTTP E2E origins cannot serve HTTPS assets. */
export function shouldUpgradeInsecureRequests(appUrl) {
  if (typeof appUrl !== "string" || !appUrl) return true;
  try {
    return new URL(appUrl).protocol === "https:";
  } catch {
    return true;
  }
}
