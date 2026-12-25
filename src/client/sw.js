// Offline cache for the chat library.
//
// - assets (app.<hash>.js/css, chunks/, KaTeX): cache-first; their names change with content
// - chat chunks with ?v=<content version> (answers, widgets, markdown, frames): immutable,
//   cache-first, kept across deploys until that chat changes (then the old copies go)
// - pages and anything unversioned: network-first (a short wait), cached copy when offline
//
// Content and assets live in caches that survive deploys, so publishing one chat no longer
// throws away every chat a reader saved for offline. The app version is in this file, so a
// new app still installs a new worker.
const VERSION = '__VERSION__';
const ASSETS = 'chat-mirror-assets';
const CONTENT = 'chat-mirror-content';
const KEEP_APP_VERSIONS = 3; // older cached pages keep working offline with the app they were built with
const NET_WAIT = 3500;

self.addEventListener('install', (event) => {
  event.waitUntil(
    Promise.all([
      caches.open(ASSETS).then((c) => c.addAll([`./assets/app.${VERSION}.js`, `./assets/app.${VERSION}.css`, './assets/katex/katex.min.css'].map((u) => new Request(u, { cache: 'reload' })))),
      caches.open(CONTENT).then((c) => c.addAll(['./', './index.html'].map((u) => new Request(u, { cache: 'reload' })))),
    ]).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      // Caches of the old layout (one cache per build, wiped on every deploy).
      for (const k of await caches.keys()) if (/^chat-mirror-[a-z0-9]+$/.test(k) && k !== ASSETS && k !== CONTENT) await caches.delete(k);
      // Keep the last few app versions; drop older app.<v>.js/css.
      const assets = await caches.open(ASSETS);
      const log = (await (await assets.match('./__versions'))?.json().catch(() => null)) || [];
      const versions = [VERSION, ...log.filter((v) => v !== VERSION)].slice(0, KEEP_APP_VERSIONS);
      await assets.put('./__versions', new Response(JSON.stringify(versions), { headers: { 'Content-Type': 'application/json' } }));
      for (const req of await assets.keys()) {
        const m = new URL(req.url).pathname.match(/\/app\.([a-z0-9]+)\.(js|css)$/);
        if (m && !versions.includes(m[1])) await assets.delete(req);
      }
      await self.clients.claim();
    })()
  );
});

self.addEventListener('message', (event) => {
  // Page asks us to pre-cache a list of URLs ("Save for offline").
  if (event.data?.type === 'precache' && Array.isArray(event.data.urls)) {
    event.waitUntil(
      caches.open(CONTENT).then(async (c) => {
        let done = 0;
        for (const u of event.data.urls) {
          try {
            const req = new Request(u);
            if (!(await c.match(req))) await store(c, req, await fetch(req));
          } catch {}
          done++;
        }
        event.source?.postMessage({ type: 'precached', done, total: event.data.urls.length });
      })
    );
  }
});

/** Cache a response; for a versioned chunk, drop its copies from other versions. */
async function store(cache, req, res) {
  if (!res.ok) return res;
  const url = new URL(req.url);
  if (url.searchParams.has('v')) {
    for (const old of await cache.keys(req, { ignoreSearch: true })) if (old.url !== req.url) await cache.delete(old);
    // Locked chunks used to be .bin: drop that copy once the .enc.json one is here.
    if (url.pathname.endsWith('.enc.json')) await cache.delete(url.origin + url.pathname.replace(/\.enc\.json$/, '.bin'), { ignoreSearch: true });
  }
  await cache.put(url.searchParams.has('find') ? url.origin + url.pathname : req, res.clone());
  return res;
}

const timeout = (ms) => new Promise((r) => setTimeout(r, ms));

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  if (/\/assets\//.test(url.pathname)) {
    event.respondWith(
      caches.open(ASSETS).then(async (c) => (await c.match(req, { ignoreSearch: true })) || fetch(req).then((res) => (res.ok && c.put(req, res.clone()), res)))
    );
    return;
  }
  if (url.searchParams.has('v')) {
    event.respondWith(caches.open(CONTENT).then(async (c) => (await c.match(req)) || fetch(req).then((res) => store(c, req, res))));
    return;
  }
  // Pages, the library, titles: the network decides (another build may be live), unless it
  // is slow or gone. Ask the server, not the HTTP cache (Pages lets browsers keep files 10 min).
  event.respondWith(
    caches.open(CONTENT).then(async (c) => {
      const net = fetch(req, { cache: 'no-cache' }).then((res) => store(c, req, res));
      const cached = () => c.match(req, { ignoreSearch: true });
      try {
        return await Promise.race([net, timeout(NET_WAIT).then(async () => (await cached()) || net)]);
      } catch {
        return (await cached()) || Response.error();
      }
    })
  );
});
