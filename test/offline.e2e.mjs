// A chat saved for offline survives a deploy (new chat added + new app version).
//   node test/offline.e2e.mjs --out <site> [--chats <archives dir>]
// Builds a second site from the same archives plus one more chat, switches the server to
// it (and serves a changed sw.js, i.e. an app update), then opens the first chat offline.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright';
import { makeShare } from './fixtures/synthetic-share.mjs';

const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(`--${n}`) ? args[args.indexOf(`--${n}`) + 1] : d);
const A = path.resolve(opt('out', 'site'));
const chatsA = path.resolve(opt('chats', path.join(A, '..', 'chats')));
const work = path.join(A, '..', 'offline');
fs.rmSync(work, { recursive: true, force: true });
fs.cpSync(chatsA, path.join(work, 'chats'), { recursive: true });
const extra = path.join(work, 'extra.json');
fs.writeFileSync(extra, JSON.stringify(makeShare({ sessions: 2, id: '9e8d7c6b-5a49-4382-a1b0-c9d8e7f6a5b4', title: 'Added after the first deploy' })));
const cli = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../bin/chat-mirror.mjs');
for (const a of [['add', extra, '--chats', path.join(work, 'chats')], ['build', '--chats', path.join(work, 'chats'), '--out', path.join(work, 'site')]]) {
  const r = spawnSync(process.execPath, [cli, ...a], { stdio: 'inherit' });
  if (r.status) process.exit(r.status);
}

let root = A;
let swSuffix = '';
let offline = false; // drop connections (Playwright's setOffline does not cover service worker fetches)
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.woff2': 'font/woff2', '.md': 'text/markdown', '.bin': 'application/octet-stream', '.webmanifest': 'application/manifest+json' };
const server = http
  .createServer((req, res) => {
    if (offline) return req.socket.destroy();
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p.endsWith('/')) p += 'index.html';
    const f = path.join(root, p);
    if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) return res.writeHead(404).end();
    res.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(p === '/sw.js' ? fs.readFileSync(f, 'utf8') + swSuffix : fs.readFileSync(f));
  })
  .listen(0);
const base = `http://localhost:${server.address().port}/`;
const fails = [];
const check = (c, m) => (console.log(`${c ? '✓' : '✗'} ${m}`), c || fails.push(m));

const browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch());
try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));

  // 1. Read a chat once: it gets saved for offline.
  await page.goto(base, { waitUntil: 'load' });
  const href = await page.locator('a.cm-card').first().getAttribute('href');
  await page.goto(base + href, { waitUntil: 'load' });
  const turns = await page.locator('.cm-turn[data-chunk]').count();
  // Every answer chunk of this chat is in some cache (precached ~4 s after opening).
  const cachedAnswers = () =>
    page.evaluate(async () => {
      const urls = new Set();
      for (const k of await caches.keys()) for (const r of await (await caches.open(k)).keys()) if (/\/t\/[^/]+$/.test(new URL(r.url).pathname)) urls.add(new URL(r.url).pathname);
      return urls.size;
    });
  let saved = false;
  for (let i = 0; i < 60 && !saved; i++) {
    saved = (await cachedAnswers()) >= turns;
    if (!saved) await page.waitForTimeout(500);
  }
  check(saved, `chat saved for offline (${turns} answers)`);

  // 2. Deploy: one more chat, and an app update (new service worker).
  root = path.join(work, 'site');
  swSuffix = '\n// app update\n';
  await page.goto(base, { waitUntil: 'load' });
  const updated = await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.getRegistration();
    const before = reg.active?.scriptURL && navigator.serviceWorker.controller;
    await reg.update();
    await new Promise((ok) => {
      if (!reg.installing && !reg.waiting) return ok();
      navigator.serviceWorker.addEventListener('controllerchange', ok, { once: true });
      setTimeout(ok, 10000);
    });
    return !!before && navigator.serviceWorker.controller !== before;
  });
  check(updated, 'new service worker took over');
  await page.reload({ waitUntil: 'load' });
  check((await page.locator('a.cm-card').count()) === 3, 'library shows the new chat');

  // 3. Offline: the chat read before the deploy still opens, answers and widgets included.
  offline = true;
  await ctx.setOffline(true);
  const opened = await page.goto(base + href, { waitUntil: 'load' }).then(() => true, () => false);
  check(opened && (await page.locator('.cm-turn').count()) > turns, 'offline after the deploy: the chat page opens');
  for (let i = 0; i < 60; i++) {
    const left = await page.evaluate(() => {
      const t = document.querySelector('.cm-turn[data-chunk]:has(> .cm-answer:is([data-pending], [data-partial]))');
      t?.scrollIntoView();
      return !!t;
    });
    if (!left) break;
    await page.waitForTimeout(150);
  }
  const pending = await page.locator('.cm-answer[data-pending], .cm-answer[data-partial]').count();
  check(pending === 0, `offline after the deploy: all ${turns} answers load (${pending} missing)`);
  const w = page.locator('.dl-root[data-w]').first();
  await w.scrollIntoViewIfNeeded({ timeout: 5000 }).catch(() => {});
  check((await w.count()) > 0 && await w.evaluate((el) => new Promise((ok) => {
    const t0 = Date.now();
    (function poll() {
      if (el.dataset.live === 'on') return ok(true);
      if (Date.now() - t0 > 8000) return ok(false);
      setTimeout(poll, 100);
    })();
  })), 'offline widget goes live');
  check(errors.length === 0, `no page errors ${errors.slice(0, 3).join(' | ')}`);
  await ctx.close();
} finally {
  await browser.close();
  server.close();
}
console.log(fails.length ? `${fails.length} failed` : 'All offline checks passed');
process.exit(fails.length ? 1 : 0);
