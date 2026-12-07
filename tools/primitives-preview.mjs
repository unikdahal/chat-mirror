import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import renderToString from 'preact-render-to-string';
import { buildDil } from '../src/dil/host.js';
import { primitives } from '../src/dil/primitives.js';
import '../src/dil/server-tex.mjs';

const project = fileURLToPath(new URL('..', import.meta.url));
const preview = resolve(project, '.cache/preview');
const index = resolve(preview, 'index.html');
const katexCssPath = fileURLToPath(import.meta.resolve('katex/dist/katex.min.css'));

async function standaloneKatexCss(css) {
  const sources = [...css.matchAll(/url\((fonts\/[^)]+\.woff2)\) format\("woff2"\)[^}]*/g)];
  const embedded = await Promise.all(sources.map(async ([rule, font]) => {
    const data = await readFile(resolve(dirname(katexCssPath), font), 'base64');
    return [rule, `url(data:font/woff2;base64,${data}) format("woff2")`];
  }));
  for (const [rule, replacement] of embedded) css = css.replace(rule, replacement);
  return css;
}

const [data, spec, themeCss, katexCss] = await Promise.all([
  readFile(resolve(project, 'fixtures/sample-chat.json'), 'utf8').then(JSON.parse),
  readFile(resolve(project, 'spec/spec.json'), 'utf8').then(JSON.parse),
  readFile(resolve(project, 'src/dil/theme.css'), 'utf8'),
  readFile(katexCssPath, 'utf8').then(standaloneKatexCss),
]);

const missing = Object.keys(spec.primitives).filter((type) => !Object.hasOwn(primitives, type));
if (missing.length) console.error('Missing primitive registrations:', missing.join(', '));

const blocks = [];
const sections = [];
let errors = 0;
let unknown = 0;
for (const [turnIndex, turn] of data.turns.entries()) {
  for (const [blockIndex, block] of turn.blocks.entries()) {
    if (block.type !== 'dil') continue;
    const id = blocks.push(block);
    try {
      const markup = renderToString(buildDil(block, primitives));
      const unrecognized = Array.from(markup.matchAll(/<div data-dl-unknown="([^"]*)"/g), (match) => match[1]);
      if (unrecognized.length) {
        unknown += unrecognized.length;
        console.error(`Block ${id} has unknown elements:`, [...new Set(unrecognized)].join(', '));
      }
      sections.push(`<section><h2>DIL block ${id} · turn ${turnIndex + 1}, block ${blockIndex + 1}</h2><div class="dl-root" id="dil-${id}">${markup}</div></section>`);
    } catch (error) {
      errors++;
      console.error(`Block ${id} (turn ${turnIndex + 1}, block ${blockIndex + 1}) failed SSR:`, error);
      sections.push(`<section><h2>DIL block ${id}</h2><p>Server rendering failed. See console output.</p></section>`);
    }
  }
}

await mkdir(preview, { recursive: true });
await writeFile(index, `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>DIL primitives preview</title>
<style>
:root { background:#f3f5f5; color:#202529; }
@media (prefers-color-scheme:dark) {
  :root:not([data-theme=light]) { background:#15181a; color:#edf0f2; }
}
:root[data-theme=dark] { background:#15181a; color:#edf0f2; }
body { margin:0; font-family:ui-sans-serif, system-ui, sans-serif; }
main { max-width:920px; padding:20px 12px 40px; margin-inline:auto; }
h1 { font-size:1.5rem; margin:0 0 22px; font-weight:650; }
section + section { margin-block-start:28px; }
h2 { margin:0 0 8px; font-size:0.8125rem; font-weight:600; opacity:0.75; }
${themeCss}
${katexCss}
</style>
</head>
<body><main><h1>DIL primitives preview</h1>${sections.join('\n')}</main></body>
</html>\n`);

console.log(`Rendered ${blocks.length - errors}/${blocks.length} DIL blocks with ${errors} errors and ${unknown} unknown elements.`);
console.log(index);
if (errors || unknown || missing.length || !blocks.length) {
  process.exitCode = 1;
} else if (process.argv.includes('--interactive')) {
  await runBrowserChecks();
}

async function runBrowserChecks() {
  const [{ chromium }, { build }] = await Promise.all([import('playwright'), import('esbuild')]);
  const blockIndex = blocks.findIndex((block) =>
    block.code.includes('jsx("segmented-control"') && block.code.includes('jsx("slider"') && block.code.includes('jsx("button"'));
  assert.notEqual(blockIndex, -1, 'The sample needs a block with a slider, segments, and a button.');

  const widget = `#dil-${blockIndex + 1}`;
  const { outputFiles } = await build({
    bundle: true,
    write: false,
    minify: true,
    logLevel: 'silent',
    stdin: {
      resolveDir: project,
      contents: `
        import { hydrate } from 'preact';
        import { buildDil } from './src/dil/host.js';
        import { primitives } from './src/dil/primitives.js';
        hydrate(buildDil(${JSON.stringify(blocks[blockIndex])}, primitives), document.querySelector(${JSON.stringify(widget)}));
      `,
    },
  });

  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    const page = await browser.newPage({ viewport: { width: 1080, height: 1000 }, colorScheme: 'light' });
    page.setDefaultTimeout(8000);
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error));
    await page.goto(pathToFileURL(index).href);
    await page.evaluate(() => document.fonts.ready);

    const root = page.locator(widget);
    const slider = root.locator('input[type="range"]').first();
    const segments = root.locator('.dl-segmented').first();
    const step = root.getByRole('button', { name: 'Previous', exact: true })
      .and(root.locator('button:enabled')).first();
    const surface = () => root.evaluate((element) => getComputedStyle(element).getPropertyValue('--dl-surface').trim());
    const closestCard = (locator) => locator.locator('xpath=ancestor::div[contains(concat(" ",normalize-space(@class)," ")," dl-card ")][1]');
    const sliderCard = closestCard(slider);
    const segmentCard = closestCard(segments);
    const stepCard = closestCard(step);

    async function capture(locator, name) {
      await locator.scrollIntoViewIfNeeded();
      await page.screenshot({ path: resolve(preview, `${name}.png`), animations: 'disabled' });
    }

    assert.equal(await surface(), '#fff');
    await capture(sliderCard, 'light-widgets');
    await capture(root.locator('.dl-table').first(), 'light-table');

    await page.emulateMedia({ colorScheme: 'dark' });
    assert.equal(await surface(), '#202427');
    await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
    assert.equal(await surface(), '#fff');
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    await page.emulateMedia({ colorScheme: 'light' });
    assert.equal(await surface(), '#202427');

    await capture(segmentCard, 'dark-diagram');
    await page.setViewportSize({ width: 360, height: 900 });
    await page.getByRole('heading', { level: 1 }).scrollIntoViewIfNeeded();
    const layout = await page.evaluate(() => ({
      pageWidth: document.documentElement.scrollWidth,
      viewportWidth: innerWidth,
    }));
    assert.equal(layout.pageWidth, layout.viewportWidth, 'Fixture content must fit the phone viewport.');
    const tables = root.locator('.dl-table-scroll');
    const wideTableIndex = await tables.evaluateAll((elements) =>
      elements.findIndex((table) => table.scrollWidth > table.clientWidth));
    assert.notEqual(wideTableIndex, -1, 'Wide tables should scroll within their own wrappers.');
    const wideTable = tables.nth(wideTableIndex);
    await capture(wideTable, 'dark-phone-table');
    assert.ok(await wideTable.evaluate((table) => {
      table.scrollLeft = table.scrollWidth;
      return table.scrollLeft > 0;
    }), 'The table should reveal more columns when scrolled.');
    await capture(sliderCard, 'dark-phone-widgets');

    await page.addScriptTag({ content: outputFiles[0].text });
    const sliderMarkup = await sliderCard.locator('svg.dl-svg').first().innerHTML();
    const segmentMarkup = await segmentCard.locator('svg.dl-svg').first().innerHTML();
    const stepText = await stepCard.innerText();
    const initialValue = await slider.inputValue();

    await slider.press('ArrowRight');
    assert.notEqual(await slider.inputValue(), initialValue);
    assert.notEqual(await sliderCard.locator('svg.dl-svg').first().innerHTML(), sliderMarkup, 'The slider should update the diagram.');

    const unselected = segments.locator('button[aria-pressed="false"]').first();
    const option = await unselected.innerText();
    await unselected.click();
    assert.equal(await segments.getByRole('button', { name: option, exact: true }).getAttribute('aria-pressed'), 'true');
    assert.notEqual(await segmentCard.locator('svg.dl-svg').first().innerHTML(), segmentMarkup, 'The selected segment should update the diagram.');

    await step.click();
    assert.notEqual(await stepCard.innerText(), stepText, 'The Previous button should change the displayed step.');
    assert.deepEqual(pageErrors, []);
    console.log('Chrome checks passed for light and dark themes, 360px layout, and live slider, segments, and button updates.');
    console.log(`Screenshots saved in ${preview}.`);
  } finally {
    await browser.close();
  }
}
