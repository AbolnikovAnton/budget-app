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
  return <html lang="ru" suppressHydrationWarning><body>
    <noscript>
      <main className="no-script-message">
        <h1>Вместе: нужен JavaScript</h1>
        <p>Включите JavaScript в настройках браузера, затем обновите страницу. Без JavaScript приложение не может загрузить бюджет или сохранить изменения.</p>
        <div lang="en">
          <h2>Together: JavaScript required</h2>
          <p>Enable JavaScript in your browser, then reload this page. The app cannot load your budget or save changes without it.</p>
        </div>
      </main>
    </noscript>
    <div className="requires-js">{children}</div>
    <PwaRegistration />
  </body></html>;
}
