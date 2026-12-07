// Exercise every interactive control in every widget of a built chat page and
// report runtime errors, widgets that crash (data-live=error) and controls that
// do nothing. Usage: node tools/interaction-fuzz.mjs <site-dir> [maxPerWidget]
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright';
import { loadAllAnswers } from './load-all.mjs';

const OUT = path.resolve(process.argv[2] || 'site');
const MAX = Number(process.argv[3] || 60);
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.woff2': 'font/woff2' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p.endsWith('/')) p += 'index.html';
  const f = path.join(OUT, p);
  if (!f.startsWith(OUT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) return res.writeHead(404).end();
  res.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
}).listen(0);
const base = `http://127.0.0.1:${server.address().port}/`;

const browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch());
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
page.on('dialog', (d) => d.dismiss());
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => (m.type() === 'error' || /widget failed/.test(m.text())) && errors.push(m.text()));
const report = { widgets: 0, controls: 0, noop: 0, errors: [] };
try {
  await page.goto(base, { waitUntil: 'load' });
  const hrefs = await page.locator('a.cm-card').evaluateAll((as) => as.map((a) => a.getAttribute('href')));
  for (const href of hrefs) {
    await page.goto(base + href, { waitUntil: 'load' });
    await page.evaluate(() => localStorage.clear());
    await loadAllAnswers(page);
    const n = await page.locator('.dl-root[data-w]').count();
    for (let w = 0; w < n; w++) {
      const root = page.locator('.dl-root[data-w]').nth(w);
      await root.scrollIntoViewIfNeeded();
      await page.waitForFunction((i) => document.querySelectorAll('.dl-root[data-w]')[i].dataset.live, w, { timeout: 10000 }).catch(() => {});
      report.widgets++;
      const sel = 'button:not([data-copy]):not([disabled]), input[type=range], input[type=checkbox], input[type=radio], select, input:not([type]), input[type=text], input[type=number], textarea';
      const count = Math.min(await root.locator(sel).count(), MAX);
      for (let i = 0; i < count; i++) {
        const before = errors.length;
        const c = root.locator(sel).nth(i);
        if (!(await c.count())) break; // DOM changed under us
        if (await c.isDisabled().catch(() => false)) continue; // e.g. quiz locked after submit
        const tag = await c.evaluate((e) => e.tagName + (e.type ? ':' + e.type : '')).catch(() => '');
        const html0 = await root.innerHTML();
        try {
          await c.scrollIntoViewIfNeeded({ timeout: 2000 });
          if (tag === 'INPUT:range') {
            await c.focus();
            await page.keyboard.press('End');
            await page.keyboard.press('Home');
            await page.keyboard.press('ArrowRight');
          } else if (tag.startsWith('SELECT')) {
            const opts = await c.locator('option').evaluateAll((os) => os.map((o) => o.value));
            for (const v of opts.slice(-2)) await c.selectOption(v);
          } else if (tag === 'TEXTAREA:textarea' || /INPUT:(text|number)/.test(tag)) {
            await c.fill(tag.includes('number') ? '7' : '3, 1, 4, 1, 5');
            await c.fill('');
            await c.fill(tag.includes('number') ? '12' : '1,2,3');
          } else {
            await c.click({ timeout: 2000 });
          }
        } catch (e) {
          report.errors.push(`${href} w${w} #${i} ${tag}: interaction failed: ${e.message.split('\n')[0]}`);
          continue;
        }
        report.controls++;
        if ((await root.innerHTML()) === html0) report.noop++;
        const live = await root.getAttribute('data-live');
        if (errors.length > before || live === 'error') report.errors.push(`${href} w${w} #${i} ${tag}: ${errors.slice(before).join(' | ') || 'widget errored'}`);
      }
    }
  }
} finally {
  await browser.close();
  server.close();
}
console.log(`widgets ${report.widgets}, controls exercised ${report.controls}, no-visible-change ${report.noop}`);
for (const e of report.errors.slice(0, 40)) console.log('✗', e);
console.log(report.errors.length ? `${report.errors.length} problem(s)` : 'No runtime errors');
process.exit(report.errors.length ? 1 : 0);
