// Smoke-test chats in a built site, in a real (headless) browser: every answer loads,
// every widget goes live, every image decodes, no page errors.
//
//   node tools/smoke.mjs <site-dir> <slug> [...more slugs]     (CHAT_MIRROR_PASSWORD for locked sites)
//
// Prints one line per chat and writes a Markdown summary to $SMOKE_SUMMARY if set.
// Output carries slugs and counts only — never titles or chat text (the workflow log
// and the issue comment are public). Exit 1 if any chat has a problem.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright';
import { loadAllAnswers } from './load-all.mjs';

const [site, ...slugs] = process.argv.slice(2);
if (!site || !slugs.length) {
  console.error('usage: node tools/smoke.mjs <site-dir> <slug> [...]');
  process.exit(2);
}
const root = path.resolve(site);
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p.endsWith('/')) p += 'index.html';
  const file = path.join(root, p);
  if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return res.writeHead(404).end();
  res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' }).end(fs.readFileSync(file));
});
await new Promise((r) => server.listen(0, r));
const base = `http://localhost:${server.address().port}/`;

// SMOKE_CHANNEL=chrome uses an installed Chrome (CI runners have one): no browser download.
const browser = await (process.env.SMOKE_CHANNEL ? chromium.launch({ channel: process.env.SMOKE_CHANNEL }).catch(() => chromium.launch()) : chromium.launch());
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
let errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => (m.type() === 'error' || /widget failed/.test(m.text())) && errors.push(m.text()));

await page.goto(base);
if (await page.locator('[data-index-unlock]').count()) {
  const pw = process.env.CHAT_MIRROR_PASSWORD;
  if (!pw) throw new Error('locked site: set CHAT_MIRROR_PASSWORD');
  await page.locator('[data-index-unlock]').waitFor({ state: 'visible', timeout: 30000 });
  await page.fill('[data-index-unlock] input[name=pw]', pw);
  await page.click('[data-index-unlock] button');
  await page.locator('[data-index-unlock]').waitFor({ state: 'hidden', timeout: 30000 });
}

const lines = [];
let bad = 0;
for (const slug of slugs) {
  errors = [];
  const problems = [];
  let widgets = 0, live = 0, imgs = 0, imgsOk = 0, turns = 0;
  try {
    const res = await page.goto(`${base}c/${slug}/index.html`);
    if (!res?.ok()) throw new Error(`page HTTP ${res?.status()}`);
    await page.locator('.cm-thread').waitFor({ timeout: 30000 });
    await loadAllAnswers(page);
    turns = await page.locator('.cm-turn.cm-assistant').count();
    const empty = await page.$$eval('.cm-turn.cm-assistant .cm-answer', (els) => els.filter((e) => !e.textContent.trim() && !e.querySelector('img, svg, .dl-root')).length);
    if (empty) problems.push(`${empty} empty answer(s)`);
    widgets = await page.locator('.dl-root[data-w]').count();
    for (let pass = 0; pass < 3; pass++)
      for (let k = 0; k < widgets; k++) {
        const el = page.locator('.dl-root[data-w]').nth(k);
        if (!(await el.getAttribute('data-live'))) await el.scrollIntoViewIfNeeded().catch(() => {});
      }
    await page.waitForFunction(() => [...document.querySelectorAll('.dl-root[data-w]')].every((e) => e.dataset.live === 'on' || e.dataset.live === 'error'), null, { timeout: 60000 }).catch(() => {});
    live = await page.$$eval('.dl-root[data-w]', (els) => els.filter((e) => e.dataset.live === 'on').length);
    if (live < widgets) problems.push(`${widgets - live} widget(s) not working`);
    imgs = await page.locator('.cm-thread img').count();
    for (let k = 0; k < imgs; k++) {
      await page.evaluate((k) => document.querySelectorAll('.cm-thread img')[k].scrollIntoView({ block: 'center' }), k);
      await page.waitForFunction((k) => { const e = document.querySelectorAll('.cm-thread img')[k]; return e.complete && e.naturalWidth > 0; }, k, { timeout: 5000 }).catch(() => {});
    }
    imgsOk = await page.$$eval('.cm-thread img', (els) => els.filter((e) => e.complete && e.naturalWidth > 0).length);
    if (imgsOk < imgs) problems.push(`${imgs - imgsOk} image(s) broken`);
  } catch (err) {
    problems.push(`did not open (${String(err.message).split('\n')[0].slice(0, 120)})`);
  }
  if (errors.length) problems.push(`${errors.length} page error(s), first: ${errors[0].replace(/\s+/g, ' ').slice(0, 120)}`);
  bad += problems.length > 0;
  const line = `${problems.length ? '⚠️' : '✅'} \`${slug}\`: ${turns} answers, ${live}/${widgets} widgets live, ${imgsOk}/${imgs} images${problems.length ? ' — ' + problems.join('; ') : ''}`;
  console.log(line);
  lines.push(`- ${line}`);
}
await browser.close();
server.close();
if (process.env.SMOKE_SUMMARY) fs.writeFileSync(process.env.SMOKE_SUMMARY, lines.join('\n') + '\n');
process.exit(bad ? 1 : 0);
