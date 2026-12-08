// Reader features: search palette, settings, bookmarks, copy-as-markdown,
// reset activities, resume toast, library progress. Serves site/ itself.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright';

const OUT = path.resolve(process.argv.includes('--out') ? process.argv[process.argv.indexOf('--out') + 1] : 'site');
const SHOTS = path.resolve('.cache/features');
fs.mkdirSync(SHOTS, { recursive: true });
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.woff2': 'font/woff2', '.md': 'text/markdown' };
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
const base = `http://localhost:${server.address().port}/`;
const fails = [];
const check = (c, m) => (console.log(`${c ? '✓' : '✗'} ${m}`), c || fails.push(m));

const browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch());
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
try {
  await page.goto(base, { waitUntil: 'load' });
  const href = await page.locator('a.cm-card').first().getAttribute('href');
  const chatUrl = base + href;
  await page.goto(chatUrl, { waitUntil: 'load' });

  // search
  await page.keyboard.press('/');
  await page.locator('.cm-palette-input').fill('subnet mask');
  // (Answers load lazily: the first search brings them all in.)
  await page.waitForSelector('.cm-palette-item', { timeout: 15000 }).catch(() => {});
  const n = await page.locator('.cm-palette-item').count();
  check(n > 0, `search finds results (${n})`);
  await page.screenshot({ path: path.join(SHOTS, 'search.png') });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  check(await page.locator('.cm-palette-backdrop').isHidden(), 'enter jumps and closes palette');
  check((await page.evaluate(() => scrollY)) > 1000, 'jumped down the page');

  // settings
  await page.click('[data-open-settings]');
  await page.screenshot({ path: path.join(SHOTS, 'settings.png') });
  await page.click('.cm-settings [data-pref=size][data-val="3"]');
  check((await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--cm-zoom').trim())) === '1.2', 'text size pref applies');
  await page.click('.cm-settings [data-pref=size][data-val="1"]');
  await page.keyboard.press('Escape');

  // bookmark via heading tool
  const h = page.locator('.cm-assistant .dl-title').filter({ hasText: 'Session 2' }).first();
  // (Answers loading nearby can shift the page and hide the hover toolbar: hover again.)
  const bm = page.locator('.cm-htools .cm-hbtn-bm');
  for (let i = 0; i < 5 && !(await bm.isVisible()); i++) {
    await h.scrollIntoViewIfNeeded();
    await page.waitForTimeout(250);
    await h.hover();
  }
  await bm.click();
  check(await page.locator('.cm-bookmarks:not([hidden]) li').count() === 1, 'bookmark appears in sidebar');

  // copy as markdown
  const act = page.locator('.cm-act[data-act=copy-md]').nth(2);
  await act.scrollIntoViewIfNeeded();
  await act.click();
  await page.locator('.cm-toast', { hasText: /copied|failed/i }).first().waitFor({ timeout: 5000 }).catch(() => {});
  console.log('  toast:', await page.locator('.cm-toast').allInnerTexts());
  const clip = await page.evaluate(() => navigator.clipboard.readText());
  check(clip.startsWith('#') && clip.length > 5000, `copy as markdown (${clip.length} chars)`);

  // reset activities: change a slider, reset, value back to server default
  const slider = page.locator('.dl-root input[type=range]').first();
  await slider.scrollIntoViewIfNeeded();
  await page.waitForTimeout(500);
  const v0 = await slider.inputValue();
  await slider.focus();
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  const v1 = await slider.inputValue();
  check(v0 !== v1, `slider moved ${v0} → ${v1}`);
  await page.reload({ waitUntil: 'load' });
  const s2 = page.locator('.dl-root input[type=range]').first();
  await s2.scrollIntoViewIfNeeded();
  await page.waitForTimeout(800);
  check((await s2.inputValue()) === v1, 'slider state persisted across reload');
  page.once('dialog', (d) => d.accept());
  const turn = await s2.evaluate((n) => n.closest('.cm-turn').id);
  await page.locator(`#${turn} .cm-act[data-act=reset]`).click();
  await page.waitForTimeout(800);
  check((await page.locator('.dl-root input[type=range]').first().inputValue()) === v0, 'reset activities restores default');

  // resume toast + library progress
  await page.evaluate(() => scrollTo({ top: 20000 }));
  await page.waitForTimeout(400);
  await page.goto(chatUrl, { waitUntil: 'load' });
  check(await page.locator('.cm-toast button', { hasText: 'Resume' }).isVisible(), 'resume toast offered');
  await page.screenshot({ path: path.join(SHOTS, 'resume.png') });
  await page.locator('.cm-toast button', { hasText: 'Resume' }).click();
  await page.waitForTimeout(300);
  check((await page.evaluate(() => scrollY)) > 15000, 'resume scrolls back');
  await page.goto(base, { waitUntil: 'load' });
  check(await page.locator('.cm-continue-card').isVisible(), 'library shows Continue reading');
  await page.screenshot({ path: path.join(SHOTS, 'library.png') });

  // help
  await page.goto(chatUrl, { waitUntil: 'load' });
  await page.keyboard.press('?');
  check(await page.locator('.cm-help-box').isVisible(), 'shortcut help opens');
  await page.screenshot({ path: path.join(SHOTS, 'help.png') });

  // GenUI.issueNewTurn: "Start Session N" jumps to where that prompt was sent in this chat
  await page.keyboard.press('Escape');
  const sessionBtn = page.locator('.dl-root[data-w] button', { hasText: /^Start Session \d/ }).first();
  if (await sessionBtn.count()) {
    const holder = sessionBtn.locator('xpath=ancestor::div[contains(@class,"dl-root")][1]');
    for (let i = 0; i < 4 && (await holder.getAttribute('data-live')) !== 'on'; i++) { await holder.scrollIntoViewIfNeeded(); await page.waitForTimeout(400); }
    await sessionBtn.scrollIntoViewIfNeeded();
    await sessionBtn.click();
    await page.waitForTimeout(400);
    const hash = await page.evaluate(() => location.hash);
    check(/^#t\d+$/.test(hash) && (await page.locator(`${hash}.cm-user`).count()) === 1, `session button jumps to its prompt (${hash})`);
  }

  check(errors.length === 0, `no errors ${errors.slice(0, 3).join(' | ')}`);
} finally {
  await browser.close();
  server.close();
}
console.log(fails.length ? `${fails.length} failed` : 'All feature checks passed');
process.exit(fails.length ? 1 : 0);
