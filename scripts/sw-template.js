import { runSync } from "/sync-runtime.mjs";
/* Public shell only. Never intercept OAuth, authenticated API, avatar, or invitation requests. */
const CACHE = "vmeste-shell-__BUILD__";
const SHELL = "/";
const staticAsset = url => url.origin === self.location.origin && (url.pathname.startsWith("/_next/static/") || url.pathname.startsWith("/icons/") || url.pathname === "/fonts/manrope-variable.ttf" || url.pathname === "/manifest.webmanifest");
async function warmShell(response, cache) {
  if (!response.ok || response.redirected || !response.headers.get("content-type")?.includes("text/html")) throw new Error("shell unavailable");
  const html = await response.clone().text();
  const assets = [...new Set([...html.matchAll(/(?:src|href)="([^"]+)"/g)].map(match => new URL(match[1], self.location.origin)).filter(staticAsset).map(url => url.href))];
  assets.push(new URL("/fonts/manrope-variable.ttf", self.location.origin).href);
  if (!assets.some(url => url.includes(".js"))) throw new Error("missing scripts");
  await Promise.all(assets.map(async url => {
    if (await cache.match(url)) return;
    const asset = await fetch(url, { credentials: "omit" });
    if (!asset.ok || asset.redirected) throw new Error("asset unavailable");
    await cache.put(url, asset);
  }));
  await cache.put(SHELL, response);
}
self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await warmShell(await fetch(SHELL, { credentials: "omit", cache: "no-store" }), cache);
  })());
});
self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key.startsWith("vmeste-shell-") && key !== CACHE) await caches.delete(key);
    await self.clients.claim();
  })());
});
self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.mode === "navigate" && url.pathname === "/" && !url.search) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE);
      try { const response = await fetch(request); if (response.status < 500) return response; } catch {}
      return await cache.match(SHELL) || Response.error();
    })());
    return;
  }
  if (!staticAsset(url)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(request);
    if (cached) return cached;
    const response = await fetch(request);
    if (response.ok && !response.redirected) await cache.put(request, response.clone()).catch(() => {});
    return response;
  })());
});

self.addEventListener("sync", event => {
  if (event.tag !== "vmeste-sync") return;
  event.waitUntil((async () => {
    const result = await runSync();
    for (const client of await self.clients.matchAll({ type: "window" })) client.postMessage({ type: "vmeste-sync-finished" });
    if (result === "retry" || result === "busy") throw new Error("sync retry");
  })());
});
