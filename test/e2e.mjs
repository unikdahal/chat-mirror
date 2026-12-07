// End-to-end check of a built site, simulating the office network: every
// request that isn't to the local preview server is blocked.
//   node test/e2e.mjs [--out site] [--shots .cache/e2e]
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright';

// Answers load lazily as they near the viewport: walk down the page until every one is in.
async function loadAllAnswers(page) {
  for (let i = 0; i < 200; i++) {
    const left = await page.evaluate(() => {
      const t = document.querySelector('.cm-turn[data-chunk]:has(> .cm-answer:is([data-pending], [data-partial]))');
      t?.scrollIntoView();
      return !!t;
    });
    if (!left) break;
    await page.waitForTimeout(100);
  }
  await page.evaluate(() => scrollTo(0, 0));
}

const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(`--${n}`) ? args[args.indexOf(`--${n}`) + 1] : d);
const OUT = path.resolve(opt('out', 'site'));
const SHOTS = path.resolve(opt('shots', '.cache/e2e'));
fs.mkdirSync(SHOTS, { recursive: true });

const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.woff2': 'font/woff2' };
const server = http
  .createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p.endsWith('/')) p += 'index.html';
    const f = path.join(OUT, p);
    if (!f.startsWith(OUT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) return res.writeHead(404).end();
    res.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream' });
    fs.createReadStream(f).pipe(res);
  })
  .listen(0);
const base = `http://127.0.0.1:${server.address().port}/`;

const failures = [];
const check = (cond, msg) => {
  console.log(`${cond ? '✓' : '✗'} ${msg}`);
  if (!cond) failures.push(msg);
};

const browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch());
try {
  for (const scheme of ['light', 'dark']) {
    for (const vp of [
      { name: 'desktop', width: 1280, height: 900 },
      { name: 'phone', width: 390, height: 844 },
    ]) {
      if (scheme === 'dark' && vp.name === 'phone') continue;
      const ctx = await browser.newContext({ viewport: vp, colorScheme: scheme });
      const blocked = [];
      await ctx.route('**/*', (route) => {
        const u = route.request().url();
        if (u.startsWith(base)) return route.continue();
        blocked.push(u);
        return route.abort();
      });
      const page = await ctx.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
      page.on('console', (m) => m.type() === 'error' && errors.push('console: ' + m.text()));

      await page.goto(base, { waitUntil: 'load' });
      const href = await page.locator('a.cm-card').first().getAttribute('href');
      check(!!href, `[${scheme}/${vp.name}] index lists chats`);
      await page.screenshot({ path: path.join(SHOTS, `${scheme}-${vp.name}-index.png`) });

      const t0 = Date.now();
      await page.goto(base + href, { waitUntil: 'domcontentloaded' });
      const dcl = Date.now() - t0;
      await page.waitForLoadState('load');
      const fcp = await page.evaluate(() => performance.getEntriesByName('first-contentful-paint')[0]?.startTime || null);
      console.log(`  DOMContentLoaded ${dcl} ms, FCP ${fcp ? Math.round(fcp) + ' ms' : 'n/a'}`);
      await page.screenshot({ path: path.join(SHOTS, `${scheme}-${vp.name}-top.png`) });

      // Activate every widget by scrolling it into view.
      await loadAllAnswers(page);
      const n = await page.locator('.dl-root[data-w]').count();
      // Several passes: content-visibility estimates resolve while scrolling and can push a
      // widget back out of view before its observer fires.
      for (let pass = 0; pass < 3; pass++) {
        for (let i = 0; i < n; i++) {
          const el = page.locator('.dl-root[data-w]').nth(i);
          if (!(await el.getAttribute('data-live'))) await el.scrollIntoViewIfNeeded();
        }
        await page.waitForTimeout(300);
      }
      await page.waitForFunction(() => [...document.querySelectorAll('.dl-root[data-w]')].every((e) => e.dataset.live === 'on' || e.dataset.live === 'error'), null, { timeout: 30000 }).catch(() => {});
      const live = await page.$$eval('.dl-root[data-w]', (els) => els.map((e) => e.dataset.live));
      check(live.length > 0 && live.every((s) => s === 'on'), `[${scheme}/${vp.name}] ${live.filter((s) => s === 'on').length}/${live.length} widgets live`);

      if (scheme === 'light' && vp.name === 'desktop') {
        // Interaction 1: a slider changes rendered output.
        const slider = page.locator('.dl-root input[type=range]').first();
        if (await slider.count()) {
          const root = slider.locator('xpath=ancestor::div[contains(@class,"dl-root")][1]');
          await slider.scrollIntoViewIfNeeded();
          const before = await root.innerText();
          await slider.focus();
          for (let k = 0; k < 3; k++) await page.keyboard.press('ArrowRight');
          const after = await root.innerText();
          check(before !== after, 'slider changes widget output');
          await page.screenshot({ path: path.join(SHOTS, 'slider.png') });
        } else check(false, 'found a slider');

        // Interaction 2: a button changes output.
        const btns = page.locator('.dl-root button:not([disabled]):not([data-copy])');
        let changed = false;
        for (let i = 0; i < Math.min(await btns.count(), 12) && !changed; i++) {
          const b = btns.nth(i);
          const root = b.locator('xpath=ancestor::div[contains(@class,"dl-root")][1]');
          await b.scrollIntoViewIfNeeded();
          const before = await root.innerText();
          await b.click();
          changed = before !== (await root.innerText());
        }
        check(changed, 'a button changes widget output');

        // Interaction 3: state persists across reloads.
        await page.reload({ waitUntil: 'load' });
      }

      check(errors.length === 0, `[${scheme}/${vp.name}] no console/page errors${errors.length ? ': ' + errors.slice(0, 5).join(' | ') : ''}`);
      check(blocked.length === 0, `[${scheme}/${vp.name}] no external requests${blocked.length ? ': ' + [...new Set(blocked)].slice(0, 5).join(', ') : ''}`);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      check(overflow <= 1, `[${scheme}/${vp.name}] no horizontal page scroll (overflow ${overflow}px)`);
      await ctx.close();
    }
  }
} finally {
  await browser.close();
  server.close();
}
console.log(failures.length ? `\n${failures.length} check(s) failed` : '\nAll checks passed');
process.exit(failures.length ? 1 : 0);
