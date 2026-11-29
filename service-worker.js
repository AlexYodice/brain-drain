const cacheName = "__CACHE_NAME__";
const shell = ["__SHELL_ASSETS__"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(cacheName).then((cache) => cache.addAll(shell)));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(
    keys.filter((key) => key.startsWith("brain-drain-shell-") && key !== cacheName)
      .map((key) => caches.delete(key))
  )));
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || event.request.method !== "GET" ||
      /^\/(api|health)(\/|$)/.test(url.pathname)) return;

  if (event.request.mode === "navigate") {
    event.respondWith(fetch(event.request).catch(async () => {
      const cache = await caches.open(cacheName);
      return cache.match("/index.html");
    }));
  } else if (shell.includes(url.pathname)) {
    event.respondWith(caches.open(cacheName).then(async (cache) =>
      (await cache.match(url.pathname)) ?? fetch(event.request)
    ));
  }
});
