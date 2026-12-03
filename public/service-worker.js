importScripts("./release.js");

const PREFIX = "giveaway-static-";
const STATIC_CACHE = `${PREFIX}${self.GIVEAWAY_RELEASE}`;
const PRIVATE_CACHE = "giveaway-private-v1";
const resources = new Map(Object.entries(self.GIVEAWAY_ASSETS).map(([file, hash]) => {
  const url = new URL(file, self.location.origin).href;
  return [url, `${url}?v=${hash}`];
}));
resources.set(new URL("/", self.location.origin).href, resources.get(new URL("/index.html", self.location.origin).href));
resources.set(new URL("/admin", self.location.origin).href, resources.get(new URL("/admin/index.html", self.location.origin).href));
resources.set(new URL("/admin/", self.location.origin).href, resources.get(new URL("/admin/index.html", self.location.origin).href));

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(STATIC_CACHE);
    const queue = [...new Set(resources.values())];
    await Promise.all(Array.from({ length: 4 }, async () => {
      while (queue.length) {
        const url = queue.pop();
        const response = await caches.match(url) || await fetch(url, { cache: "reload" });
        if (!response.ok) throw new Error(`Offline asset failed: ${url}`);
        await cache.put(url, response);
      }
    }));
    if (!self.registration.active) await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    await Promise.all((await caches.keys()).filter((key) => key.startsWith(PREFIX) && key !== STATIC_CACHE).map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

async function readCache(name, key) {
  try { return await (await caches.open(name)).match(key); } catch { return undefined; }
}

async function store(name, key, response) {
  if (!response.ok) return;
  try { await (await caches.open(name)).put(key, response.clone()); } catch { /* Storage must not block a successful request. */ }
}

function unavailable() {
  return new Response(JSON.stringify({ error: "Нет связи с сервером. Попробуй ещё раз, когда появится интернет." }), { status: 503, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
}

async function stateRequest(request) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  try {
    const response = await fetch(request, { signal: controller.signal });
    if (response.status === 401) await caches.delete(PRIVATE_CACHE);
    if (response.ok) { await store(PRIVATE_CACHE, request, response); return response; }
    if (response.status < 500) return response;
  } catch { /* Fall back to the last confirmed server state for viewing only. */ }
  finally { clearTimeout(timer); }
  const cached = await readCache(PRIVATE_CACHE, request);
  if (!cached) return unavailable();
  const headers = new Headers(cached.headers);
  headers.set("X-Giveaway-Offline", "1");
  return new Response(await cached.text(), { headers });
}

async function giftRequest(request) {
  const cached = await readCache(PRIVATE_CACHE, request);
  if (cached) return cached;
  try {
    const response = await fetch(request);
    if (response.status === 401) await caches.delete(PRIVATE_CACHE);
    await store(PRIVATE_CACHE, request, response);
    return response;
  } catch { return unavailable(); }
}

self.addEventListener("message", (event) => {
  if (event.data?.type === "ACTIVATE_UPDATE") {
    event.waitUntil(self.skipWaiting());
    return;
  }
  if (event.data?.type !== "CACHE_OPENED_GIFTS" || !Array.isArray(event.data.urls)) return;
  event.waitUntil(Promise.all(event.data.urls.slice(0, 31).map(async (value) => {
    const url = new URL(value, self.location.origin);
    if (url.origin !== self.location.origin || !/^\/api\/gifts\/\d+$/.test(url.pathname) || !/^[a-f0-9]{16}$/.test(url.searchParams.get("v") || "")) return;
    await giftRequest(new Request(url, { credentials: "same-origin" }));
  })));
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname === "/api/logout" && request.method === "POST") {
    event.respondWith((async () => {
      const response = await fetch(request);
      if (response.ok) await caches.delete(PRIVATE_CACHE);
      return response;
    })());
    return;
  }
  if (request.method !== "GET") return;
  if (url.pathname === "/api/state") { event.respondWith(stateRequest(request)); return; }
  if (/^\/api\/gifts\/\d+$/.test(url.pathname) && /^[a-f0-9]{16}$/.test(url.searchParams.get("v") || "")) {
    event.respondWith(giftRequest(request)); return;
  }
  url.search = "";
  const key = resources.get(url.href);
  if (!key) return; // Admin API, login and mutations always go directly to the server.
  event.respondWith((async () => {
    const cached = await readCache(STATIC_CACHE, key);
    if (cached) return cached;
    const response = await fetch(request);
    await store(STATIC_CACHE, key, response);
    return response;
  })());
});
