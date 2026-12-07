// Page-load benchmark for a built site, on a GitHub-Pages-like server.
//
//   node tools/perf-bench.mjs <site-dir> <chat-slug> [--slow] [--runs 3] [--password-env VAR]
//
// Serves the site with gzip + Cache-Control/ETag (like Pages), then for each run:
//   cold   = fresh browser profile; library unlocked once (remember on), chat never visited
//   repeat = same profile, second visit to the chat (HTTP cache + service worker warm)
// and reports, from navigation start:
//   text   = first assistant answer text painted in the viewport
//   widget = first interactive widget in the viewport live (hydrated)
//   lt     = main-thread long tasks (sum, ms) until widget live + 1 s
//   nodes  = DOM elements after load settles
//   wire   = bytes over the network for the chat visit
// --slow applies the "slow office" profile: 10 Mbps, 60 ms RTT, 4x CPU throttling.
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import { chromium } from 'playwright';

const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(`--${n}`) ? args[args.indexOf(`--${n}`) + 1] : d);
const [site, slug] = args;
const slow = args.includes('--slow');
const runs = Number(opt('runs', 3));
const password = process.env[opt('password-env', 'BENCH_PASSWORD')] || '';

const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.md': 'text/markdown', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json', '.bin': 'application/octet-stream', '.svg': 'image/svg+xml' };
let served = 0; // bytes sent by the server (what the network carried)
const server = http.createServer((req, res) => {
  const end = res.end.bind(res);
  res.end = (chunk, ...rest) => {
    if (chunk) served += chunk.length;
    return end(chunk, ...rest);
  };
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p.endsWith('/')) p += 'index.html';
  const file = path.join(path.resolve(site), p);
  if (!file.startsWith(path.resolve(site)) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404).end();
    return;
  }
  const body = fs.readFileSync(file);
  const etag = `"${crypto.createHash('sha1').update(body).digest('hex').slice(0, 16)}"`;
  const headers = { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'max-age=600', ETag: etag };
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, headers).end();
    return;
  }
  // Pages gzips text types only.
  if (/text|json|javascript|manifest|svg/.test(headers['Content-Type']) && /gzip/.test(req.headers['accept-encoding'] || '')) {
    res.writeHead(200, { ...headers, 'Content-Encoding': 'gzip' }).end(zlib.gzipSync(body, { level: 6 }));
  } else res.writeHead(200, headers).end(body);
});
await new Promise((r) => server.listen(0, r));
const base = `http://localhost:${server.address().port}`;

const probe = () => {
  // Runs in the page before any script.
  const t = (window.__perf = { lt: 0, ltMax: 0 });
  new PerformanceObserver((l) => {
    for (const e of l.getEntries()) {
      t.lt += e.duration;
      t.ltMax = Math.max(t.ltMax, e.duration);
    }
  }).observe({ type: 'longtask', buffered: true });
  const inView = (el) => {
    const r = el.getBoundingClientRect();
    return r.bottom > 0 && r.top < innerHeight && r.height > 0;
  };
  // Look right after each frame paints (a timeout queued in rAF runs after that frame's
  // rendering), and credit the frame: in rAF itself, content-visibility has not yet been
  // resolved for new content, so text that is about to paint still reads as empty.
  const check = (frame) => {
    if (t.text == null) {
      const a0 = document.querySelector('.cm-answer');
      if (a0 && (t.trace ||= []).length < 40) {
        const r = a0.getBoundingClientRect();
        t.trace.push([Math.round(frame), Math.round(r.top), Math.round(r.height), a0.innerText.trim().length]);
      }
      for (const a of document.querySelectorAll('.cm-answer')) {
        if (inView(a) && a.innerText.trim().length > 40) {
          t.text = frame;
          break;
        }
      }
    }
    if (t.widget == null) {
      // First interactive widget that is (at least partly) on screen.
      for (const w of document.querySelectorAll('.dl-root[data-wid]:not([data-static])')) {
        if (!inView(w)) continue;
        if (w.dataset.live === 'on') t.widget = frame;
        break;
      }
    }
  };
  const tick = () => {
    const frame = performance.now();
    setTimeout(() => check(frame), 0);
    if (t.text == null || t.widget == null) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
};

async function visit(context, url, profile) {
  const page = await context.newPage();
  if (profile) await browser.startTracing(page, { path: profile, screenshots: false, categories: ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'blink.user_timing', 'loading'] });
  const cdp = await context.newCDPSession(page);
  const servedBefore = served;
  if (slow) {
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 60, downloadThroughput: 1.25e6, uploadThroughput: 1.25e6 });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  }
  await page.goto(url, { waitUntil: 'commit' });
  const deadline = Date.now() + (slow ? 180000 : 90000);
  let r;
  while (Date.now() < deadline) {
    r = await page.evaluate(() => ({ ...window.__perf })).catch(() => ({}));
    if (r.text != null && r.widget != null) break;
    await page.waitForTimeout(250);
  }
  await page.waitForTimeout(1000);
  r = await page.evaluate(() => ({
    ...window.__perf,
    nodes: document.getElementsByTagName('*').length,
    marks: Object.fromEntries(performance.getEntriesByType('mark').filter((m) => m.name.startsWith('cm:')).slice(0, 8).map((m) => [m.name, Math.round(m.startTime)])),
    nav: (({ responseEnd, domInteractive, domContentLoadedEventEnd }) => ({ responseEnd: Math.round(responseEnd), domInteractive: Math.round(domInteractive), dcl: Math.round(domContentLoadedEventEnd) }))(performance.getEntriesByType('navigation')[0] || {}),
  }));
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 }).catch(() => {});
  if (profile) await browser.stopTracing();
  await page.close();
  return { ...r, wire: served - servedBefore };
}

async function prime(context) {
  // Unlock the library once with "remember" so chat pages open without a prompt.
  const page = await context.newPage();
  await page.goto(`${base}/index.html`);
  const form = page.locator('[data-index-unlock]');
  if (password && (await form.count()) && (await form.isVisible())) {
    await form.locator('input[name=pw]').fill(password);
    const remember = form.locator('input[name=remember]');
    if (await remember.count()) await remember.check();
    await form.locator('button[type=submit]').click();
    await page.waitForFunction(() => !document.querySelector('[data-index-unlock]') || document.querySelector('[data-index-unlock]').hidden, null, { timeout: 60000 });
  }
  // Let the service worker install so the repeat visit can use it.
  await page.waitForFunction(() => navigator.serviceWorker?.controller || !('serviceWorker' in navigator), null, { timeout: 15000 }).catch(() => {});
  await page.close();
}

const fmt = (v) => (v == null ? '—' : `${Math.round(v)}`);
const rows = [];
const browser = await chromium.launch({ channel: 'chrome' });
for (let i = 0; i < runs; i++) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await context.addInitScript(probe);
  await prime(context);
  const url = `${base}/c/${slug}/index.html`;
  const cold = await visit(context, url);
  await new Promise((r) => setTimeout(r, 3000)); // background precache / SW
  const pi = args.indexOf('--profile');
  const repeat = await visit(context, url, i === 0 && pi > 0 ? args[pi + 1] : null);
  rows.push({ cold, repeat });
  if (args.includes('--marks')) console.log(JSON.stringify({ cold: [cold.nav, cold.marks], repeat: [repeat.nav, repeat.marks] }));
  if (args.includes('--trace')) console.log(JSON.stringify({ cold: cold.trace, repeat: repeat.trace }));
  console.log(`run ${i + 1}: cold text=${fmt(cold.text)} widget=${fmt(cold.widget)} lt=${fmt(cold.lt)} nodes=${cold.nodes} wire=${(cold.wire / 1024).toFixed(0)}KB | repeat text=${fmt(repeat.text)} widget=${fmt(repeat.widget)} lt=${fmt(repeat.lt)} wire=${(repeat.wire / 1024).toFixed(0)}KB`);
  await context.close();
}
await browser.close();
server.close();
const med = (k, f) => {
  const v = rows.map((r) => r[k][f]).filter((x) => x != null).sort((a, b) => a - b);
  return v.length ? v[Math.floor(v.length / 2)] : null;
};
const summary = {};
for (const k of ['cold', 'repeat']) summary[k] = Object.fromEntries(['text', 'widget', 'lt', 'nodes', 'wire'].map((f) => [f, med(k, f)]));
console.log(JSON.stringify({ site, slug, slow, runs, ...summary }));
