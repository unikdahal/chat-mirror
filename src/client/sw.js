// Offline cache for the chat library.
// - assets (js/css/fonts): cache-first (versioned per build)
// - pages + widget programs: stale-while-revalidate, so a chat you've opened once
//   keeps working with no network (e.g. on a train, or a flaky office proxy).
const CACHE = 'chat-mirror-__VERSION__';

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((c) => c.addAll(['./', './index.html', './assets/app.__VERSION__.js', './assets/app.__VERSION__.css', './assets/katex/katex.min.css'].map((u) => new Request(u, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('chat-mirror-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  // Page asks us to pre-cache a list of URLs ("Save for offline").
  if (event.data?.type === 'precache' && Array.isArray(event.data.urls)) {
    event.waitUntil(
      caches.open(CACHE).then(async (c) => {
        let done = 0;
        for (const u of event.data.urls) {
          try {
            await c.add(u);
          } catch {}
          done++;
        }
        event.source?.postMessage({ type: 'precached', done, total: event.data.urls.length });
      })
    );
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  const isAsset = /\/assets\//.test(req.url);
  event.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const hit = await cache.match(req, { ignoreSearch: true });
      if (hit && isAsset) return hit;
      // Ask the server, not the HTTP cache: GitHub Pages lets browsers keep files for
      // 10 minutes, and a page from the previous build must not be stored as current.
      const net = fetch(req, { cache: 'no-cache' })
        .then((res) => {
          if (res.ok) cache.put(req, res.clone());
          return res;
        })
        .catch(() => hit || Response.error());
      return hit || net;
    })
  );
});
