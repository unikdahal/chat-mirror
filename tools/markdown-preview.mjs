import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { renderMarkdown } from '../src/render/markdown.mjs';

const root = new URL('../', import.meta.url);
const fixtureDir = new URL('test/fixtures/markdown/', root);
const outputDir = new URL('.cache/md-preview/', root);
await mkdir(outputDir, { recursive: true });

const assistantRefs = [{
  type: 'grouped_webpages',
  match: 'citepreviewhttppreviewbackoff',
  items: [
    { url: 'https://www.rfc-editor.org/rfc/rfc9110.html#name-retry-after', title: 'HTTP Semantics', label: 'RFC 9110' },
    { url: 'https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/',
      title: 'Timeouts, retries, and backoff with jitter', label: 'AWS Builders’ Library' },
  ],
}];

function previewBlock(text, options, label) {
  assert.equal(typeof text, 'string', label + ' is missing Markdown');
  const rendered = renderMarkdown(text, options);
  assert.doesNotMatch(rendered, /\\[[(]|[\uE200-\uE2FF]/, label + ' contains an unrendered delimiter or marker');
  assert.doesNotMatch(rendered, /class="katex-error"/, label + ' contains a KaTeX error');
  return '<section class="preview-block"><p class="preview-label">' + label +
    '</p><div class="md">' + rendered + '</div></section>';
}

const fixtureNames = (await readdir(fixtureDir)).filter((file) => file.endsWith('.md')).sort();
const fixtures = await Promise.all(fixtureNames.map(async (file) => {
  const text = await readFile(new URL(file, fixtureDir), 'utf8');
  const safeFile = file.replace(/[&<>"']/g, (char) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  return previewBlock(text, { refs: file === 'assistant.md' ? assistantRefs : [] }, safeFile);
}));

const sample = JSON.parse(await readFile(new URL('fixtures/sample-chat.json', root), 'utf8'));
const sampleStart = performance.now();
const sampleBlocks = [];
let markdownCount = 0;
let fallbackCount = 0;
let bytes = 0;
for (const [i, turn] of sample.turns.entries()) {
  for (const block of turn.blocks) {
    if (block.type === 'markdown') {
      sampleBlocks.push(previewBlock(block.text, block, 'Turn ' + (i + 1) + ' · Markdown'));
      bytes += Buffer.byteLength(block.text);
      markdownCount++;
    } else if (block.type === 'dil') {
      sampleBlocks.push(previewBlock(block.fallbackMarkdown, {}, 'Turn ' + (i + 1) + ' · DIL fallback'));
      bytes += Buffer.byteLength(block.fallbackMarkdown);
      fallbackCount++;
    }
  }
}
const renderMs = performance.now() - sampleStart;
console.log('Rendered %d Markdown blocks and %d DIL fallbacks (%d bytes) in %s ms.',
  markdownCount, fallbackCount, bytes, renderMs.toFixed(1));

const preview = new URL('index.html', outputDir);
await writeFile(preview, `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Markdown preview</title>
  <link rel="stylesheet" href="../../node_modules/katex/dist/katex.min.css">
  <link rel="stylesheet" href="../../src/render/markdown.css">
  <style>
    :root { color-scheme: light dark; }
    :root[data-theme="light"] { color-scheme: light; }
    :root[data-theme="dark"] { color-scheme: dark; }
    body { margin: 0; color: var(--md-text); background: var(--md-subtle); font: 1rem/1.5 var(--md-font); }
    main { box-sizing: border-box; max-width: 53rem; margin: auto; padding: 1rem 1.5rem 3rem; }
    .preview-block {
      padding: clamp(0.75rem, 4vw, 1.8rem);
      margin-block: 1rem;
      border: 1px solid var(--md-border);
      border-radius: 0.85rem;
      background: var(--md-surface);
    }
    .preview-label { color: var(--md-muted); font-size: 0.78rem; margin: 0 0 0.9rem; }
    .preview-block:nth-child(n+3) { content-visibility: auto; contain-intrinsic-size: auto 36rem; }
    @media (max-width: 540px) { main { padding: 0 0.55rem 2rem; } }
  </style>
</head>
<body>
  <main>${fixtures.join('\n')}${sampleBlocks.join('\n')}</main>
</body>
</html>`);

const browser = await chromium.launch({ channel: 'chrome' });
try {
  for (const colorScheme of ['light', 'dark']) {
    const page = await browser.newPage({ colorScheme, viewport: { width: 960, height: 1340 } });
    await page.goto(preview.href, { waitUntil: 'domcontentloaded' });
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await page.locator('.preview-block').count(), fixtures.length + sampleBlocks.length);
    await page.screenshot({ path: new URL(colorScheme + '.png', outputDir).pathname });

    const chip = page.locator('.md-cite-link').first();
    const popover = page.locator('.md-cite-popover').first();
    await chip.hover();
    const desktop = await popover.boundingBox();
    assert.ok(desktop && desktop.x >= 0 && desktop.x + desktop.width <= 960, 'Citation popover fits on desktop');
    await page.mouse.move(0, 0);

    await page.setViewportSize({ width: 360, height: 1340 });
    const layout = await page.evaluate(() => {
      const table = document.querySelector('.md-table');
      const code = document.querySelector('.md-code pre');
      return {
        content: document.documentElement.scrollWidth,
        tableScrolls: table.scrollWidth > table.clientWidth,
        codeScrolls: code.scrollWidth > code.clientWidth,
      };
    });
    assert.deepEqual(layout, { content: 360, tableScrolls: true, codeScrolls: true });
    await page.screenshot({ path: new URL(colorScheme + '-mobile.png', outputDir).pathname });
    if (colorScheme === 'dark') {
      await chip.focus();
      const bounds = await popover.boundingBox();
      const trigger = await chip.boundingBox();
      assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 360 &&
        bounds.y >= trigger.y + trigger.height, 'Citation popover fits below its chip on a phone');
      await page.screenshot({ path: new URL('dark-mobile-citation.png', outputDir).pathname });
    }
    await page.close();
  }
} finally {
  await browser.close();
}

console.log('Wrote the preview and screenshots to %s', outputDir.pathname);
