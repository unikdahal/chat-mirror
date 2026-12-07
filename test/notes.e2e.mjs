// Build with node bin/chat-mirror.mjs build, then run node test/notes.e2e.mjs.
import assert from 'node:assert/strict';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, stat } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright';

const args = process.argv.slice(2);
const opt = (name, fallback) => args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : fallback;
const out = path.resolve(opt('out', 'site'));
const shots = path.resolve(opt('shots', '.cache/notes'));
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.woff2': 'font/woff2' };
await mkdir(shots, { recursive: true });

// Use the built integration when available. The same suite can test the module
// in isolation while the app runtime and CSS bundle are being worked on.

const server = http.createServer(async (request, response) => {
  try {
    const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
    const filename = path.resolve(out, `.${pathname.endsWith('/') ? `${pathname}index.html` : pathname}`);
    if (!filename.startsWith(`${out}${path.sep}`) || !(await stat(filename)).isFile()) throw new Error('Not found');
    response.writeHead(200, { 'Content-Type': types[path.extname(filename)] || 'application/octet-stream' });
    createReadStream(filename).pipe(response);
  } catch {
    response.writeHead(404).end();
  }
});

function readNotes(page) {
  return page.evaluate(() => JSON.parse(localStorage.getItem(`cm-notes:${document.querySelector('main[data-chat]').dataset.chat}`)) ?? []);
}

async function attachNotes(page) {
  // notes.js is wired into the real app bundle; wait for it to boot.
  await page.locator('.cm-notes-launcher').first().waitFor({ timeout: 15000 });
}

async function selectText(locator, length) {
  await locator.scrollIntoViewIfNeeded();
  return locator.evaluate((element, length) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode()) && node.data.trim().length < 12) { /* skip brief fragments */ }
    if (!node) throw new Error('No selectable text in fixture');
    const start = node.data.search(/\S/);
    const end = length ? Math.min(node.length, start + length) : node.data.trimEnd().length;
    const selection = getSelection();
    selection.setBaseAndExtent(node, start, node, end);
    return selection.toString().trim();
  }, length);
}

async function loadedRanges(page, expected) {
  await page.waitForFunction((expected) => {
    const ranges = [...CSS.highlights.values()].flatMap((highlight) => [...highlight]);
    return expected.every((quote) => ranges.some((range) => range.startContainer.isConnected && range.toString() === quote));
  }, expected);
}

async function clickHighlight(page, color, quote) {
  const point = await page.evaluate(({ color, quote }) => {
    const ranges = [...CSS.highlights.get(`cm-hl-${color}`)];
    const rect = [...ranges.find((range) => range.toString() === quote).getClientRects()][0];
    return { x: (rect.left + rect.right) / 2, y: (rect.top + rect.bottom) / 2 };
  }, { color, quote });
  await page.mouse.click(point.x, point.y);
}

async function downloaded(page, label) {
  const waiting = page.waitForEvent('download');
  await page.getByRole('button', { name: label, exact: true }).click();
  const file = await waiting;
  return { name: file.suggestedFilename(), content: await readFile(await file.path(), 'utf8') };
}

async function runScenario(browser, base, scheme, phone) {
  const name = `${scheme}-${phone ? 'phone' : 'desktop'}`;
  const viewport = phone ? { width: 390, height: 844 } : { width: 1280, height: 900 };
  const context = await browser.newContext({ viewport, colorScheme: scheme, isMobile: phone, hasTouch: phone, serviceWorkers: 'block' });
  try {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const external = [];
    await context.route('**/*', (route) => {
      if (route.request().url().startsWith(base)) return route.continue();
      external.push(route.request().url());
      return route.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
    await page.goto(base);
    const href = await page.locator('a.cm-card').first().getAttribute('href');
    await page.goto(new URL(href, base).href);
    await attachNotes(page);

    const launcher = page.locator('.cm-notes-launcher');
    const prose = page.locator('.cm-thread .md :is(p,.md-user)').filter({ hasText: /\S.{25}/ }).first();
    const proseQuote = await selectText(prose, 28);
    const toolbar = page.getByRole('group', { name: 'Selected text actions' });
    await toolbar.waitFor();
    await page.screenshot({ path: path.join(shots, `${name}-selection.png`) });
    if (phone) {
      const box = await toolbar.boundingBox();
      const bottom = await page.evaluate(() => getSelection().getRangeAt(0).getBoundingClientRect().bottom);
      assert.ok(box.y >= bottom, 'touch toolbar appears below the selection');
      await toolbar.getByRole('button', { name: 'Highlight green' }).tap();
    } else await toolbar.getByRole('button', { name: 'Highlight green' }).click();
    await loadedRanges(page, [proseQuote]);
    await clickHighlight(page, 'green', proseQuote);
    const editor = page.getByRole('dialog', { name: 'Edit highlight' });
    await editor.getByRole('button', { name: 'Change highlight to pink' }).click();
    await editor.getByRole('textbox', { name: 'Note' }).fill('Return to this paragraph before the exam.');
    await editor.getByRole('button', { name: 'Save note' }).click();

    const widget = page.locator('.dl-root').filter({ has: page.locator('input[type=range]') }).filter({ has: page.locator('.dl-title') }).first();
    const widgetHeading = widget.locator('.dl-title').first();
    await widgetHeading.scrollIntoViewIfNeeded();
    await page.waitForFunction((root) => root.dataset.live === 'on', await widget.elementHandle());
    const widgetQuote = await selectText(widgetHeading);
    await toolbar.getByRole('button', { name: 'Note', exact: true }).click();
    await editor.getByRole('textbox', { name: 'Note' }).fill('Try the slider with a larger value.');
    await editor.getByRole('button', { name: 'Save note' }).click();
    await loadedRanges(page, [proseQuote, widgetQuote]);
    assert.equal(await launcher.locator('.cm-notes-badge').textContent(), '2');

    await page.reload();
    await attachNotes(page);
    await loadedRanges(page, [proseQuote, widgetQuote]);
    const slider = widget.locator('input[type=range]').first();
    await slider.scrollIntoViewIfNeeded();
    await page.waitForFunction((root) => root.dataset.live === 'on', await widget.elementHandle());
    const before = await widget.innerText();
    await slider.focus();
    const oldValue = await slider.inputValue();
    await slider.press('ArrowRight');
    if (await slider.inputValue() === oldValue) await slider.press('ArrowLeft');
    assert.notEqual(await slider.inputValue(), oldValue, 'widget slider still responds');
    assert.notEqual(await widget.innerText(), before, 'widget re-renders its output');
    await loadedRanges(page, [proseQuote, widgetQuote]);
    assert.equal(await widget.locator('mark.cm-hl-mark').count(), 0, 'widget DOM has no highlight wrappers');

    if (phone) await launcher.tap();
    else await page.keyboard.press('Shift+n');
    const panel = page.getByRole('dialog', { name: 'Highlights & notes' });
    await panel.waitFor();
    assert.equal(await panel.locator('.cm-notes-entry').count(), 2);
    assert.equal(await panel.locator('.cm-notes-entry').filter({ hasText: proseQuote }).locator('.cm-notes-note').textContent(), 'Return to this paragraph before the exam.');
    assert.equal(await panel.locator('.cm-notes-entry').filter({ hasText: widgetQuote }).locator('.cm-notes-note').textContent(), 'Try the slider with a larger value.');
    assert.ok(await panel.getByRole('button', { name: 'Close notes' }).evaluate((button) => button === document.activeElement));
    const panelBox = await panel.boundingBox();
    assert.equal(panelBox.x, phone ? 0 : viewport.width - 440);
    assert.equal(panelBox.width, phone ? viewport.width : 440);
    await page.screenshot({ path: path.join(shots, `${name}-drawer.png`) });

    const exported = await downloaded(page, 'Export Markdown');
    const title = await page.locator('main.cm-thread').getAttribute('data-title');
    assert.equal(exported.name, `${title.replace(/[<>:"/\\|?*]/g, '-')}-notes.md`);
    assert.ok(exported.content.startsWith(`# ${title} — Highlights & notes\n`));
    assert.ok(exported.content.includes(`> ${proseQuote}\n\nReturn to this paragraph before the exam.`));
    assert.ok(exported.content.includes(`## ${widgetQuote}\n\n> ${widgetQuote}\n\nTry the slider with a larger value.`));
    await panel.getByRole('button', { name: 'Copy all' }).click();
    await page.waitForFunction(async (expected) => (await navigator.clipboard.readText()) === expected, exported.content);

    const goto = panel.getByRole('button', { name: `Go to: ${proseQuote}` });
    await goto.click();
    await page.waitForFunction(() => CSS.highlights.has('cm-hl-flash'));
    await panel.waitFor({ state: 'hidden' });
    assert.ok(await launcher.evaluate((button) => button === document.activeElement));
    await page.waitForFunction(() => !CSS.highlights.has('cm-hl-flash'));
    await clickHighlight(page, 'pink', proseQuote);
    await editor.waitFor();
    await page.screenshot({ path: path.join(shots, `${name}-editor.png`) });
    await page.keyboard.press('Escape');
    await editor.waitFor({ state: 'hidden' });

    await launcher.click();
    await panel.getByRole('searchbox').fill('larger value');
    assert.equal(await panel.locator('.cm-notes-entry').count(), 1);
    await panel.getByRole('searchbox').fill('');
    await panel.getByRole('combobox', { name: 'Filter by color' }).selectOption('pink');
    assert.equal(await panel.locator('.cm-notes-entry').count(), 1);
    await panel.getByRole('combobox', { name: 'Filter by color' }).selectOption('');

    if (!phone && scheme === 'light') {
      const backup = await downloaded(page, 'Export JSON');
      const notes = JSON.parse(backup.content);
      assert.deepEqual(notes, await readNotes(page));
      const incoming = [
        { ...notes[0], note: 'Updated on another device.', updated: notes[0].updated + 10 },
        { ...notes[1], id: 'orphan-test', note: 'Still useful offline.', quote: 'Missing from this conversation.', displayQuote: 'Missing from this conversation.' },
      ];
      await panel.locator('input[type=file]').setInputFiles({ name: 'import.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(incoming)) });
      await panel.getByText('Imported 2 highlights.').waitFor();
      assert.equal((await readNotes(page)).length, 3);
      assert.equal(await panel.getByText('Text unavailable').count(), 1);
      await panel.getByRole('button', { name: 'Edit highlight: Missing from this conversation.' }).click();
      await editor.getByRole('button', { name: 'Delete highlight' }).click();
      assert.equal((await readNotes(page)).length, 2);
      await launcher.click();
    }

    await panel.getByRole('button', { name: `Edit highlight: ${proseQuote}` }).click();
    await editor.getByRole('button', { name: 'Delete highlight' }).click();
    assert.equal(await launcher.locator('.cm-notes-badge').textContent(), '1');
    assert.deepEqual((await readNotes(page)).map((entry) => entry.quote), [widgetQuote]);
    await selectText(prose, 28);
    await page.keyboard.press('h');
    assert.ok((await readNotes(page)).some((entry) => entry.quote === proseQuote && entry.color === 'yellow'));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1));
    assert.deepEqual(errors, [], 'no browser or widget errors');
    assert.deepEqual(external, [], 'all requests stay local');
    console.log(`✓ ${name}: highlights, notes, reload, widget, exports, filtering and deletion`);
  } finally {
    await context.close();
  }
}

async function verifyFallback(browser, base) {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  try {
    await context.addInitScript(() => Object.defineProperty(CSS, 'highlights', { value: undefined }));
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    await page.goto(base);
    const href = await page.locator('a.cm-card').first().getAttribute('href');
    await page.goto(new URL(href, base).href);
    await attachNotes(page);

    const prose = page.locator('.cm-thread .md :is(p,.md-user)').filter({ hasText: /\S.{25}/ }).first();
    const quote = await selectText(prose, 28);
    await page.keyboard.press('h');
    const mark = prose.locator('mark.cm-hl-mark');
    assert.equal(await mark.textContent(), quote);
    await mark.click();
    const editor = page.getByRole('dialog', { name: 'Edit highlight' });
    await editor.getByRole('button', { name: 'Change highlight to blue' }).click();
    assert.equal(await mark.getAttribute('data-color'), 'blue');
    await page.keyboard.press('Escape');

    const widget = page.locator('.dl-root').filter({ has: page.locator('input[type=range]') }).first();
    const heading = widget.locator('.dl-title').first();
    await heading.scrollIntoViewIfNeeded();
    await page.waitForFunction((root) => root.dataset.live === 'on', await widget.elementHandle());
    const widgetQuote = await selectText(heading);
    await page.keyboard.press('h');
    assert.equal(await widget.locator('mark.cm-hl-mark').count(), 0);

    await page.reload();
    await attachNotes(page);
    assert.equal(await mark.textContent(), quote);
    assert.deepEqual((await readNotes(page)).map((entry) => entry.quote), [quote, widgetQuote]);
    await page.locator('.cm-notes-launcher').click();
    const panel = page.getByRole('dialog', { name: 'Highlights & notes' });
    assert.equal(await panel.locator('.cm-notes-entry').count(), 2);
    console.log('✓ CSS highlight fallback paints prose and preserves widget notes');
  } finally {
    await context.close();
  }
}

await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}/`;
let browser;
try {
  browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch());
  for (const scheme of ['light', 'dark']) {
    for (const phone of [false, true]) await runScenario(browser, base, scheme, phone);
  }
  await verifyFallback(browser, base);
} finally {
  await browser?.close();
  server.close();
}
