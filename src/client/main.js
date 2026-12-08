// Client runtime for chat pages and the library index.
// - Pages arrive fully server-rendered; widgets become interactive lazily when
//   scrolled near (their program is fetched from w/<n>.json and rendered over
//   the identical server markup with Preact).
// - Widget state persists per device in localStorage (quiz answers, sliders…).
import { render } from 'preact';
import { buildDil } from '../dil/host.js';
import { primitives, setTexLoader, setTexRenderer } from '../dil/primitives.js';
import { site, chunk, setupTurns, ensureTurn, warmFirstAnswers, adoptWarm, isLoaded } from './turns.js';
import { rememberedKey, keepLegacyKey, storeKey, forgetKey, deriveKey, loadChunk, session } from './vault.js';
import { setupNotes } from './notes.js';
import { setupLibrarySearch, setupReview, setupFind } from './study.js';
import { setupSearch, setupProgress, setupOffline, setupHeadings, setupActions, setupSettings, setupShortcuts, setupLibrary, applyPrefs, precacheChat } from './features.js';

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
// Formulas a widget computes from live state (rare) need KaTeX; everything the build
// saw ships pre-rendered, so KaTeX is fetched only on first need.
setTexLoader(() => import('../render/tex-client.js').then((m) => setTexRenderer(m.texToHtml)));

const programs = new Map(); // widget id -> program promise (programs never change)
function loadProgram(el) {
  const wid = el.dataset.wid;
  if (!programs.has(wid)) {
    const p = chunk(`w/${wid}`, 'json').then(JSON.parse);
    p.catch(() => programs.delete(wid));
    programs.set(wid, p);
  }
  return programs.get(wid);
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
  const io = new IntersectionObserver(
    (entries) => {
      for (const en of entries) {
        if (en.isIntersecting) {
          io.unobserve(en.target);
          // Hydrating a big widget is a long task: do it when the main thread is idle,
          // after the answer around it has painted (a tap activates it at once).
          idle(() => activate(en.target, chatId));
        }
      }
    },
    { rootMargin: '600px 0px' }
  );
  // A widget whose answer is still arriving (head shown, rest loading) waits for cm:turn.
  // (Fetching its program early measured slower: it competes with the first paint.)
  const watch = (scope) => scope.querySelectorAll('.dl-root[data-w]').forEach((el) => !el.closest('.cm-answer[data-partial]') && io.observe(el));
  watch(root);
  main.addEventListener('cm:turn', (e) => watch(e.detail.turn));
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

const idle = (fn) => (window.requestIdleCallback ? requestIdleCallback(fn, { timeout: 1500 }) : setTimeout(fn, 50));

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
      if (turn && !isLoaded(turn) && turn.dataset.chunk && a.dataset.heading) {
        // Heading inside an answer that has not loaded yet: load it, then jump.
        e.preventDefault();
        ensureTurn(turn).then(() => a.click());
        return;
      }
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
    requestAnimationFrame(onScroll); // (reading scrollY now would force layout mid-boot)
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
// Format v2 (src/chunks.mjs): one site key, remembered as a non-extractable CryptoKey.
const TITLES_KEY = 'cm-titles:' + new URL('../', import.meta.url).pathname;

/**
 * A page from the previous build (an HTTP cache can hold pages for minutes after a
 * deploy) running with this build's app: fetch it again, once. True = stop here.
 */
function stalePage(kdf) {
  const MARK = 'cm-stale-reload';
  if (kdf.v === 2) {
    try {
      sessionStorage.removeItem(MARK);
    } catch {}
    return false;
  }
  let tried = false;
  try {
    tried = !!sessionStorage.getItem(MARK);
    sessionStorage.setItem(MARK, '1');
  } catch {}
  if (!tried) location.reload();
  else {
    // (An older lock screen shows its form at once: swap it for the notice.)
    const note = document.querySelector('[data-unlocking]') || document.querySelector('[data-unlock], [data-index-unlock]');
    if (note) {
      note.hidden = false;
      note.textContent = 'The site was just updated. Reload this page in a minute.';
    }
  }
  return true;
}

/** Unlock flow shared by the library and chat pages. `open(key)` throws on a wrong key. */
async function unlockWith(form, kdf, open) {
  const key = await rememberedKey(kdf);
  if (key) {
    try {
      await open(key);
      await keepLegacyKey(key);
      return;
    } catch {
      await forgetKey(kdf); // password changed since: ask again
    }
  }
  document.querySelector('[data-unlocking]')?.setAttribute('hidden', '');
  document.documentElement.classList.remove('cm-auto');
  if (!form) return;
  form.hidden = false;
  form.querySelector('input[name=pw]')?.focus();
  const submit = async () => {
    const btn = form.querySelector('button');
    btn.disabled = true;
    btn.textContent = 'Unlocking…';
    try {
      const pw = form.pw.value;
      const k = await deriveKey(pw, kdf);
      await open(k);
      session.password = pw;
      await storeKey(k, kdf, form.remember?.checked ?? true);
      form.hidden = true;
    } catch {
      form.querySelector('.cm-lock-err').hidden = false;
    }
    btn.disabled = false;
    btn.textContent = 'Unlock';
  };
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    submit();
  });
  // Submitted before this script loaded? (inline handler marked it) — run it now.
  if (form.dataset.pending && form.pw.value) submit();
}

/* Locked library: titles/previews are encrypted; reveal them with the site key. */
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
  // refresh "Continue reading" with the real title
  const cont = document.querySelector('.cm-continue-title');
  const href = document.querySelector('.cm-continue-card')?.getAttribute('href');
  const card = href && document.querySelector(`.cm-card[href="${href}"] .cm-card-title`);
  if (cont && card) cont.textContent = card.textContent;
  document.documentElement.classList.remove('cm-auto');
  document.dispatchEvent(new Event('cm:unlocked')); // library search + review can read chats now
}

async function setupIndexVault() {
  const vaultEl = document.getElementById('cm-index-vault');
  if (!vaultEl) return;
  const kdf = JSON.parse(vaultEl.textContent);
  if (stalePage(kdf)) return;
  site.locked = true;
  // The inline bootstrap already decrypted (and showed) the titles with the remembered key?
  const early = await window.__cmEarly;
  if (early?.map) {
    site.key = early.key;
    try {
      sessionStorage.setItem(TITLES_KEY, JSON.stringify(early.map));
    } catch {}
    revealTitles(early.map);
    return;
  }
  await unlockWith(document.querySelector('[data-index-unlock]'), kdf, async (key) => {
    const map = JSON.parse(await loadChunk(kdf.chunk, { key, aad: kdf.aad }));
    site.key = key;
    try {
      sessionStorage.setItem(TITLES_KEY, JSON.stringify(map)); // lets lock screens name their chat
    } catch {}
    revealTitles(map);
  });
}

async function setupLock() {
  // The inline bootstrap already opened the chat with the remembered key?
  const early = await window.__cmEarly;
  if (early?.warm) {
    Object.assign(site, { locked: true, slug: early.slug, key: early.key });
    boot(adoptWarm(early.warm));
    return true;
  }
  const form = document.querySelector('[data-unlock]');
  const vaultEl = document.getElementById('cm-vault');
  if (!form || !vaultEl) return false;
  const kdf = JSON.parse(vaultEl.textContent);
  if (stalePage(kdf)) return true;
  try {
    const known = JSON.parse(sessionStorage.getItem(TITLES_KEY) || '{}')[form.dataset.chatId];
    if (known) {
      form.querySelector('h1').textContent = known.title;
      document.title = known.title;
    }
  } catch {}
  Object.assign(site, { locked: true, slug: kdf.slug });
  await unlockWith(form, kdf, async (key) => {
    performance.mark('cm:key');
    site.key = key;
    const first = warmFirstAnswers(); // decrypt the first answer while the frame is decrypted
    let frame;
    try {
      frame = JSON.parse(await chunk('frame', 'json'));
    } catch (err) {
      site.key = null;
      throw err;
    }
    const { body, title } = frame;
    performance.mark('cm:frame');
    document.body.classList.remove('cm-locked');
    document.body.innerHTML = body;
    document.title = title;
    boot(first);
  });
  return true;
}

function boot(first = site.locked ? [] : warmFirstAnswers()) {
  setupTurns(first);
  setupWidgets();
  setupToc();
  setupFilter();
  setupSearch();
  setupSettings();
  setupLibrary();
  setupLibrarySearch();
  setupReview();
  const main = document.querySelector('[data-chat]');
  if (main) {
    const headings = setupHeadings(main.dataset.chat);
    setupActions();
    setupShortcuts(headings);
    setupNotes(main.dataset.chat);
    setupFind();
    // Prerendered on hover (speculation rules): the reader may never open it, so no
    // "resume" toast, reading progress or whole-chat download until it is shown.
    const shown = () => {
      setupProgress(main.dataset.chat);
      precacheChat();
    };
    if (document.prerendering) document.addEventListener('prerenderingchange', shown, { once: true });
    else shown();
  }
  performance.mark('cm:booted');
}

performance.mark('cm:app');
applyPrefs();
setupTheme();
setupCopy();
setupOffline();
setupLock().then((locked) => {
  if (!locked) setupIndexVault().finally(boot);
});
