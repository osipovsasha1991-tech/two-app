import type { Metadata, Viewport } from "next";
import "./globals.css";
import PwaRuntime from "./pwa-runtime";

export const metadata: Metadata = {
  title: "TWO — общее пространство для двоих",
  description: "Личное пространство для ваших планов, воспоминаний и общей истории.",
  metadataBase: new URL(process.env.APP_URL || "https://only-two.ru"),
  alternates: { canonical: "/" },
  openGraph: {
    type: "website",
    locale: "ru_RU",
    siteName: "TWO",
    title: "TWO — общее пространство для двоих",
    description: "Личное пространство для ваших планов, воспоминаний и общей истории.",
    images: [{ url: "/landing-couple.png", width: 1000, height: 1200, alt: "Двое вместе — пространство TWO" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "TWO — общее пространство для двоих",
    description: "Личное пространство для ваших планов, воспоминаний и общей истории.",
    images: ["/landing-couple.png"],
  },
  appleWebApp: {
    capable: true,
    title: "TWO",
    statusBarStyle: "default",
  },
};

export const viewport: Viewport = { themeColor: "#f8f6f0", colorScheme: "only light", viewportFit: "cover" };

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="ru"
      data-two-build={process.env.NEXT_PUBLIC_TWO_BUILD}
      className="h-full antialiased"
    >
      <body className="min-h-full flex flex-col"><PwaRuntime />{children}</body>
    </html>
  );
}
