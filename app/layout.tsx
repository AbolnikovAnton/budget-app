import PwaRegistration from "@/components/pwa-registration";
import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Вместе — семейный бюджет",
  description: "Спокойный контроль общих расходов. Quiet family budgeting.",
  robots: { index: false, follow: false },
  manifest: "/manifest.webmanifest", icons: { icon: "/icons/icon-192.png", apple: "/icons/icon-180.png" },
  appleWebApp: { capable: true, title: "Вместе", statusBarStyle: "default" }
};

export const viewport: Viewport = { themeColor: "#142921" };

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="ru" suppressHydrationWarning><body>{children}<PwaRegistration /></body></html>;
}
