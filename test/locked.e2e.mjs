// Locked (password) build: page holds only ciphertext; unlocking renders chat + live widgets.
// Usage: CHAT_MIRROR_PASSWORD=... node bin/chat-mirror.mjs build --out .cache/locked && node test/locked.e2e.mjs .cache/locked <password>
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

const OUT = path.resolve(process.argv[2] || '.cache/locked');
const PW = process.argv[3] || process.env.CHAT_MIRROR_PASSWORD || 'test-pass-123';
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.woff2': 'font/woff2' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p.endsWith('/')) p += 'index.html';
  const f = path.join(OUT, p);
  if (!f.startsWith(OUT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) return res.writeHead(404).end();
  res.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
}).listen(0);
const base = `http://localhost:${server.address().port}/`;
const fails = [];
const check = (c, m) => (console.log(`${c ? '✓' : '✗'} ${m}`), c || fails.push(m));

const published = fs.readdirSync(OUT, { recursive: true });
check(!published.some((f) => f.endsWith('.bin')) && published.includes('titles.enc.json'), 'encrypted chunks are published as .enc.json, no .bin files');
const all = published.filter((f) => /\.(html|json|md)$/.test(f));
const leaks = all.filter((f) => /computer networks study|subnet mask|lok sewa/i.test(fs.readFileSync(path.join(OUT, f), 'utf8')));
check(leaks.length === 0, `no plaintext chat content in published files${leaks.length ? ': ' + leaks.join(', ') : ''}`);

const browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch());
const page = await browser.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
try {
  await page.goto(base, { waitUntil: 'load' });
  check((await page.locator('.cm-card-title').first().textContent()) === 'Locked chat', 'library titles hidden before unlock');
  await page.fill('[data-index-unlock] input[name=pw]', 'wrong');
  await page.click('[data-index-unlock] button');
  await page.locator('[data-index-unlock] .cm-lock-err').waitFor({ state: 'visible', timeout: 20000 });
  await page.fill('[data-index-unlock] input[name=pw]', PW);
  await page.click('[data-index-unlock] button');
  await page.locator('[data-index-unlock]').waitFor({ state: 'hidden', timeout: 20000 });
  const realTitle = await page.locator('.cm-card-title').first().textContent();
  check(realTitle !== 'Locked chat' && realTitle.length > 3, `library shows real title after unlock ("${realTitle}")`);
  const flash = await page.locator('.cm-study-opt').innerText({ timeout: 15000 }).catch(() => '');
  check(/Include \d+ flashcards/.test(flash), `encrypted flashcards join the review deck after unlock (${flash.trim()})`);
  await page.fill('[data-filter]', realTitle.split(' ')[0].toLowerCase());
  check(await page.locator('a.cm-card:not([hidden])').count() === 1, 'title is searchable');
  await page.fill('[data-filter]', 'zzzz-no-match');
  check(await page.locator('a.cm-card:not([hidden])').count() === 0, 'search filters by title');
  await page.fill('[data-filter]', '');
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => document.querySelector('.cm-card-title')?.textContent !== 'Locked chat', null, { timeout: 20000 });
  check(true, 'remembered password reveals titles on reload');
  // Search inside every (encrypted) chat, then open a hit at its passage.
  await page.fill('[data-filter]', 'broadcast addresses');
  const hit = page.locator('.cm-hit:not(.is-heading)').first();
  check(await hit.waitFor({ timeout: 20000 }).then(() => true, () => false), 'search finds text inside locked chats');
  await hit.click();
  await page.locator('.cm-thread').waitFor({ timeout: 30000 });
  check(await page.waitForFunction(() => CSS.highlights.get('cm-find')?.size > 0, null, { timeout: 15000 }).then(() => true, () => false), 'locked hit opens at the passage');
  await page.goto(base, { waitUntil: 'load' });
  await page.waitForFunction(() => document.querySelector('.cm-card-title')?.textContent !== 'Locked chat', null, { timeout: 20000 });
  // Forget the remembered key (kept as a non-extractable CryptoKey in IndexedDB).
  const forget = () =>
    page.evaluate(async () => {
      for (const k of Object.keys(localStorage)) if (k.startsWith('cm-pw:')) localStorage.removeItem(k);
      await new Promise((r) => { const q = indexedDB.deleteDatabase('chat-mirror'); q.onsuccess = q.onerror = q.onblocked = r; });
    });
  await forget();
  await page.locator('a.cm-card').first().click();
  const named = await page.waitForFunction((t) => document.querySelector('[data-unlock] h1')?.textContent === t, realTitle, { timeout: 10000 }).then(() => true, () => false);
  check(named, 'chat lock screen names the chat');
  await page.fill('input[name=pw]', 'wrong');
  await page.click('[data-unlock] button');
  await page.locator('.cm-lock-err').waitFor({ state: 'visible', timeout: 20000 });
  check(true, 'wrong password rejected');
  await page.fill('input[name=pw]', PW);
  await page.check('input[name=remember]');
  await page.click('[data-unlock] button');
  await page.locator('.cm-thread').waitFor({ timeout: 30000 });
  check((await page.locator('.cm-turn').count()) > 0, 'unlocked chat renders');
  await loadAllAnswers(page);
  const n = await page.locator('.dl-root[data-w]').count();
  for (let pass = 0; pass < 3; pass++) for (let i = 0; i < n; i++) { const el = page.locator('.dl-root[data-w]').nth(i); if (!(await el.getAttribute('data-live'))) await el.scrollIntoViewIfNeeded(); }
  await page.waitForFunction(() => [...document.querySelectorAll('.dl-root[data-w]')].every((e) => e.dataset.live === 'on'), null, { timeout: 30000 }).catch(() => {});
  const live = await page.$$eval('.dl-root[data-w]', (els) => els.filter((e) => e.dataset.live === 'on').length);
  check(live === n, `${live}/${n} widgets live after unlock`);
  await page.reload({ waitUntil: 'load' });
  await page.locator('.cm-thread').waitFor({ timeout: 30000 });
  check(true, 'remembered password auto-unlocks');
  // Every other chat in the library: auto-unlocks with the remembered password, all widgets live.
  await page.goto(base, { waitUntil: 'load' });
  const hrefs = await page.locator('a.cm-card').evaluateAll((as) => as.map((a) => a.getAttribute('href')));
  for (const href of hrefs.slice(1)) {
    await page.goto(base + href, { waitUntil: 'load' });
    await page.locator('.cm-thread').waitFor({ timeout: 30000 });
    await loadAllAnswers(page);
    const m = await page.locator('.dl-root[data-w]').count();
    for (let pass = 0; pass < 3; pass++) for (let i = 0; i < m; i++) { const el = page.locator('.dl-root[data-w]').nth(i); if (!(await el.getAttribute('data-live'))) await el.scrollIntoViewIfNeeded(); }
    await page.waitForFunction(() => [...document.querySelectorAll('.dl-root[data-w]')].every((e) => e.dataset.live === 'on'), null, { timeout: 30000 }).catch(() => {});
    const on = await page.$$eval('.dl-root[data-w]', (els) => els.filter((e) => e.dataset.live === 'on').length);
    check(on === m, `chat ${hrefs.indexOf(href) + 1}/${hrefs.length}: ${on}/${m} widgets live`);
  }
  // A password remembered by the previous format (localStorage) still opens the chat,
  // and is replaced by a key (the password itself is not kept).
  await page.goto(base + hrefs[0], { waitUntil: 'load' });
  await page.locator('.cm-thread').waitFor({ timeout: 30000 });
  await forget();
  await page.evaluate((pw) => localStorage.setItem('cm-pw:/', JSON.stringify(pw)), PW);
  await page.reload({ waitUntil: 'load' });
  const migrated = await page.locator('.cm-thread').waitFor({ timeout: 30000 }).then(() => true, () => false);
  check(migrated && (await page.evaluate(() => localStorage.getItem('cm-pw:/'))) === null, 'legacy remembered password migrates to a key');
  await page.reload({ waitUntil: 'load' });
  check(await page.locator('.cm-thread').waitFor({ timeout: 30000 }).then(() => true, () => false), 'migrated key auto-unlocks');
  check(errors.length === 0, `no page errors ${errors.slice(0, 3).join(' | ')}`);
} finally {
  await browser.close();
  server.close();
}
console.log(fails.length ? `${fails.length} failed` : 'Locked build checks passed');
process.exit(fails.length ? 1 : 0);
