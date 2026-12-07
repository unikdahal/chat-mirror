// Client runtime for chat pages and the library index.
// - Pages arrive fully server-rendered; widgets become interactive lazily when
//   scrolled near (their program is fetched from w/<n>.json and rendered over
//   the identical server markup with Preact).
// - Widget state persists per device in localStorage (quiz answers, sliders…).
import { render } from 'preact';
import { buildDil } from '../dil/host.js';
import { primitives } from '../dil/primitives.js';
import { setupNotes } from './notes.js';
import { setupSearch, setupProgress, setupOffline, setupHeadings, setupActions, setupSettings, setupShortcuts, setupLibrary, applyPrefs, memory } from './features.js';

const store = {
  get(k) {
    try {
      const v = localStorage.getItem(k);
      return v == null ? undefined : JSON.parse(v);
    } catch {
      return undefined;
    }
  },
  set(k, v) {
    try {
      localStorage.setItem(k, JSON.stringify(v));
    } catch {}
  },
  del(k) {
    try {
      localStorage.removeItem(k);
    } catch {}
  },
};

/* ---------- theme ---------- */
function setupTheme() {
  document.addEventListener('click', (e) => {
    if (!e.target.closest('[data-toggle-theme]')) return;
    const root = document.documentElement;
    const dark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
    root.dataset.theme = dark ? 'light' : 'dark';
    try {
      localStorage.setItem('cm-theme', root.dataset.theme);
    } catch {}
  });
}

/* ---------- copy buttons (markdown + widget code blocks) ---------- */
function setupCopy() {
  document.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-copy]');
    if (!btn) return;
    const box = btn.closest('.md-code, .dl-codeblock, [data-codeblock]');
    const code = box && box.querySelector('pre code, pre');
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code.innerText);
      const old = btn.textContent;
      btn.textContent = 'Copied';
      setTimeout(() => (btn.textContent = old), 1200);
    } catch {}
  });
}

/* ---------- lazy widget activation ---------- */
const memoryPrograms = new Map(); // filled when a locked page is decrypted

async function loadProgram(el) {
  const id = Number(el.dataset.wid);
  if (memoryPrograms.has(id)) return memoryPrograms.get(id);
  const res = await fetch(el.dataset.w);
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${el.dataset.w}`);
  return res.json();
}

/* ---------- GenUI: ChatGPT widget actions, mapped onto the archive ---------- */
const squash = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

function flash(message) {
  let el = document.querySelector('.cm-flash');
  if (!el) {
    el = document.createElement('div');
    el.className = 'cm-flash';
    el.setAttribute('role', 'status');
    document.body.append(el);
  }
  el.textContent = message;
  el.classList.add('is-on');
  clearTimeout(flash.t);
  flash.t = setTimeout(() => el.classList.remove('is-on'), 3200);
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(String(text ?? ''));
    return true;
  } catch {
    return false;
  }
}

/** The later prompt in this chat that a "Start Session N" button would have sent, if any. */
function findPromptTurn(prompt) {
  const want = squash(prompt);
  if (!want) return null;
  const head = want.slice(0, 80);
  let best = null;
  let bestScore = 0;
  for (const turn of document.querySelectorAll('.cm-turn.cm-user')) {
    const have = squash(turn.querySelector('.cm-bubble')?.textContent);
    if (!have) continue;
    if (have === want || have.startsWith(head) || want.startsWith(have.slice(0, 80))) return turn;
    // Token overlap for lightly edited prompts.
    const a = new Set(want.split(' '));
    const b = have.split(' ');
    const score = b.filter((w) => a.has(w)).length / Math.max(a.size, b.length);
    if (score > bestScore) [best, bestScore] = [turn, score];
  }
  return bestScore >= 0.8 ? best : null;
}

const genui = {
  issueNewTurn(prompt) {
    const turn = findPromptTurn(prompt);
    if (turn) {
      history.pushState(null, '', `#${turn.id}`);
      turn.scrollIntoView({ block: 'start' });
      flash('Jumped to this session in the archive');
      return;
    }
    copyText(prompt).then((ok) => flash(ok ? 'Prompt copied — paste it into ChatGPT to continue' : 'This would start a new ChatGPT message (not available in the mirror)'));
  },
  copy(text) {
    copyText(text).then((ok) => flash(ok ? 'Copied' : 'Copy failed'));
  },
};

const serverHtml = new WeakMap(); // pristine SSR markup, for "Reset activities"

function activate(el, chatId) {
  if (el.dataset.live) return;
  el.dataset.live = 'pending';
  if (!serverHtml.has(el)) serverHtml.set(el, el.innerHTML);
  loadProgram(el)
    .then((program) => {
      const prefix = `cm:${chatId}:${el.dataset.wid}:`;
      const persist = { get: (k) => store.get(prefix + k), set: (k, v) => store.set(prefix + k, v) };
      // render() over existing children reuses the server DOM and diffs props,
      // so restored state (persisted answers) shows correctly without flashing.
      render(buildDil(program, primitives, { persist, genui }), el);
      el.dataset.live = 'on';
    })
    .catch((err) => {
      el.dataset.live = 'error';
      console.warn('[chat-mirror] widget failed to activate', el.dataset.wid, err);
    });
}

function setupWidgets(root = document) {
  const main = root.querySelector('[data-chat]');
  if (!main) return;
  const chatId = main.dataset.chat;
  const els = [...root.querySelectorAll('.dl-root[data-w]')];
  if (!('IntersectionObserver' in window)) return els.forEach((el) => activate(el, chatId));
  const io = new IntersectionObserver(
    (entries) => {
      for (const en of entries) {
        if (en.isIntersecting) {
          io.unobserve(en.target);
          activate(en.target, chatId);
        }
      }
    },
    { rootMargin: '800px 0px' }
  );
  els.forEach((el) => io.observe(el));
  document.addEventListener('cm:reset', (e) => {
    const turn = document.getElementById(e.detail.turn);
    if (!turn) return;
    for (const el of turn.querySelectorAll('.dl-root[data-w]')) {
      const prefix = `cm:${chatId}:${el.dataset.wid}:`;
      try {
        for (const k of Object.keys(localStorage)) if (k.startsWith(prefix)) localStorage.removeItem(k);
      } catch {}
      if (el.dataset.live === 'on') {
        render(null, el);
        el.innerHTML = serverHtml.get(el) || '';
        delete el.dataset.live;
        activate(el, chatId);
      }
    }
  });
  // Any interaction attempt on a not-yet-live widget activates it immediately.
  main.addEventListener(
    'pointerdown',
    (e) => {
      const el = e.target.closest('.dl-root[data-w]');
      if (el && !el.dataset.live) activate(el, chatId);
    },
    true
  );
}

/* ---------- contents sidebar ---------- */
function setupToc() {
  const toc = document.querySelector('.cm-toc');
  if (!toc) return;
  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-toggle-toc]')) {
      document.body.classList.toggle('cm-toc-open');
      return;
    }
    const a = e.target.closest('.cm-toc a');
    if (a) {
      const turn = document.querySelector(a.getAttribute('href'));
      let target = turn;
      const heading = a.dataset.heading;
      if (turn && heading) {
        const want = heading.replace(/\s+/g, ' ').trim();
        const cands = turn.querySelectorAll('h1,h2,h3,.dl-title,[class*="dl-title"]');
        for (const c of cands) {
          if (c.textContent.replace(/\s+/g, ' ').trim() === want) {
            target = c;
            break;
          }
        }
      }
      if (target) {
        e.preventDefault();
        target.scrollIntoView({ block: 'start' });
        history.replaceState(null, '', a.getAttribute('href'));
      }
      document.body.classList.remove('cm-toc-open');
    } else if (document.body.classList.contains('cm-toc-open') && !e.target.closest('.cm-toc')) {
      document.body.classList.remove('cm-toc-open');
    }
  });
  // Scroll spy on turns.
  const links = new Map([...toc.querySelectorAll(':scope > ol > li > a')].map((a) => [a.getAttribute('href').slice(1), a]));
  const io = new IntersectionObserver(
    (entries) => {
      for (const en of entries) {
        if (!en.isIntersecting) continue;
        const a = links.get(en.target.id);
        if (!a) continue;
        toc.querySelectorAll('a.is-active').forEach((x) => x.classList.remove('is-active'));
        a.classList.add('is-active');
      }
    },
    { rootMargin: '-20% 0px -70% 0px' }
  );
  document.querySelectorAll('.cm-turn').forEach((t) => io.observe(t));

  const top = document.querySelector('[data-totop]');
  if (top) {
    top.addEventListener('click', () => scrollTo({ top: 0 }));
    const onScroll = () => top.classList.toggle('is-visible', scrollY > 1200);
    addEventListener('scroll', onScroll, { passive: true });
    onScroll();
  }
}

/* ---------- library filter ---------- */
function setupFilter() {
  const input = document.querySelector('[data-filter]');
  if (!input) return;
  input.addEventListener('input', () => {
    const q = input.value.trim().toLowerCase();
    document.querySelectorAll('[data-search]').forEach((c) => {
      c.hidden = q && !c.dataset.search.includes(q);
    });
  });
}

/* ---------- locked pages ---------- */
const b64d = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function decryptVault(vault, password) {
  const { subtle } = crypto;
  const base = await subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  const key = await subtle.deriveKey(
    { name: 'PBKDF2', salt: b64d(vault.salt), iterations: vault.iter, hash: 'SHA-256' },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt']
  );
  const gz = await subtle.decrypt({ name: 'AES-GCM', iv: b64d(vault.iv) }, key, b64d(vault.ct));
  const stream = new Blob([gz]).stream().pipeThrough(new DecompressionStream('gzip'));
  return JSON.parse(await new Response(stream).text());
}

const PW_KEY = 'cm-pw:' + new URL('../', import.meta.url).pathname; // whole site
const TITLES_KEY = 'cm-titles:' + new URL('../', import.meta.url).pathname;

/* Locked library: titles/previews are encrypted; reveal them with the site password. */
function revealTitles(map) {
  for (const card of document.querySelectorAll('.cm-card[data-chat-id]')) {
    const t = map[card.dataset.chatId];
    if (!t) continue;
    card.querySelector('.cm-card-title').textContent = t.title;
    const pv = card.querySelector('.cm-card-preview');
    if (pv) pv.textContent = t.preview || '';
    card.dataset.search = `${t.title} ${t.preview || ''}`.toLowerCase();
    const lock = card.querySelector('.cm-lock');
    if (lock) lock.textContent = 'encrypted';
  }
  document.querySelector('[data-filter]')?.dispatchEvent(new Event('input'));
}

async function setupIndexVault() {
  const vaultEl = document.getElementById('cm-index-vault');
  if (!vaultEl) return;
  const vault = JSON.parse(vaultEl.textContent);
  const form = document.querySelector('[data-index-unlock]');
  const open = async (pw, remember) => {
    const map = await decryptVault(vault, pw);
    if (remember) store.set(PW_KEY, pw);
    try {
      sessionStorage.setItem(TITLES_KEY, JSON.stringify(map)); // lets lock screens name their chat
    } catch {}
    revealTitles(map);
    if (form) form.hidden = true;
  };
  const saved = store.get(PW_KEY);
  if (saved) {
    try {
      await open(saved, false);
    } catch {
      store.del(PW_KEY);
    }
  }
  if (!form) return;
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('button');
    btn.disabled = true;
    btn.textContent = 'Unlocking…';
    try {
      await open(form.pw.value, form.remember.checked);
      // refresh "Continue reading" etc. with real titles
      const cont = document.querySelector('.cm-continue-title');
      if (cont) {
        const card = document.querySelector(`.cm-card[href="${document.querySelector('.cm-continue-card')?.getAttribute('href')}"] .cm-card-title`);
        if (card) cont.textContent = card.textContent;
      }
    } catch {
      form.querySelector('.cm-lock-err').hidden = false;
    }
    btn.disabled = false;
    btn.textContent = 'Unlock';
  });
  if (form.dataset.pending && form.pw.value) form.requestSubmit();
}

function setupLock() {
  const form = document.querySelector('[data-unlock]');
  const vaultEl = document.getElementById('cm-vault');
  if (!form || !vaultEl) return false;
  const vault = JSON.parse(vaultEl.textContent);
  try {
    const known = JSON.parse(sessionStorage.getItem(TITLES_KEY) || '{}')[form.dataset.chatId];
    if (known) {
      form.querySelector('h1').textContent = known.title;
      document.title = known.title;
    }
  } catch {}
  const open = async (pw, remember) => {
    const { body, widgets, markdown, chatMd } = await decryptVault(vault, pw);
    if (remember) store.set(PW_KEY, pw);
    widgets.forEach((w, i) => memoryPrograms.set(i, w));
    memory.markdown = markdown || null;
    memory.chatMd = chatMd || null;
    document.body.classList.remove('cm-locked');
    document.body.innerHTML = body;
    const title = document.querySelector('.cm-top-title h1');
    if (title) document.title = title.textContent;
    boot();
  };
  const saved = store.get(PW_KEY);
  if (saved) open(saved, false).catch(() => store.del(PW_KEY));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('button');
    btn.disabled = true;
    btn.textContent = 'Unlocking…';
    try {
      await open(form.pw.value, form.remember.checked);
    } catch {
      form.querySelector('.cm-lock-err').hidden = false;
      btn.disabled = false;
      btn.textContent = 'Unlock';
    }
  });
  // Submitted before this script loaded? (inline handler marked it) — run it now.
  if (form.dataset.pending && form.pw.value) form.requestSubmit();
  return true;
}

function boot() {
  setupWidgets();
  setupToc();
  setupFilter();
  setupSearch();
  setupSettings();
  setupLibrary();
  const main = document.querySelector('[data-chat]');
  if (main) {
    setupProgress(main.dataset.chat);
    const headings = setupHeadings(main.dataset.chat);
    setupActions();
    setupShortcuts(headings);
    setupNotes(main.dataset.chat);
  }
}

applyPrefs();
setupTheme();
setupCopy();
setupOffline();
if (!setupLock()) setupIndexVault().finally(boot);
