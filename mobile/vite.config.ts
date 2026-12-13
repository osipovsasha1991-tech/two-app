import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import tailwindcss from "@tailwindcss/vite";

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

export default defineConfig({
  envDir: false,
  publicDir: false,
  resolve: {
    dedupe: ["react", "react-dom"],
    alias: {
      "next/navigation": path("./src/navigation.ts"),
      "next/link": path("./src/link.tsx"),
      "next/image": path("./src/image.tsx"),
      "@": path("../web/src"),
    },
  },
  plugins: [
    tailwindcss(),
    {
      name: "two-client-boundary",
      enforce: "pre",
      transform(code, id) {
        // These are already client-only modules. RSC directives apply only to Next.
        if (id.replaceAll("\\", "/").includes("/web/src/") && /^\s*["']use client["'];/.test(code)) {
          return code.replace(/^\s*["']use client["'];/, "");
        }
      },
      load(id) {
        const name = id.replaceAll("\\", "/");
        if (/\/web\/src\/(app\/(api\/|pwa-runtime)|lib\/(auth|db|mailer|session|object-storage|security|couples)\.ts)/.test(name)
          || /\/node_modules\/(next|pg|@aws-sdk|nodemailer|web-push|bcryptjs|sharp)\//.test(name)) {
          this.error("Server or PWA module in the mobile client: " + name);
        }
      },
    },
  ],
  build: { target: "safari17", sourcemap: false },
});
