// Application shell for offline reload. API responses are never cached here.
const CACHE = "shell-v2";
self.addEventListener("install", (event) =>
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      const page = await fetch("/", { cache: "reload" });
      const html = await page.clone().text();
      await cache.put("/", page);
      await cache.addAll(
        [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map(
          (m) => m[1],
        ),
      );
      await self.skipWaiting();
    })(),
  ),
);
self.addEventListener("activate", (event) =>
  event.waitUntil(self.clients.claim()),
);
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  const shell =
    url.origin === location.origin &&
    event.request.method === "GET" &&
    (url.pathname === "/" || url.pathname.startsWith("/assets/"));
  if (!shell) return;
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      try {
        const fresh = await fetch(event.request);
        if (fresh.ok) await cache.put(event.request, fresh.clone());
        return fresh;
      } catch {
        return (await cache.match(event.request)) ?? Response.error();
      }
    })(),
  );
});
