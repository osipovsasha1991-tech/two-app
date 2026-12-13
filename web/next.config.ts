
import type { NextConfig } from "next";
import { shouldUpgradeInsecureRequests } from "./src/lib/security-headers-core.mjs";

const nextConfig: NextConfig = {
  serverExternalPackages: ["libheif-js", "exifr"],
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async headers() {
    const securityHeaders = [
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "X-Frame-Options", value: "DENY" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      { key: "Permissions-Policy", value: "camera=(), microphone=(self), geolocation=(), browsing-topics=()" },
    ];
    if (process.env.NODE_ENV === "production") {
      securityHeaders.push({ key: "Strict-Transport-Security", value: "max-age=31536000" });
      const upgradeInsecureRequests = shouldUpgradeInsecureRequests(process.env.APP_URL);
      securityHeaders.push({
        key: "Content-Security-Policy",
        value: `default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; media-src 'self' blob:; img-src 'self' https://s3.twcstorage.ru data: blob:; font-src 'self' data:; connect-src 'self' https://s3.twcstorage.ru; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'${upgradeInsecureRequests ? "; upgrade-insecure-requests" : ""}`,
      });
    }
    return [
      { source: "/:path*", headers: securityHeaders },
      { source: "/sw.js", headers: [{ key: "Cache-Control", value: "no-cache, no-store, must-revalidate" }, { key: "Service-Worker-Allowed", value: "/" }] },
    ];
  },
};

export default nextConfig;
