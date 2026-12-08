// Library-wide search, arriving at a matching passage, and the review deck.
//   node test/study.e2e.mjs --out <site>
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright';

const args = process.argv.slice(2);
const OUT = path.resolve(args.includes('--out') ? args[args.indexOf('--out') + 1] : 'site');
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
const errors = [];
try {
  for (const vp of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
    const phone = vp.width < 500;
    const ctx = await browser.newContext({ viewport: vp });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    const tag = phone ? '[phone]' : '[desktop]';

    // ---- search inside every chat ----
    await page.goto(base, { waitUntil: 'load' });
    await page.keyboard.press('/');
    check(await page.locator('[data-filter]').evaluate((n) => n === document.activeElement), `${tag} / focuses library search`);
    await page.keyboard.type('subnet mask');
    await page.locator('.cm-hit').first().waitFor({ timeout: 10000 });
    const chatsHit = await page.locator('.cm-hits-chat').count();
    check(chatsHit >= 2, `${tag} search finds matches in ${chatsHit} chats`);
    check((await page.locator('.cm-hits-head').innerText()).includes('match'), `${tag} hit count shown`);
    await page.fill('[data-filter]', 'zzqqxx-nothing');
    await page.locator('.cm-hits', { hasText: 'No matches' }).waitFor({ timeout: 5000 });
    check(true, `${tag} empty result message`);

    // A paragraph hit opens the chat at that passage, highlighted.
    await page.fill('[data-filter]', 'broadcast addresses');
    const hit = page.locator('.cm-hit:not(.is-heading)').first();
    await hit.waitFor({ timeout: 10000 });
    const href = await hit.getAttribute('href');
    check(/\?find=.+#t\d+$/.test(href), `${tag} hit links to passage (${href.replace(/^.*index\.html/, '')})`);
    await hit.click();
    await page.waitForFunction(() => CSS.highlights.has('cm-find'), null, { timeout: 10000 }).catch(() => {});
    const found = await page.evaluate(() => {
      const r = [...(CSS.highlights.get('cm-find') || [])][0];
      if (!r) return null;
      const b = r.getBoundingClientRect();
      return { text: r.toString(), visible: b.top >= 0 && b.bottom <= innerHeight, url: location.search };
    });
    check(found && /broadcast addresses/i.test(found.text), `${tag} passage highlighted ("${found?.text}")`);
    check(found?.visible, `${tag} passage scrolled into view`);
    check(found && found.url === '', `${tag} ?find is dropped from the URL`);

    // ---- review deck from highlights ----
    // Make two highlights in the first chat with the real notes UI (desktop) or storage (phone).
    const chatUrl = page.url().split('?')[0].split('#')[0];
    const chatId = await page.evaluate(() => document.querySelector('main[data-chat]').dataset.chat);
    await page.evaluate((id) => {
      const now = Date.now();
      const mk = (n, quote, section, note = '') => ({ id: `test-${n}`, turnId: 't1', quote, prefix: 'In practice ', suffix: ' and then', offset: 10 * n, section, color: ['yellow', 'green'][n % 2], note, created: now + n, updated: now + n });
      localStorage.setItem(`cm-notes:${id}`, JSON.stringify([mk(0, 'the subnet mask', 'Worked example', 'What splits network from host?'), mk(1, 'block size', 'Common mistakes')]));
    }, chatId);
    await page.goto(base, { waitUntil: 'load' });
    // Flashcard decks from the chats join the deck (deduped per chat; 20 new a day, highlights first).
    const toggle = page.locator('[data-flash-toggle]');
    await toggle.waitFor({ timeout: 10000 });
    const label = await page.locator('.cm-study-opt').innerText();
    check(/Include 27 flashcards/.test(label), `${tag} chat flashcards found (${label.trim()})`);
    check((await page.locator('.cm-study-big').innerText()) === '20 cards due', `${tag} new cards capped at 20 a day`);
    await toggle.uncheck();
    const big = await page.locator('.cm-study-big').innerText();
    check(big === '2 cards due', `${tag} library shows due highlights (${big})`);
    await page.locator('[data-review]').click();
    check(await page.locator('.cm-review-card').isVisible(), `${tag} review opens`);
    check((await page.locator('.cm-review-a mark').innerText()).startsWith('?'), `${tag} answer hidden first`);
    check(await page.locator('.cm-review-note').isVisible(), `${tag} note shown as prompt`);
    await page.keyboard.press('Space');
    check((await page.locator('.cm-review-a mark').innerText()) === 'the subnet mask', `${tag} space reveals answer`);
    await page.keyboard.press('3'); // good
    await page.keyboard.press('Space');
    await page.locator('.cm-review-rate button', { hasText: 'Again' }).click();
    // "Again" puts the card back in this session
    check((await page.locator('.cm-review-top span').innerText()) === '3 / 3', `${tag} "again" requeues the card`);
    await page.keyboard.press('Space');
    await page.keyboard.press('4'); // easy
    check(await page.locator('.cm-review-card.is-done').isVisible(), `${tag} session completes`);
    await page.keyboard.press('Escape');
    const srs = await page.evaluate(() => JSON.parse(localStorage.getItem('cm-srs')));
    check(srs['test-0']?.ivl === 1 && srs['test-1']?.lapses === 1, `${tag} schedule saved`);
    check((await page.locator('.cm-study-big').innerText()) === 'All caught up', `${tag} nothing due after review`);
    check((await page.locator('.cm-study-card .cm-continue-meta').innerText()).includes('3 reviewed today'), `${tag} reviews counted today`);

    // A flashcard: question first, answer on Space.
    await page.locator('[data-flash-toggle]').check();
    await page.keyboard.press('r');
    const q = await page.locator('.cm-review-q').innerText();
    check(/^How many usable hosts does a \/\d+ have\?$/.test(q), `${tag} flashcard question shown ("${q}")`);
    check((await page.locator('.cm-review-a').count()) === 0, `${tag} flashcard answer hidden`);
    await page.keyboard.press('Space');
    check(/^\d+$/.test(await page.locator('.cm-review-a.is-flash').innerText()), `${tag} flashcard answer revealed`);
    check((await page.locator('.cm-review-where').innerText()).includes('Session 1 flashcards'), `${tag} deck named`);
    await page.keyboard.press('3');
    await page.keyboard.press('Escape');
    // Review one chat: chips per chat, and the chat page's "Review this chat" link.
    const chips = page.locator('[data-review-chat]');
    check((await chips.count()) === 2, `${tag} a review chip per chat with due cards`);
    await page.locator('[data-review-chat]', { hasText: 'Routing refresher' }).click();
    check((await page.locator('.cm-review-where').innerText()).startsWith('Routing refresher'), `${tag} chip reviews only that chat`);
    await page.keyboard.press('Escape');
    const otherId = await page.locator('.cm-card', { hasText: 'Routing refresher' }).getAttribute('data-chat-id');
    const otherHref = await page.locator('.cm-card', { hasText: 'Routing refresher' }).getAttribute('href');
    await page.goto(base + otherHref, { waitUntil: 'load' });
    await page.click('[data-open-settings]');
    const reviewLink = page.locator('.cm-settings a.cm-set-action', { hasText: 'Review this chat' });
    check((await reviewLink.getAttribute('href')).endsWith(`index.html?review=${otherId}`), `${tag} chat settings link to its review`);
    await reviewLink.click();
    await page.locator('.cm-review-card').waitFor({ timeout: 10000 });
    check((await page.locator('.cm-review-where').innerText()).startsWith('Routing refresher'), `${tag} ?review= starts that chat's review`);
    await page.keyboard.press('Escape');
    await page.evaluate(() => localStorage.setItem('cm-review-prefs', JSON.stringify({ flashcards: false })));
    await page.screenshot({ path: path.join(OUT, '..', `study-${phone ? 'phone' : 'desktop'}.png`) }).catch(() => {});

    // "Open in chat" from a review card lands on the highlight's turn.
    await page.evaluate(() => {
      const s = JSON.parse(localStorage.getItem('cm-srs'));
      s['test-0'].due = 0;
      localStorage.setItem('cm-srs', JSON.stringify(s));
    });
    await page.reload({ waitUntil: 'load' });
    await page.keyboard.press('r');
    const open = await page.locator('.cm-review-open').getAttribute('href');
    check(open.startsWith(new URL(chatUrl).pathname.slice(1)) && open.includes('?find=') && open.endsWith('#t1'), `${tag} review card links into its chat`);
    // In-chat search → "Search all chats" → the library runs the same search.
    await page.goto(chatUrl, { waitUntil: 'load' });
    await page.keyboard.press('/');
    await page.locator('.cm-palette-input').fill('broadcast addresses');
    const all = page.locator('.cm-palette-all');
    await all.waitFor({ timeout: 15000 });
    await all.click();
    await page.waitForURL((u) => !u.pathname.includes('/c/'), { timeout: 10000 });
    check((await page.locator('[data-filter]').inputValue()) === 'broadcast addresses', `${tag} library search prefilled from chat`);
    check(await page.locator('.cm-hit').first().waitFor({ timeout: 10000 }).then(() => true, () => false), `${tag} library shows hits for it`);

    // After "Add chats": a publishing note, and the library reloads once build.json changes.
    if (!phone) {
      const buildFile = path.join(OUT, 'build.json');
      const original = fs.readFileSync(buildFile, 'utf8');
      await page.evaluate(() => {
        const live = Object.fromEntries([...document.querySelectorAll('.cm-card[data-chat-id]')].map((c) => [c.dataset.chatId, c.dataset.v]));
        localStorage.setItem('cm-pending-add', JSON.stringify({ at: Date.now() - 65000, n: 1, live }));
      });
      await page.goto(base, { waitUntil: 'load' });
      const note = page.locator('.cm-publishing');
      check(/Publishing your chat… .*\(1 min so far\)/.test(await note.innerText()), `${tag} publishing note shown`);
      try {
        const b = JSON.parse(original);
        b.chats['00000000-new0-chat-0000-000000000000'] = 'x';
        fs.writeFileSync(buildFile, JSON.stringify(b));
        const reloaded = await page.waitForEvent('load', { timeout: 20000 }).then(() => true, () => false);
        check(reloaded, `${tag} library reloads when the chat is live`);
        check((await page.evaluate(() => localStorage.getItem('cm-pending-add'))) === 'null', `${tag} pending add cleared`);
      } finally {
        fs.writeFileSync(buildFile, original);
      }
    }
    await ctx.close();
  }
  check(errors.length === 0, `no page errors ${errors.slice(0, 3).join(' | ')}`);
} finally {
  await browser.close();
  server.close();
}
console.log(fails.length ? `${fails.length} failed` : 'All study checks passed');
process.exit(fails.length ? 1 : 0);
