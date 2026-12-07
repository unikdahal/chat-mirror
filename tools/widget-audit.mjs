// Usage: node tools/widget-audit.mjs [url] [out] [--measure-only | --resume] [--mode=light|dark|phone]
// Expects an already-served, unlocked chat. Resume only against the same build.
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { loadAllAnswers } from './load-all.mjs';

const args = process.argv.slice(2);
const measureOnly = args.includes('--measure-only');
const resume = args.includes('--resume');
const mode = args.find((arg) => arg.startsWith('--mode='))?.slice('--mode='.length);
const [url = 'http://localhost:4180/', out = '.cache/audit'] = // pass a chat page URL
  args.filter((arg) => !arg.startsWith('--'));
const modes = [
  { name: 'light', width: 1280, height: 900, colorScheme: 'light' },
  { name: 'dark', width: 1280, height: 900, colorScheme: 'dark' },
  { name: 'phone', width: 390, height: 844, colorScheme: 'light', hasTouch: true, isMobile: true },
];

if (mode && !modes.some(({ name }) => name === mode)) throw new Error(`Unknown mode: ${mode}`);

const checks = [
  'overflow', 'text-clipped', 'svg-overlap', 'svg-viewbox', 'contrast',
  'icon-center', 'collapsed', 'hit-target', 'empty-row',
];
const roots = '.dl-root';
const widgetTargets = '.dl-card:not(.dl-card .dl-card), svg.dl-svg';
const targets = `${roots} :is(${widgetTargets})`;

function measure({ targets, roots, phone }) {
  const findings = [];
  const widgets = [...document.querySelectorAll(roots)];
  const shots = [...document.querySelectorAll(targets)];
  const shotNumbers = new Map(shots.map((el, i) => [el, i + 1]));
  const style = new WeakMap();
  const bounds = new WeakMap();
  const css = (el) => {
    if (!style.has(el)) style.set(el, getComputedStyle(el));
    return style.get(el);
  };
  const rect = (el) => {
    if (!bounds.has(el)) bounds.set(el, el.getBoundingClientRect());
    return bounds.get(el);
  };
  const format = (value) => Math.round(value * 10) / 10;
  const shorten = (value) => value.replace(/\s+/g, ' ').trim().slice(0, 105);
  const snippet = (el) => {
    const classes = [...el.classList].filter((name) => name.startsWith('dl-'));
    return [el.localName + classes.map((name) => '.' + name).join('.'), shorten(el.textContent || '')].filter(Boolean).join(' ');
  };
  const shotOf = (el) => {
    for (let node = el; node; node = node.parentElement) {
      if (shotNumbers.has(node)) return shotNumbers.get(node);
    }
    return null;
  };
  const manifests = shots.map((el, i) => ({
    index: i + 1,
    widget: widgets.indexOf(el.closest(roots)) + 1,
    kind: el.matches('svg') ? 'svg' : 'card',
    snippet: snippet(el),
  }));

  const rgb = new Map();
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const pixel = canvas.getContext('2d', { willReadFrequently: true });
  function color(paint) {
    if (paint === 'none') return [0, 0, 0, 0];
    if (!rgb.has(paint)) {
      pixel.clearRect(0, 0, 1, 1);
      pixel.fillStyle = 'transparent';
      pixel.fillStyle = paint;
      pixel.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = pixel.getImageData(0, 0, 1, 1).data;
      rgb.set(paint, [r / 255, g / 255, b / 255, a / 255]);
    }
    return rgb.get(paint);
  }
  function paintOver(paint, background, opacity = 1) {
    const alpha = paint[3] * opacity;
    return background.map((channel, i) => paint[i] * alpha + channel * (1 - alpha));
  }
  const backgrounds = new WeakMap();
  function background(el) {
    if (!el) return [1, 1, 1];
    if (!backgrounds.has(el)) {
      backgrounds.set(el, paintOver(color(css(el).backgroundColor), background(el.parentElement)));
    }
    return backgrounds.get(el);
  }
  function opacity(el, stop) {
    let alpha = 1;
    for (let node = el; node && node !== stop; node = node.parentElement) alpha *= Number(css(node).opacity);
    return alpha;
  }
  function luminance(rgb) {
    const linear = rgb.map((c) => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
  }
  function contrast(paint, backdrop, alpha) {
    const light = luminance(paintOver(color(paint), backdrop, alpha));
    const dark = luminance(backdrop);
    return (Math.max(light, dark) + 0.05) / (Math.min(light, dark) + 0.05);
  }
  function visible(el) {
    return el.getClientRects().length > 0 && css(el).visibility !== 'hidden';
  }
  function scrolls(el) {
    return ['auto', 'scroll'].includes(css(el).overflowX);
  }
  function meaningful(node) {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent.trim().length > 0;
    if (node.nodeType !== Node.ELEMENT_NODE || node.matches('.dl-spacer') || !visible(node)) return false;
    if (node.matches('svg, img, input, button, select, textarea')) return true;
    if (node.matches('.dl-box') && color(css(node).backgroundColor)[3] > 0) {
      const box = rect(node);
      if (box.width > 0 && box.height > 0) return true;
    }
    return [...node.childNodes].some(meaningful);
  }
  const tolerance = 2;
  const range = document.createRange();

  for (const [widgetIndex, widget] of widgets.entries()) {
    const elements = [widget, ...widget.querySelectorAll('*')];
    const indices = new Map(elements.map((el, i) => [el, i + 1]));
    const report = (check, el, detail) => findings.push({
      check, widget: widgetIndex + 1, element: indices.get(el), shot: shotOf(el), snippet: snippet(el), detail,
    });

    for (const el of elements) {
      if (el instanceof SVGElement || !visible(el) || el.closest('.katex, .dl-cite-popover')) continue;
      const box = rect(el);
      const rules = css(el);
      const text = [...el.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim());
      const parent = el.parentElement;
      if (el !== widget && box.width > 0 && box.height > 0 && !scrolls(parent) && css(parent).display !== 'inline') {
        const outer = rect(parent);
        const overflow = Math.max(outer.left - box.left, box.right - outer.right);
        // Inline code's own padding pokes a few px past its text span: normal typography, not overflow.
        const slack = el.matches('code') && css(el).display === 'inline' ? 6 : tolerance;
        if (overflow > slack) report('overflow', el, `${format(overflow)}px beyond ${snippet(parent)}`);
      }

      if (el.clientWidth > 0 && el.scrollWidth > el.clientWidth + tolerance && !scrolls(el)) {
        const left = box.left + el.clientLeft;
        const right = left + el.clientWidth;
        if (text.some((node) => {
          range.selectNodeContents(node);
          return [...range.getClientRects()].some((r) => r.left < left - tolerance || r.right > right + tolerance);
        })) report('text-clipped', el, `scrollWidth ${el.scrollWidth}px / clientWidth ${el.clientWidth}px`);
      }

      if (text.length && box.width > 0 && box.height > 0 && !el.closest(':disabled')) {
        const ratio = contrast(rules.color, background(el), opacity(el));
        if (ratio < 3) report('contrast', el, `${ratio.toFixed(2)}:1 text`);
      }

      if ((box.width <= 0.5 || box.height <= 0.5) && rules.display !== 'contents' && [...el.childNodes].some(meaningful)) {
        report('collapsed', el, `${format(box.width)}×${format(box.height)}px with content`);
      }

      if (el.matches('.dl-box') && el.style.width && !el.style.width.includes('%') && el.style.width === el.style.height &&
          el.children.length === 1 && el.firstElementChild.matches('.dl-icon')) {
        const icon = rect(el.firstElementChild);
        const dx = icon.left + icon.width / 2 - (box.left + box.width / 2);
        const dy = icon.top + icon.height / 2 - (box.top + box.height / 2);
        if (Math.abs(dx) > tolerance || Math.abs(dy) > tolerance) {
          report('icon-center', el.firstElementChild, `${format(dx)}px horizontal, ${format(dy)}px vertical from tile center`);
        }
      }

      if (phone && el.matches('button, input, select, textarea, a[href], [role=button]') && !el.matches(':disabled')) {
        const target = el.closest('label') ?? el;
        const hit = rect(target);
        if (hit.width < 31.5 || hit.height < 31.5) {
          report('hit-target', el, `${format(hit.width)}×${format(hit.height)}px`);
        }
      }

      if (el.matches('.dl-row')) {
        const children = [...el.childNodes];
        const spacer = children.findLastIndex((child) => child.nodeType === Node.ELEMENT_NODE && child.matches('.dl-spacer'));
        if (!children.some(meaningful)) report('empty-row', el, 'no rendered content');
        else if (spacer >= 0 && !children.slice(spacer + 1).some(meaningful)) {
          report('empty-row', el, 'no rendered content after spacer');
        }
      }
    }

    for (const svg of widget.querySelectorAll('svg.dl-svg')) {
      const view = svg.viewBox.baseVal;
      const screen = svg.getScreenCTM();
      if (!screen || !view.width || !view.height || !visible(svg)) continue;
      const toView = screen.inverse();
      const shapes = [...svg.querySelectorAll('rect, circle, ellipse, path, polygon, polyline')]
        .filter((node) => css(node).fill !== 'none' && visible(node))
        .map((node) => ({ node, fromScreen: node.getScreenCTM()?.inverse(), rules: css(node) }));
      const labels = [];
      for (const el of svg.querySelectorAll('text')) {
        if (!visible(el) || !el.textContent.trim()) continue;
        const matrix = el.getScreenCTM();
        if (!matrix) continue;
        const { x, y, width, height } = el.getBBox();
        if (!width || !height) {
          report('collapsed', el, 'SVG label has a zero-size bounding box');
          continue;
        }
        const transform = toView.multiply(matrix);
        const corners = [[x, y], [x + width, y], [x, y + height], [x + width, y + height]]
          .map(([x, y]) => new DOMPoint(x, y).matrixTransform(transform));
        const left = Math.min(...corners.map((p) => p.x));
        const right = Math.max(...corners.map((p) => p.x));
        const top = Math.min(...corners.map((p) => p.y));
        const bottom = Math.max(...corners.map((p) => p.y));
        const outside = Math.max(view.x - left, right - view.x - view.width, view.y - top, bottom - view.y - view.height);
        if (outside > tolerance) report('svg-viewbox', el, `${format(outside)} units outside the viewBox`);

        const area = (right - left) * (bottom - top);
        for (const previous of labels) {
          const w = Math.min(right, previous.right) - Math.max(left, previous.left);
          const h = Math.min(bottom, previous.bottom) - Math.max(top, previous.top);
          const overlap = w * h / Math.min(area, previous.area);
          if (w > tolerance && h > tolerance && overlap > 0.2) {
            report('svg-overlap', el, `${Math.round(overlap * 100)}% bounds overlap with element ${indices.get(previous.el)} (${snippet(previous.el)})`);
          }
        }
        labels.push({ el, left, right, top, bottom, area });

        const rules = css(el);
        if (rules.fill === 'none') continue;
        const point = new DOMPoint(x + width / 2, y + height / 2).matrixTransform(matrix);
        let surface = background(svg);
        for (const shape of shapes) {
          if (!shape.fromScreen || !(shape.node.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
          if (shape.node.isPointInFill(point.matrixTransform(shape.fromScreen))) {
            surface = paintOver(color(shape.rules.fill), surface, Number(shape.rules.fillOpacity) * opacity(shape.node, svg));
          }
        }
        const ratio = contrast(rules.fill, surface, Number(rules.fillOpacity) * opacity(el, svg));
        if (ratio < 3) report('contrast', el, `${ratio.toFixed(2)}:1 SVG label`);
      }
    }
  }

  return { widgets: widgets.length, shots: manifests, findings };
}

async function screenshotElements(page, folder, result, width, height) {
  const session = await page.context().newCDPSession(page);
  const existing = new Set(resume ? await readdir(folder) : []);
  const widgets = await page.locator(roots).elementHandles();
  await page.addStyleTag({ content: `
    [data-widget-audit] { content-visibility: visible !important; }
    .cm-totop { visibility: hidden !important; }
    .cm-top { position: static !important; }
  ` });

  for (const [widgetIndex, widget] of widgets.entries()) {
    const shots = result.shots.filter((shot) => shot.widget === widgetIndex + 1);
    const pending = shots.some((shot) => !existing.has(`${String(shot.index).padStart(3, '0')}.png`));
    const elements = pending ? await widget.$$(widgetTargets) : [];
    if (pending && elements.length !== shots.length) throw new Error(`Screenshot targets changed in widget ${widgetIndex + 1}`);
    if (pending) {
      await page.evaluate(() => document.fonts.ready);
      // Capture from a painted turn even when the chat uses content-visibility.
      await widget.evaluate(async (el) => {
        el.closest('.cm-turn')?.setAttribute('data-widget-audit', '');
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      });
    }
    for (const [index, element] of elements.entries()) {
      const shot = shots[index];
      const name = `${String(shot.index).padStart(3, '0')}.png`;
      if (!existing.has(name)) {
        const file = path.join(folder, name);
        const clip = await element.evaluate(async (el) => {
          let box = el.getBoundingClientRect();
          if (box.top < 0 || box.bottom > innerHeight || box.left < 0 || box.right > innerWidth) {
            el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
            await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            box = el.getBoundingClientRect();
          }
          const x = Math.floor(box.left + scrollX);
          const y = Math.floor(box.top + scrollY);
          return { x, y, width: Math.ceil(box.right + scrollX) - x, height: Math.ceil(box.bottom + scrollY) - y, scale: 1 };
        });
        const { data } = await session.send('Page.captureScreenshot', {
          format: 'png',
          clip,
          captureBeyondViewport: clip.width > width || clip.height > height,
          optimizeForSpeed: true,
        });
        await writeFile(file, Buffer.from(data, 'base64'));
      }
      await element.dispose();
    }

    // Finished widgets can release their rendered DOM while the rest of the
    // page keeps the same containing blocks and viewport width.
    await widget.evaluate((el) => {
      el.closest('.cm-turn')?.removeAttribute('data-widget-audit');
      el.remove();
    });
    await widget.dispose();
  }
  await session.detach();
}

for (const { name, width, height, ...options } of modes) {
  if (mode && mode !== name) continue;
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    const context = await browser.newContext({ viewport: { width, height }, serviceWorkers: 'block', reducedMotion: 'reduce', ...options });
    try {
      const page = await context.newPage();
      const response = await page.goto(url, { waitUntil: 'load' });
      if (!response?.ok()) throw new Error(`Cannot open ${url} (HTTP ${response?.status()})`);
      await loadAllAnswers(page);
      const widgets = await page.locator(roots).all();
      if (!widgets.length) throw new Error(`No widgets found at ${url}`);
      const folder = path.join(out, name);
      const reportFile = path.join(folder, 'report.json');
      await mkdir(folder, { recursive: true });

      for (let pass = 0; pass < 3; pass++) {
        for (const widget of widgets) if (!(await widget.getAttribute('data-live'))) await widget.scrollIntoViewIfNeeded();
      }
      await page.locator(`${roots}:not([data-live="on"], [data-live="error"])`).first().waitFor({ state: 'detached', timeout: 45000 });
      const live = await page.locator(roots).evaluateAll((elements) => elements.map((el) => el.dataset.live));
      const failure = live.findIndex((state) => state !== 'on');
      if (failure !== -1) throw new Error(`Widget ${failure + 1} failed to activate in ${name}`);

      const saved = resume && !measureOnly ? await readFile(reportFile, 'utf8').catch((error) => {
        if (error.code !== 'ENOENT') throw error;
      }) : null;
      let result;
      if (saved) {
        result = JSON.parse(saved);
        if (result.widgets !== widgets.length || result.mode !== name) throw new Error(`Cannot resume with a different chat or mode (${name})`);
      } else {
        await page.evaluate(() => document.fonts.ready);
        result = await page.evaluate(measure, { targets, roots, phone: name === 'phone' });
        const counts = Object.fromEntries(checks.map((key) => [key, 0]));
        for (const finding of result.findings) counts[finding.check]++;
        result = { mode: name, counts, ...result };
        await writeFile(reportFile, JSON.stringify(result, null, 2) + '\n');
      }
      console.log(`\n${name}: ${result.widgets} live widgets, ${result.shots.length} screenshot targets`);
      for (const [check, count] of Object.entries(result.counts)) console.log(`  ${check}: ${count}`);
      for (const { check, widget, element, shot, snippet, detail } of result.findings) {
        console.log(`  [${check}] widget ${widget}, element ${element}${shot ? `, shot ${shot}` : ''} — ${snippet} (${detail})`);
      }
      if (!measureOnly) await screenshotElements(page, folder, result, width, height);
    } finally {
      await context.close();
    }
  } finally {
    await browser.close();
  }
}
