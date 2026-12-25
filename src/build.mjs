// Static site generator: chats/*.json.gz -> site/
//
// site/
//   index.html                 library of all exported chats
//   assets/app.js|app.css      client runtime (lazy widget activation, theme, copy)
//   assets/katex/…             KaTeX css + fonts (self-hosted: no CDNs)
//   c/<slug>/index.html        fully server-rendered conversation (readable with JS off)
//   c/<slug>/w/<n>.json        widget programs, fetched only when scrolled near
//
// Every URL is relative, so the site works under any GitHub Pages sub-path.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { renderToString } from 'preact-render-to-string';
import { buildDil } from './dil/host.js';
import { primitives, setFlashcardSink, setTexRenderer, texKey } from './dil/primitives.js';
import { texToHtml } from './render/tex.mjs';
import { KDF, sealFile, siteKey } from './chunks.mjs';
import { splitAnswer } from './split.mjs';
import { renderMarkdown, renderCode } from './render/markdown.mjs';
import { listChats, readChat, slugify } from './store.mjs';
import { earlyScript, lockScreen } from './crypto.mjs';
import { extractHeadings } from './normalize.mjs';

// Widget SSR records every formula it renders, so the program can ship them pre-rendered.
let texCapture = null;
setTexRenderer((tex, opts) => {
  const html = texToHtml(tex, opts);
  if (texCapture) texCapture[texKey(tex, !!opts?.display)] = html;
  return html;
});

// ...and every flashcard deck, so the library's review deck can include them.
let cardCapture = null;
setFlashcardSink(({ title, deck }) => cardCapture?.(title, deck));

/** Text of a card side (a string, or markup a widget built). */
function cardText(x) {
  if (x == null) return '';
  if (typeof x === 'string' || typeof x === 'number') return String(x).trim();
  try {
    return renderToString(x)
      .replace(/<annotation[\s\S]*?<\/annotation>/g, '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
      .replace(/\s+/g, ' ')
      .trim();
  } catch {
    return '';
  }
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const fmtDate = (t) => (t ? new Date(t * 1000).toISOString().slice(0, 10) : '');

function headingsOf(block) {
  const all = block.headings || (block.type === 'markdown' && !block.plain ? extractHeadings(block.text) : []);
  // Outline = the top level actually used for sections (h1 when there are several, else h2).
  const h1 = all.filter((h) => h.level === 1);
  const top = h1.length >= 3 ? h1 : all.filter((h) => h.level <= 2);
  return top.slice(0, 60);
}

function firstLine(s, n = 80) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
}

const ICON = {
  sparkle:
    '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/></svg>',
  file: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/></svg>',
  chevron:
    '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>',
  sun: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
  copy: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>',
  reset:
    '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>',
  settings:
    '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/></svg>',
  search:
    '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
  menu: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16"/></svg>',
  back: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 6-6 6 6 6"/></svg>',
  up: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 15 6-6 6 6"/></svg>',
};

// Version of the app in its file names: a hash of the bundle, so it changes only when the
// app does (a deploy that just adds a chat keeps every reader's cached app and offline
// chats). New pages never run with another build's app.js/app.css. (Plain app.js/app.css
// are kept for a page from an older build, which then reloads.)
let assetVersion = '';

const hash = (parts, key) => {
  const h = key ? crypto.createHmac('sha256', key) : crypto.createHash('sha256');
  for (const p of parts) h.update(String(p)).update('\0');
  return h.digest('base64url').slice(0, 12);
};

function layout({ title, description = '', rel, body, bodyClass = '', extraHead = '', earlyHead = '' }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="no-referrer">
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Crect width='24' height='24' rx='6' fill='%230d9488'/%3E%3Cpath d='M7 8h10M7 12h10M7 16h6' stroke='white' stroke-width='2' stroke-linecap='round'/%3E%3C/svg%3E">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<script>try{var t=localStorage.getItem('cm-theme');if(t)document.documentElement.dataset.theme=t;if(localStorage.getItem('cm-key'))document.documentElement.classList.add('cm-auto')}catch(e){}</script>
${earlyHead}
<link rel="stylesheet" href="${rel}assets/katex/katex.min.css">
<link rel="stylesheet" href="${rel}assets/app.${assetVersion}.css">
<link rel="manifest" href="${rel}manifest.webmanifest">
<meta name="theme-color" content="#0d9488">
${extraHead}
</head>
<body class="${bodyClass}">
${body}
<script type="module" src="${rel}assets/app.${assetVersion}.js"></script>
</body>
</html>
`;
}

/** Render one block to HTML. Returns {html, widget?} */
function renderBlock(block, ctx) {
  switch (block.type) {
    case 'markdown':
      return { html: `<div class="md">${renderMarkdown(block.text, { refs: block.refs, plain: !!block.plain })}</div>` };
    case 'attachments':
      return {
        html: `<div class="cm-files">${block.files
          .map((f) => `<span class="cm-file">${ICON.file}<span>${esc(f.name)}</span></span>`)
          .join('')}</div>`,
      };
    case 'image':
      return block.src
        ? { html: `<img class="cm-img" src="${esc(block.src)}" alt="" loading="lazy" decoding="async">` }
        : { html: `<div class="cm-img-missing">Image not included in export</div>` };
    case 'dil': {
      const codeBlocks = (block.codeBlocks || []).map((c) => {
        try {
          return { ...c, html: renderCode(c.code, c.lang).html };
        } catch {
          return c;
        }
      });
      const program = { code: block.code, constants: block.constants, components: block.components, codeBlocks, cdw: block.cdw };
      let inner;
      texCapture = {};
      const seen = new Set();
      cardCapture = (title, deck) => {
        for (const c of deck) {
          const front = cardText(c.front);
          const back = cardText(c.back);
          const id = crypto.createHash('sha1').update(`${front}\0${back}`).digest('base64url').slice(0, 12);
          if (!front || !back || seen.has(id)) continue;
          seen.add(id);
          ctx.cards.push({ id, front, back, deck: title ? String(title) : '', turn: ctx.turn });
        }
      };
      try {
        inner = renderToString(buildDil(program, primitives));
      } catch (e) {
        ctx.warnings.push(`widget ${ctx.widgets.length}: SSR failed (${e.message}); using fallback markdown`);
        inner = `<div class="md">${renderMarkdown(block.fallbackMarkdown || '')}</div>`;
      }
      if (Object.keys(texCapture).length) program.tex = texCapture;
      texCapture = null;
      cardCapture = null;
      const n = ctx.widgets.length;
      ctx.widgets.push(program);
      // No state and no handlers: the server markup is already the final page, so skip
      // the fetch + hydrate entirely (cheaper, and nothing to "activate" later).
      const interactive = /DIL\.use(?:State|Reducer|Effect|LayoutEffect|Ref)\b|"on[A-Z]\w*":|__chatgptClientDefinedWidget/.test(block.code);
      if (!interactive) return { html: `<div class="dl-root" data-wid="${n}" data-live="on" data-static>${inner}</div>` };
      return { html: `<div class="dl-root" data-w="w/${n}.${ctx.locked ? 'enc.json' : 'json'}" data-wid="${n}">${inner}</div>` };
    }
    default:
      return { html: '' };
  }
}

function renderActivity(turn) {
  if (!turn.activity?.length) return '';
  const recap = turn.activity.filter((a) => a.kind === 'recap').map((a) => a.summary);
  const steps = turn.activity.filter((a) => a.kind !== 'recap');
  const label = recap[0] || (steps.length ? `${steps.length} step${steps.length > 1 ? 's' : ''}` : 'Activity');
  return `<details class="cm-activity"><summary>${ICON.chevron}<span>${esc(label)}</span>${
    steps.length && recap.length ? `<span class="cm-muted">· ${steps.length} step${steps.length > 1 ? 's' : ''}</span>` : ''
  }</summary><ol>${steps
    .map((s) => `<li><span class="cm-step-kind cm-k-${esc(s.kind)}"></span><span>${esc(s.summary)}</span>${s.text ? `<p>${esc(s.text)}</p>` : ''}</li>`)
    .join('')}</ol></details>`;
}

/** Markdown for copy/export: source markdown, or the widget's text-only fallback. */
function blockMarkdown(b) {
  if (b.type === 'markdown') return b.text;
  if (b.type === 'dil') return String(b.fallbackMarkdown || '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\\([:.\-#])/g, '$1');
  if (b.type === 'attachments') return b.files.map((f) => `📎 ${f.name}`).join('\n');
  return '';
}

const readMinutes = (md) => Math.max(1, Math.round(String(md).split(/\s+/).length / 230));

export /**
 * Rough rendered height (desktop px) of an answer, fitted on real chats:
 * h ≈ 0.84·visible chars + 226·diagram (±25%, vs. 30k–90k px answers).
 */
function estimateHeight(html) {
  const chars = html.replace(/<(script|style)[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, '').replace(/&[a-z#0-9]+;/gi, ' ').length;
  const svgs = (html.match(/class="dl-svg"/g) || []).length;
  return Math.max(200, Math.round(0.84 * chars + 226 * svgs));
}

function renderChatPage(chat, { rel = '../../', locked = false } = {}) {
  const ctx = { widgets: [], warnings: [], locked, cards: [], turn: '' };
  const answers = {}; // turn number -> answer HTML (a chunk of its own, loaded when scrolled near)
  const toc = [];
  const markdown = {}; // turnId -> markdown (assistant answers + prompts)
  const turnsHtml = chat.turns
    .map((turn, i) => {
      const id = `t${i + 1}`;
      ctx.turn = id;
      if (turn.role === 'user') {
        const text = turn.blocks.find((b) => b.type === 'markdown')?.text || turn.blocks.find((b) => b.type === 'attachments')?.files?.[0]?.name || 'Prompt';
        toc.push({ id, text: firstLine(text, 90), kind: 'user', children: [], minutes: 0 });
        markdown[id] = turn.blocks.map(blockMarkdown).filter(Boolean).join('\n\n');
        return `<section class="cm-turn cm-user" id="${id}"><div class="cm-bubble">${turn.blocks.map((b) => renderBlock(b, ctx).html).join('')}</div></section>`;
      }
      const parts = [];
      const finals = [];
      // preamble (commentary) blocks first, then activity, then the answer
      for (const b of turn.blocks) (b.channel === 'commentary' ? parts : finals).push(b);
      const pre = parts.map((b) => `<div class="cm-preamble">${renderBlock(b, ctx).html}</div>`).join('');
      const ans = finals.map((b) => renderBlock(b, ctx).html).join('');
      const heads = turn.blocks.flatMap((b) => (b.channel === 'commentary' ? [] : headingsOf(b)));
      const md = finals.map(blockMarkdown).filter(Boolean).join('\n\n');
      markdown[id] = md;
      const minutes = readMinutes(md);
      const parent = toc[toc.length - 1];
      if (parent && parent.kind === 'user') {
        parent.children.push(...heads.map((h) => ({ ...h, turn: id })));
        parent.minutes += minutes;
      } else toc.push({ id, text: heads[0]?.text || 'Answer', kind: 'assistant', minutes, children: heads.slice(1).map((h) => ({ ...h, turn: id })) });
      const hasWidgets = finals.some((b) => b.type === 'dil');
      const actions = `<div class="cm-actions" data-turn="${id}">
<button type="button" class="cm-act" data-act="copy-md" title="Copy this answer as Markdown">${ICON.copy}<span>Copy</span></button>
${hasWidgets ? `<button type="button" class="cm-act" data-act="reset" title="Clear your answers, sliders and checkboxes in this answer">${ICON.reset}<span>Reset activities</span></button>` : ''}
<span class="cm-act-meta">${minutes} min read</span></div>`;
      const answerHtml = `${pre}${renderActivity(turn)}${ans}${md.trim() ? actions : ''}`;
      const est = estimateHeight(answerHtml);
      // The first answer's first screens ship inside the page itself (no extra request or
      // decrypt before text shows); its remainder is a chunk appended right after.
      const split = !Object.keys(answers).length && splitAnswer(answerHtml);
      if (split) {
        answers[`${i + 1}-rest`] = JSON.stringify({ widget: split.widgetTail, tail: split.tail });
        return `<section class="cm-turn cm-assistant" id="${id}" data-chunk="t/${i + 1}-rest" style="--cm-est:${est}"><div class="cm-avatar" aria-hidden="true">${ICON.sparkle}</div><div class="cm-answer" data-partial>${split.head}</div></section>`;
      }
      answers[i + 1] = answerHtml;
      return `<section class="cm-turn cm-assistant" id="${id}" data-chunk="t/${i + 1}" style="--cm-est:${est}"><div class="cm-avatar" aria-hidden="true">${ICON.sparkle}</div><div class="cm-answer" data-pending></div></section>`;
    })
    .join('\n');

  const tocHtml = `<nav class="cm-toc" aria-label="Contents"><div class="cm-bookmarks" hidden><div class="cm-toc-title">Bookmarks</div><ol></ol></div><div class="cm-toc-title">Contents</div><ol>${toc
    .map(
      (t) =>
        `<li><a href="#${t.id}" class="cm-toc-${t.kind}"><span>${esc(t.text)}</span>${t.minutes ? `<small>${t.minutes} min</small>` : ''}</a>${
          t.children.length
            ? `<ol>${t.children
                .map((c) => `<li><a href="#${c.turn}" data-heading="${esc(c.text)}" class="cm-toc-h${c.level}">${esc(firstLine(c.text, 70))}</a></li>`)
                .join('')}</ol>`
            : ''
        }</li>`
    )
    .join('')}</ol></nav>`;

  const meta = [fmtDate(chat.created), chat.model, `${chat.turns.filter((t) => t.role === 'user').length} prompts`].filter(Boolean);
  const body = `
<header class="cm-top">
  <a class="cm-icon-btn" href="${rel}index.html" aria-label="All chats">${ICON.back}</a>
  <button class="cm-icon-btn cm-toc-btn" type="button" aria-label="Contents" data-toggle-toc>${ICON.menu}</button>
  <div class="cm-top-title"><h1>${esc(chat.title)}</h1><div class="cm-meta">${meta.map(esc).join(' · ')}</div></div>
  <button class="cm-search-btn" type="button" aria-label="Search this chat" data-open-search>${ICON.search}<span>Search</span><kbd>/</kbd></button>
  <button class="cm-icon-btn" type="button" aria-label="Toggle theme" data-toggle-theme>${ICON.sun}</button>
  <button class="cm-icon-btn" type="button" aria-label="Reading settings" data-open-settings>${ICON.settings}</button>
  <div class="cm-progress" aria-hidden="true"><span></span></div>
</header>
<div class="cm-shell">
  ${tocHtml}
  <main class="cm-thread" data-chat="${esc(chat.id)}" data-title="${esc(chat.title)}" data-turns="${chat.turns.length}" data-widgets="${ctx.widgets.length}">
${turnsHtml}
    <footer class="cm-foot">Exported ${esc(fmtDate(Date.parse(chat.exportedAt) / 1000))} · static mirror · interactive widgets run locally in your browser</footer>
  </main>
</div>
<button class="cm-icon-btn cm-totop" type="button" aria-label="Back to top" data-totop>${ICON.up}</button>`;
  const chatMd =
    `# ${chat.title}\n\n` +
    chat.turns.map((t, i) => `## ${t.role === 'user' ? 'You' : 'Assistant'}\n\n${markdown[`t${i + 1}`] || ''}`).join('\n\n---\n\n') +
    '\n';
  // One card per front/back across the chat (decks are often repeated in later answers).
  const cards = [...new Map(ctx.cards.toReversed().map((c) => [c.id, c])).values()].reverse(); // first occurrence wins
  return { body, answers, widgets: ctx.widgets, warnings: ctx.warnings, title: chat.title, markdown, chatMd, cards };
}

/** owner/repo for the "Add chat" box: from Actions env, or the local git remote. */
function detectRepo() {
  if (process.env.GITHUB_REPOSITORY) return process.env.GITHUB_REPOSITORY;
  try {
    const cfg = fs.readFileSync(path.join(ROOT, '.git/config'), 'utf8');
    const m = cfg.match(/url\s*=\s*(?:https:\/\/github\.com\/|git@github\.com:)([^\s/]+\/[^\s]+?)(?:\.git)?\s*$/m);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

function addBox(repo, locked) {
  if (!repo) return '';
  return `<form class="cm-add" data-add data-repo="${esc(repo)}"${locked ? ' data-locked' : ''}>
  <div class="cm-add-text"><strong>Add chats</strong><span>Paste one or more ChatGPT share links. GitHub fetches them for you and publishes them here in a minute or two — your network never touches chatgpt.com. Chats you continue in ChatGPT update here by themselves once you press Share → Update link.</span></div>
  <div class="cm-add-row"><input type="text" inputmode="url" name="link" required placeholder="https://chatgpt.com/share/…  (several: separate with spaces)" aria-label="ChatGPT share links" autocomplete="off"><button type="submit">Add</button></div>
</form>`;
}

/** Chrome: prerender a link once it is hovered (~200 ms), so the click shows a ready page. */
const speculate = (selector) => `<script type="speculationrules">${JSON.stringify({ prerender: [{ where: { selector_matches: selector }, eagerness: 'moderate' }] })}</script>`;

function indexPage(entries, { locked = false, titleVault = null } = {}) {
  const cards = entries
    // Chats given an explicit --order come first, in that order; the rest newest first.
    .sort((a, b) => (a.order ?? Infinity) - (b.order ?? Infinity) || (b.updated || 0) - (a.updated || 0))
    .map(
      (e) => `<a class="cm-card" href="c/${esc(e.slug)}/index.html" data-chat-id="${esc(e.id)}" data-v="${esc(e.v)}"${e.cards ? ' data-cards' : ''} data-turns="${e.turns}" data-search="${esc((e.title + ' ' + e.preview).toLowerCase())}">
  <div class="cm-card-title">${esc(e.title)}</div>
  <div class="cm-card-progress" hidden><span></span></div>
  <div class="cm-card-preview">${esc(e.preview)}</div>
  <div class="cm-meta">${esc([fmtDate(e.created), e.model, `${e.prompts} prompts`, e.widgets ? `${e.widgets} interactive` : ''].filter(Boolean).join(' · '))}${e.locked ? ' · <span class="cm-lock">locked</span>' : ''}</div>
</a>`
    )
    .join('\n');
  return layout({
    title: 'Chat library',
    rel: '',
    bodyClass: 'cm-index',
    extraHead: (titleVault ? '<link rel="preload" href="titles.enc.json" as="fetch" crossorigin="anonymous">' : '') + speculate('a.cm-card, a.cm-continue-card'),
    earlyHead: titleVault ? earlyScript(titleVault, './', 'titles') : '',
    body: `<header class="cm-top"><div class="cm-top-title"><h1>Chat library</h1><div class="cm-meta">${entries.length} conversation${entries.length === 1 ? '' : 's'}</div></div><button class="cm-icon-btn" type="button" aria-label="Toggle theme" data-toggle-theme>${ICON.sun}</button><button class="cm-icon-btn" type="button" aria-label="Settings" data-open-settings>${ICON.settings}</button></header>
<main class="cm-library">
  <input class="cm-search" type="search" placeholder="Search chats…" aria-label="Search chats" data-filter>
  <section class="cm-continue" hidden></section>
  ${
    titleVault
      ? `<form class="cm-index-unlock" data-index-unlock hidden action="javascript:void 0" onsubmit="event.preventDefault();this.dataset.pending=1">
    <div class="cm-add-text"><strong>Show chat titles</strong><span>Titles are encrypted too. Enter the password once; tick “remember” and they show automatically on this device.</span></div>
    <div class="cm-add-row"><input type="password" name="pw" required placeholder="Password" aria-label="Password" autocomplete="current-password"><button type="submit">Unlock</button></div>
    <label class="cm-remember"><input type="checkbox" name="remember" checked> Remember on this device</label>
    <p class="cm-lock-err" role="alert" hidden>Wrong password.</p>
  </form>
  <script type="application/json" id="cm-index-vault">${JSON.stringify(titleVault)}</script>`
      : ''
  }
  ${addBox(detectRepo(), locked)}
  <div class="cm-grid">${cards || '<p class="cm-muted">No chats yet. Run <code>npm run add -- &lt;share link&gt;</code>.</p>'}</div>
</main>`,
  });
}

/**
 * Only ship the icons the archived widgets can reference: every string literal
 * in widget code that names a lucide icon (covers dynamic `name: ok ? "check" : "x"`).
 */
async function iconSubsetPlugin(widgetCodes) {
  const lucide = await import('lucide');
  const aliases = { 'alert-circle': 'circle-alert', 'alert-triangle': 'triangle-alert', 'check-circle': 'circle-check' };
  const toKey = (n) => (aliases[n] ?? n).replace(/(^|[-_\s])([a-z\d])/gi, (_, _s, c) => c.toUpperCase());
  const keep = new Set(['Dot']);
  for (const code of widgetCodes) {
    for (const m of code.matchAll(/["'`]([a-z][a-z0-9-]{1,40})["'`]/g)) {
      const k = toKey(m[1]);
      if (Array.isArray(lucide[k])) keep.add(k);
    }
  }
  const real = path.join(ROOT, 'node_modules/lucide/dist/esm/lucide.js');
  return {
    plugin: {
      name: 'lucide-subset',
      setup(b) {
        b.onResolve({ filter: /^lucide$/ }, () => ({ path: 'lucide-subset', namespace: 'lucide-subset' }));
        b.onLoad({ filter: /.*/, namespace: 'lucide-subset' }, () => ({
          contents: `export { ${[...keep].join(', ')} } from ${JSON.stringify(real)};`,
          resolveDir: ROOT,
        }));
      },
    },
    count: keep.size,
  };
}

async function bundleClient(outDir, { minify = true, widgetCodes = [] } = {}) {
  const esbuild = await import('esbuild');
  const icons = await iconSubsetPlugin(widgetCodes);
  await esbuild.build({
    plugins: [icons.plugin],
    entryPoints: { app: path.join(ROOT, 'src/client/main.js') },
    bundle: true,
    format: 'esm',
    // KaTeX (most of the bundle) becomes a lazy chunk: widgets ship formulas pre-rendered.
    splitting: true,
    chunkNames: 'chunks/[name]-[hash]',
    minify,
    target: ['es2020'],
    outdir: path.join(outDir, 'assets'),
    metafile: true,
    legalComments: 'none',
    logLevel: 'warning',
  });
  const css = ['src/client/app.css', 'src/dil/theme.css', 'src/render/markdown.css', 'src/client/notes.css', 'src/client/study.css']
    .map((f) => path.join(ROOT, f))
    .filter((f) => fs.existsSync(f))
    .map((f) => fs.readFileSync(f, 'utf8'))
    .join('\n');
  const { code } = await esbuild.transform(css, { loader: 'css', minify });
  const assets = path.join(outDir, 'assets');
  const chunkDir = path.join(assets, 'chunks');
  assetVersion = hash([
    fs.readFileSync(path.join(assets, 'app.js')),
    code,
    ...(fs.existsSync(chunkDir) ? fs.readdirSync(chunkDir).sort() : []),
    fs.readFileSync(path.join(ROOT, 'src/client/sw.js')),
  ]).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 10);
  fs.writeFileSync(path.join(outDir, 'assets/app.css'), code);
  fs.writeFileSync(path.join(outDir, `assets/app.${assetVersion}.css`), code);
  fs.copyFileSync(path.join(outDir, 'assets/app.js'), path.join(outDir, `assets/app.${assetVersion}.js`));
  const katexDist = path.join(ROOT, 'node_modules/katex/dist');
  fs.mkdirSync(path.join(outDir, 'assets/katex/fonts'), { recursive: true });
  fs.copyFileSync(path.join(katexDist, 'katex.min.css'), path.join(outDir, 'assets/katex/katex.min.css'));
  for (const f of fs.readdirSync(path.join(katexDist, 'fonts'))) {
    if (f.endsWith('.woff2')) fs.copyFileSync(path.join(katexDist, 'fonts', f), path.join(outDir, 'assets/katex/fonts', f));
  }
}

/** Offline support: the site installs as an app and keeps visited chats readable without network. */
function writePwa(out, entries) {
  const icon =
    "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Crect width='24' height='24' rx='6' fill='%230d9488'/%3E%3Cpath d='M7 8h10M7 12h10M7 16h6' stroke='white' stroke-width='2' stroke-linecap='round'/%3E%3C/svg%3E";
  fs.writeFileSync(
    path.join(out, 'manifest.webmanifest'),
    JSON.stringify({
      name: 'Chat library',
      short_name: 'Chats',
      start_url: './index.html',
      scope: './',
      display: 'standalone',
      background_color: '#ffffff',
      theme_color: '#0d9488',
      icons: [{ src: icon, sizes: 'any', type: 'image/svg+xml', purpose: 'any' }],
      // Installed app (Android): ChatGPT → Share → Chats opens the library with the link filled in.
      share_target: { action: './index.html', method: 'GET', params: { title: 'share_title', text: 'share_text', url: 'share_url' } },
    })
  );
  // Cache version changes with every build so stale pages get replaced.
  const sw = fs.readFileSync(path.join(ROOT, 'src/client/sw.js'), 'utf8').replaceAll('__VERSION__', assetVersion);
  fs.writeFileSync(path.join(out, 'sw.js'), sw);
}

/**
 * @param {{out?: string, chatsDir?: string, password?: string, log?: Function, only?: string[]}} opts
 */
export async function buildSite({ out = 'site', chatsDir = 'chats', password = process.env.CHAT_MIRROR_PASSWORD || '', log = console.log } = {}) {
  const t0 = Date.now();
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(path.join(out, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(out, '.nojekyll'), '');

  const chats = listChats(chatsDir).map(({ file }) => {
    const chat = readChat(file);
    // Locked sites must not leak titles through URLs.
    return { slug: password ? `chat-${String(chat.id).slice(0, 8)}` : slugify(chat.title, chat.id), chat };
  });
  const widgetCodes = chats.flatMap(({ chat }) => chat.turns.flatMap((t) => t.blocks.filter((b) => b.type === 'dil').map((b) => b.code)));
  await bundleClient(out, { widgetCodes });

  const entries = [];
  for (const { slug, chat } of chats) {
    const t = Date.now();
    const page = renderChatPage(chat, { locked: !!password });
    const dir = path.join(out, 'c', slug);
    fs.mkdirSync(path.join(dir, 'w'), { recursive: true });
    fs.mkdirSync(path.join(dir, 't'), { recursive: true });
    // Each piece is its own file: the page shows the first answer without downloading
    // (or decrypting, or laying out) the other 20 answers and their widgets.
    const key = password && siteKey(password);
    // Content version of this chat: its chunk URLs carry `?v=`, so they are immutable for
    // the browser and the service worker (cached once, kept across deploys until the chat
    // itself changes). Keyed by the site key on locked sites: it reveals nothing.
    const frame = password ? JSON.stringify({ body: page.body, title: page.title }) : '';
    const v = hash([page.body, frame, ...Object.entries(page.answers).flat(), ...page.widgets.map((w) => JSON.stringify(w)), JSON.stringify(page.markdown), page.chatMd, JSON.stringify(page.cards)], key || undefined);
    const put = (name, ext, text) =>
      fs.writeFileSync(path.join(dir, `${name}.${password ? 'enc.json' : ext}`), password ? sealFile(text, key, `${slug}/${name}`) : text);
    for (const [n, answer] of Object.entries(page.answers)) put(`t/${n}`, n.endsWith('-rest') ? 'json' : 'html', answer);
    page.widgets.forEach((w, i) => put(`w/${i}`, 'json', JSON.stringify(w)));
    put('md', 'json', JSON.stringify(page.markdown));
    put('chat', 'md', page.chatMd);
    if (page.cards.length) put('cards', 'json', JSON.stringify(page.cards));
    // Start fetching the first answer while the app script loads.
    // (Object key order puts integer keys first, so sort: "2-rest" comes before "4".)
    const first = Object.keys(page.answers).sort((a, b) => parseInt(a) - parseInt(b))[0];
    const ext = password ? 'enc.json' : first?.endsWith('-rest') ? 'json' : 'html';
    const preload = [password && 'frame.enc.json', first && `t/${first}.${ext}`]
      .filter(Boolean)
      .map((u) => `<link rel="preload" href="${u}?v=${v}" as="fetch" crossorigin="anonymous">`)
      .join('\n');
    const meta = `<meta name="cm-build" content="${v}">`;
    let html;
    if (password) {
      put('frame', 'json', frame);
      html = layout({ title: 'Locked chat', rel: '../../', body: lockScreen({ ...KDF, slug }, chat.id), bodyClass: 'cm-locked', extraHead: preload, earlyHead: meta + earlyScript({ ...KDF, slug }, '../../') });
    } else {
      html = layout({ title: page.title, rel: '../../', body: page.body, description: `Archived conversation: ${page.title}`, extraHead: preload, earlyHead: meta });
    }
    fs.writeFileSync(path.join(dir, 'index.html'), html);
    for (const w of page.warnings) log(`  ! ${slug}: ${w}`);
    const firstUser = chat.turns.find((x) => x.role === 'user');
    entries.push({
      slug,
      v,
      id: chat.id,
      turns: chat.turns.length,
      title: password ? 'Locked chat' : chat.title,
      preview: password ? '' : firstLine(firstUser?.blocks.find((b) => b.type === 'markdown')?.text || '', 160),
      created: chat.created,
      updated: chat.updated,
      order: chat.order,
      model: password ? '' : chat.model,
      prompts: chat.turns.filter((x) => x.role === 'user').length,
      widgets: page.widgets.length,
      cards: page.cards.length,
      locked: !!password,
      secret: password
        ? { title: chat.title, preview: firstLine(firstUser?.blocks.find((b) => b.type === 'markdown')?.text || '', 160), model: chat.model }
        : null,
    });
    const gz = zlib.gzipSync(html).length;
    const largest = Math.max(...Object.values(page.answers).map((a) => a.length), 0);
    log(`  ✓ ${slug}  ${(html.length / 1e3).toFixed(1)} kB shell (${(gz / 1e3).toFixed(1)} kB gz), largest answer ${(largest / 1e6).toFixed(2)} MB, ${page.widgets.length} widgets, ${page.cards.length} flashcards, ${Date.now() - t} ms`);
  }
  // Locked sites: titles/previews travel encrypted and are revealed client-side with the password.
  let titleVault = null;
  if (password) {
    fs.writeFileSync(path.join(out, 'titles.enc.json'), sealFile(JSON.stringify(Object.fromEntries(entries.map((e) => [e.id, e.secret]))), siteKey(password), 'titles'));
    titleVault = { ...KDF, chunk: 'titles.enc.json', aad: 'titles' };
  }
  fs.writeFileSync(path.join(out, 'index.html'), indexPage(entries, { locked: !!password, titleVault }));
  // What is live: the library polls this after "Add chats" to know when a chat is published.
  fs.writeFileSync(path.join(out, 'build.json'), JSON.stringify({ at: Date.now(), chats: Object.fromEntries(entries.map((e) => [e.id, e.v])) }));
  writePwa(out, entries);
  log(`Built ${entries.length} chat(s) into ${out}/ in ${Date.now() - t0} ms`);
  return entries;
}
