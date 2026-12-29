// 인터넷이 없어도 앱이 열리게 앱 파일만 보관한다. 자산 자료는 여기에 넣지 않는다.
const CACHE = "itam-app-14";
const FILES = ["./", "index.html", "style.css", "manifest.webmanifest", "icon.png", "vendor/xlsx.full.min.js",
  "js/1-schema.js", "js/2-crypto.js", "js/3-store.js", "js/4-excel.js", "js/5-contracts.js", "js/5-rules.js", "js/6-ai.js", "js/7-import.js", "js/7-worklist.js", "js/8-screens.js", "js/9-main.js"];

self.addEventListener("install", (event) => event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener("activate", (event) => event.waitUntil(
  caches.keys().then((names) => Promise.all(names.filter((n) => n.startsWith("itam-app-") && n !== CACHE).map((n) => caches.delete(n)))).then(() => self.clients.claim())));
// 인터넷이 되면 늘 새 파일을 받고, 안 되면 보관한 파일을 쓴다.
self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET" || new URL(event.request.url).origin !== self.location.origin) return;
  event.respondWith(fetch(event.request).then((response) => {
    if (response.ok) { const copy = response.clone(); event.waitUntil(caches.open(CACHE).then((cache) => cache.put(event.request, copy))); }
    return response;
  }).catch(async () => (await caches.match(event.request, { ignoreSearch: true })) || Response.error()));
});
