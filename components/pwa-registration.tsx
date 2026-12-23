"use client";
import { useEffect } from "react";
export default function PwaRegistration() {
  useEffect(() => {
    if (!("serviceWorker" in navigator) || process.env.NODE_ENV !== "production") return;
    let registration: ServiceWorkerRegistration | undefined;
    let disposed = false;
    const update = () => { if (registration) void registration.update().catch(() => {}); };
    void navigator.serviceWorker.register("/sw.js", { scope: "/", type: "module", updateViaCache: "none" }).then(result => { if (!disposed) registration = result; }).catch(() => {});
    window.addEventListener("online", update); window.addEventListener("focus", update);
    return () => { disposed = true; window.removeEventListener("online", update); window.removeEventListener("focus", update); };
  }, []);
  return null;
}
