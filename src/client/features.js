// Reader features layered on top of the server-rendered chat page.
import { site, chunk, ensureAll, ensureThrough, versioned } from './turns.js';
import { sealWithKey } from './vault.js';
const ls = {
  get(k, d) {
    try {
      const v = localStorage.getItem(k);
      return v == null ? d : JSON.parse(v);
    } catch {
      return d;
    }
  },
  set(k, v) {
    try {
      localStorage.setItem(k, JSON.stringify(v));
    } catch {}
  },
};

const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v);
  }
  for (const c of kids) n.append(c);
  return n;
};

function flash(target) {
  target.classList.remove('cm-flash');
  void target.offsetWidth;
  target.classList.add('cm-flash');
  setTimeout(() => target.classList.remove('cm-flash'), 1800);
}

/* ---------------- search palette ---------------- */
export function setupSearch() {
  const thread = document.querySelector('.cm-thread');
  if (!thread) return;
  let index = null;
  const build = () => {
    const items = [];
    const turns = [...document.querySelectorAll('.cm-turn')];
    const sel = 'h1,h2,h3,h4,.dl-title,p,li,td,th,.dl-text,.dl-caption,.dl-label,.md-user,.cm-bubble .md';
    for (const turn of turns) {
      const isUser = turn.classList.contains('cm-user');
      let section = '';
      for (const n of turn.querySelectorAll(sel)) {
        // skip containers whose text is covered by a more specific child
        if (n.querySelector(sel)) continue;
        if (n.closest('svg')) continue;
        const text = n.textContent.replace(/\s+/g, ' ').trim();
        if (text.length < 2) continue;
        const heading = /^H[1-4]$/.test(n.tagName) || n.classList.contains('dl-title');
        if (heading) section = text;
        items.push({ n, text, lower: text.toLowerCase(), heading, isUser, section });
      }
    }
    return items;
  };

  const backdrop = el('div', { class: 'cm-palette-backdrop', hidden: '' });
  const input = el('input', { class: 'cm-palette-input', type: 'search', placeholder: 'Search headings and text…', 'aria-label': 'Search this chat', autocomplete: 'off', spellcheck: 'false' });
  const list = el('ol', { class: 'cm-palette-list', role: 'listbox' });
  const hint = el('div', { class: 'cm-palette-hint' }, '↑↓ to move · Enter to jump · Esc to close');
  const box = el('div', { class: 'cm-palette', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Search' }, input, list, hint);
  backdrop.append(box);
  document.body.append(backdrop);

  let results = [];
  let active = 0;
  const highlight = (text, q) => {
    const frag = document.createDocumentFragment();
    if (!q) {
      frag.append(text);
      return frag;
    }
    const i = text.toLowerCase().indexOf(q);
    if (i < 0) {
      frag.append(text);
      return frag;
    }
    const start = Math.max(0, i - 60);
    frag.append((start ? '…' : '') + text.slice(start, i), el('mark', {}, text.slice(i, i + q.length)), text.slice(i + q.length, i + q.length + 120));
    return frag;
  };
  const renderList = () => {
    if (!index) return; // still loading answers; open() renders when ready
    const q = input.value.trim().toLowerCase();
    if (!q) {
      results = index.filter((x) => x.heading || x.isUser).slice(0, 80);
    } else {
      const terms = q.split(/\s+/);
      results = index
        .filter((x) => terms.every((t) => x.lower.includes(t)))
        .map((x) => ({ ...x, score: (x.heading ? 0 : 10) + (x.lower.startsWith(terms[0]) ? 0 : 2) + x.text.length / 500 }))
        .sort((a, b) => a.score - b.score)
        .slice(0, 60);
    }
    active = 0;
    list.replaceChildren(
      ...results.map((r, i) =>
        el(
          'li',
          { class: 'cm-palette-item' + (r.heading ? ' is-heading' : '') + (r.isUser ? ' is-user' : ''), role: 'option', 'data-i': i },
          el('span', { class: 'cm-palette-kind' }, r.isUser ? 'You' : r.heading ? '#' : '¶'),
          el('span', { class: 'cm-palette-text' }, highlight(r.text, q.split(/\s+/)[0])),
          r.section && !r.heading ? el('span', { class: 'cm-palette-section' }, r.section) : ''
        )
      )
    );
    if (!results.length) list.append(el('li', { class: 'cm-palette-empty' }, 'No matches in this chat'));
    if (q) {
      // Last entry: the same search across the whole library.
      results.push({ all: true, q: input.value.trim() });
      list.append(el('li', { class: 'cm-palette-item cm-palette-all', role: 'option', 'data-i': results.length - 1 }, el('span', { class: 'cm-palette-kind' }, '⌕'), el('span', { class: 'cm-palette-text' }, `Search all chats for “${input.value.trim()}”`)));
    }
    mark();
  };
  const mark = () => {
    list.querySelectorAll('.is-active').forEach((x) => x.classList.remove('is-active'));
    const cur = list.querySelector(`[data-i="${active}"]`);
    if (cur) {
      cur.classList.add('is-active');
      cur.scrollIntoView({ block: 'nearest' });
    }
  };
  const go = (i) => {
    const r = results[i];
    if (!r) return;
    if (r.all) {
      location.href = new URL(`../../index.html?q=${encodeURIComponent(r.q)}`, location.href).href;
      return;
    }
    close();
    r.n.scrollIntoView({ block: 'center' });
    flash(r.n);
  };
  thread.addEventListener('cm:turn', () => (index = null));
  const open = async () => {
    backdrop.hidden = false;
    document.body.classList.add('cm-noscroll');
    input.value = '';
    input.focus();
    if (!index && document.querySelector('.cm-answer:is([data-pending], [data-partial])')) {
      // Search covers the whole chat: bring in the answers not loaded yet.
      list.replaceChildren(el('li', { class: 'cm-palette-empty' }, 'Loading all answers…'));
      await ensureAll().catch(() => {});
    }
    if (!index) index = build();
    renderList();
  };
  const close = () => {
    backdrop.hidden = true;
    document.body.classList.remove('cm-noscroll');
  };
  input.addEventListener('input', renderList);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') {
      active = Math.min(results.length - 1, active + 1);
      mark();
      e.preventDefault();
    } else if (e.key === 'ArrowUp') {
      active = Math.max(0, active - 1);
      mark();
      e.preventDefault();
    } else if (e.key === 'Enter') {
      go(active);
    } else if (e.key === 'Escape') close();
  });
  list.addEventListener('click', (e) => {
    const li = e.target.closest('[data-i]');
    if (li) go(Number(li.dataset.i));
  });
  backdrop.addEventListener('mousedown', (e) => e.target === backdrop && close());
  document.addEventListener('click', (e) => e.target.closest('[data-open-search]') && open());
  document.addEventListener('keydown', (e) => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName) || document.activeElement?.isContentEditable;
    if ((e.key === 'k' && (e.metaKey || e.ctrlKey)) || (e.key === '/' && !typing)) {
      e.preventDefault();
      backdrop.hidden ? open() : close();
    }
  });
}

/* ---------------- reading progress + resume + read marks ---------------- */
export function setupProgress(chatId) {
  const bar = document.querySelector('.cm-progress span');
  const posKey = `cm-pos:${chatId}`;
  const readKey = `cm-read:${chatId}`;
  const read = new Set(ls.get(readKey, []));
  const tocLinks = new Map([...document.querySelectorAll('.cm-toc > ol > li > a')].map((a) => [a.getAttribute('href').slice(1), a]));
  const markRead = () => {
    for (const id of read) tocLinks.get(id)?.classList.add('is-read');
  };
  markRead();

  // Position is saved relative to the section heading above the viewport top:
  // pixel offsets alone drift because off-screen turns use estimated heights.
  let saveTimer = 0;
  const scheduleSave = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      const heads = slugMap();
      let anchor = null;
      for (const x of heads) {
        if (x.h.getBoundingClientRect().top <= 80) anchor = x;
        else break;
      }
      const pos = { y: Math.round(scrollY), h: document.documentElement.scrollHeight, t: Date.now() };
      if (anchor) {
        pos.section = anchor.id;
        pos.turn = anchor.h.closest('.cm-turn')?.id;
        pos.label = anchor.h.textContent.replace(/\s+/g, ' ').trim().slice(0, 80);
        pos.dy = Math.round(80 - anchor.h.getBoundingClientRect().top);
      }
      ls.set(posKey, pos);
    }, 400);
  };
  let ticking = false;
  const onScroll = () => {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(() => {
      ticking = false;
      const max = document.documentElement.scrollHeight - innerHeight;
      if (bar) bar.style.transform = `scaleX(${max > 0 ? Math.min(1, scrollY / max) : 0})`;
      scheduleSave();
      // a turn counts as read once its end has scrolled into view
      for (const t of document.querySelectorAll('.cm-turn')) {
        const b = t.getBoundingClientRect().bottom;
        // only when the end of the turn is actually on screen (not when jumped past)
        if (!read.has(t.id) && b < innerHeight && b > 0) {
          read.add(t.id);
          ls.set(readKey, [...read]);
          markRead();
        }
      }
    });
  };

  // Offer to resume where the reader left off (no auto-jump: it's disorienting).
  const saved = ls.get(posKey, null);
  if (saved && saved.y > 1500 && !location.hash) {
    const toast = el(
      'div',
      { class: 'cm-toast', role: 'status' },
      el('span', {}, saved.label ? `Continue at “${saved.label.length > 48 ? saved.label.slice(0, 47) + '…' : saved.label}”?` : 'Continue where you left off?'),
      el(
        'button',
        {
          type: 'button',
          onclick: async () => {
            const turn = saved.turn && document.getElementById(saved.turn);
            if (turn) await ensureThrough(turn).catch(() => {});
            else if (saved.section) await ensureAll().catch(() => {});
            const h = saved.section && findSection(saved.section);
            if (h) {
              h.scrollIntoView({ block: 'start' });
              // second pass after the target turn has been laid out for real
              requestAnimationFrame(() => {
                h.scrollIntoView({ block: 'start' });
                scrollBy(0, (saved.dy || 0) - 80);
              });
            } else {
              const ratio = saved.h ? document.documentElement.scrollHeight / saved.h : 1;
              scrollTo({ top: saved.y * ratio });
            }
            toast.remove();
          },
        },
        'Resume'
      ),
      el('button', { type: 'button', class: 'cm-toast-x', 'aria-label': 'Dismiss', onclick: () => toast.remove() }, '×')
    );
    document.body.append(toast);
    setTimeout(() => toast.classList.add('is-in'), 50);
    setTimeout(() => toast.remove(), 12000);
  }
  addEventListener('scroll', onScroll, { passive: true });
}

/* ---------------- offline ---------------- */
export function setupOffline() {
  if (!('serviceWorker' in navigator) || location.protocol === 'file:') return;
  const swUrl = new URL('../sw.js', import.meta.url);
  navigator.serviceWorker.register(swUrl, { scope: new URL('../', import.meta.url).pathname }).catch(() => {});
}

/** After a chat opens: pre-cache all of its chunks, so it all works offline after one visit. */
export function precacheChat() {
  if (!('serviceWorker' in navigator) || location.protocol === 'file:') return;
  const main = document.querySelector('[data-chat]');
  if (!main) return;
  const locked = site.locked;
  const names = [
    ...[...document.querySelectorAll('.cm-turn[data-chunk]')].map((t) => `${t.dataset.chunk}.${locked ? 'enc.json' : t.dataset.chunk.endsWith('-rest') ? 'json' : 'html'}`),
    ...Array.from({ length: Number(main.dataset.widgets) || 0 }, (_, i) => `w/${i}.${locked ? 'enc.json' : 'json'}`),
    locked ? 'md.enc.json' : 'md.json',
    locked ? 'chat.enc.json' : 'chat.md',
    ...(locked ? ['frame.enc.json'] : []),
  ];
  const urls = [location.href.split(/[?#]/)[0], ...names.map((n) => new URL(versioned(n), location.href).href)];
  const send = () => navigator.serviceWorker.controller?.postMessage({ type: 'precache', urls });
  // Wait a little: the answers being read come first on a slow link.
  const idle = (f) => setTimeout(() => (window.requestIdleCallback ? requestIdleCallback(f) : f()), 4000);
  navigator.serviceWorker.ready.then(() => idle(() => (navigator.serviceWorker.controller ? send() : navigator.serviceWorker.addEventListener('controllerchange', send, { once: true }))));
}

/* ======================================================================== */
/* shared in-memory data for locked (decrypted) pages                        */
export const memory = { markdown: null, chatMd: null };

async function getMarkdown() {
  if (memory.markdown) return memory.markdown;
  memory.markdown = JSON.parse(await chunk('md', 'json'));
  return memory.markdown;
}

function toast(msg, ms = 1800) {
  const t = el('div', { class: 'cm-toast is-in', role: 'status' }, el('span', {}, msg));
  document.body.append(t);
  setTimeout(() => t.remove(), ms);
}

function download(name, text, type = 'text/markdown') {
  const a = el('a', { href: URL.createObjectURL(new Blob([text], { type })), download: name });
  document.body.append(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
    a.remove();
  }, 500);
}

const slug = (s) =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 64) || 'section';

/* ---------------- heading anchors + bookmarks ---------------- */
// Widget DOM is owned by Preact (it re-diffs attributes on activation), so we
// never inject ids/children into headings. Sections are addressed by a slug of
// their text, resolved against the live DOM whenever needed.
const HEAD_SEL = '.cm-assistant .md h1, .cm-assistant .md h2, .cm-assistant .md h3, .cm-assistant .dl-title';
function liveHeadings() {
  return [...document.querySelectorAll(HEAD_SEL)].filter((h) => !h.closest('.dl-card') && h.textContent.trim().length > 2);
}
function slugMap() {
  const seen = new Map();
  return liveHeadings().map((h) => {
    const b = slug(h.textContent);
    const n = (seen.get(b) || 0) + 1;
    seen.set(b, n);
    return { h, id: n > 1 ? `${b}-${n}` : b };
  });
}
const findSection = (id) => slugMap().find((x) => x.id === id)?.h || null;
const sectionId = (h) => slugMap().find((x) => x.h === h)?.id || null;

export function setupHeadings(chatId) {
  const thread = document.querySelector('.cm-thread');
  if (!thread) return;
  const bmKey = `cm-bm:${chatId}`;
  let marks = ls.get(bmKey, []);
  const box = document.querySelector('.cm-bookmarks');
  const isMarked = (id) => marks.some((m) => m.id === id);
  const renderMarks = () => {
    if (!box) return;
    box.hidden = !marks.length;
    box.querySelector('ol').replaceChildren(
      ...marks.map((m) =>
        el('li', {}, el('a', { href: '#' + m.id, class: 'cm-bm-link', 'data-section': m.id }, m.text), el('button', { type: 'button', class: 'cm-bm-del', 'aria-label': 'Remove bookmark', 'data-unbm': m.id }, '×'))
      )
    );
  };
  const toggle = async (h) => {
    // Section ids count same-named headings from the top: load the answers above first.
    await ensureThrough(h.closest('.cm-turn')).catch(() => {});
    const id = sectionId(h);
    if (!id) return;
    if (isMarked(id)) marks = marks.filter((m) => m.id !== id);
    else marks.push({ id, text: h.textContent.replace(/\s+/g, ' ').trim().slice(0, 90), t: Date.now() });
    ls.set(bmKey, marks);
    renderMarks();
    tools.sync();
    return isMarked(id);
  };
  const goSection = (id, smooth) => {
    const h = findSection(id);
    if (!h) {
      // Section in an answer that has not loaded yet (numbering counts every answer).
      if (document.querySelector('.cm-answer:is([data-pending], [data-partial])')) ensureAll().then(() => findSection(id) && goSection(id, smooth));
      return false;
    }
    h.scrollIntoView({ block: 'start', behavior: smooth ? 'smooth' : 'auto' });
    history.replaceState(null, '', '#' + id);
    flash(h);
    return true;
  };

  // One floating toolbar that follows the hovered heading.
  const linkBtn = el('button', { type: 'button', class: 'cm-hbtn', 'aria-label': 'Copy link to this section', title: 'Copy link' }, '#');
  const bmBtn = el('button', { type: 'button', class: 'cm-hbtn cm-hbtn-bm', 'aria-label': 'Bookmark this section', title: 'Bookmark (b)' }, '★');
  const bar = el('div', { class: 'cm-htools', hidden: '' }, linkBtn, bmBtn);
  document.body.append(bar);
  let cur = null;
  const tools = {
    show(h) {
      cur = h;
      const r = h.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(h);
      const textRight = Math.min(r.right, range.getBoundingClientRect().right);
      bar.hidden = false;
      bar.style.top = `${scrollY + r.top + Math.min(r.height, 40) / 2 - 14}px`;
      bar.style.left = `${Math.min(scrollX + textRight + 6, scrollX + innerWidth - 70)}px`;
      tools.sync();
    },
    sync() {
      if (cur) bmBtn.classList.toggle('is-on', isMarked(sectionId(cur)));
    },
  };
  thread.addEventListener('mouseover', (e) => {
    const h = e.target.closest(HEAD_SEL);
    if (h && !h.closest('.dl-card')) tools.show(h);
  });
  thread.addEventListener('mouseleave', (e) => !bar.contains(e.relatedTarget) && (bar.hidden = true));
  bar.addEventListener('mouseleave', (e) => !thread.contains(e.relatedTarget) && (bar.hidden = true));
  // (Content loading above shifts the page by scroll anchoring: follow the heading if the
  // pointer is still on it, otherwise get out of the way.)
  // (:hover is stale during the scroll event, so look under the last pointer position.)
  const ptr = { x: -1, y: -1 };
  addEventListener('pointermove', (e) => Object.assign(ptr, { x: e.clientX, y: e.clientY }), { passive: true });
  addEventListener(
    'scroll',
    () => {
      if (bar.hidden || bar.matches(':hover')) return;
      const under = ptr.x >= 0 && document.elementFromPoint(ptr.x, ptr.y);
      if (cur && under && cur.contains(under)) tools.show(cur);
      else bar.hidden = true;
    },
    { passive: true }
  );
  linkBtn.addEventListener('click', async () => {
    if (cur) await ensureThrough(cur.closest('.cm-turn')).catch(() => {});
    const id = cur && sectionId(cur);
    if (!id) return;
    history.replaceState(null, '', '#' + id);
    navigator.clipboard?.writeText(location.href).then(() => toast('Link to section copied'));
  });
  bmBtn.addEventListener('click', async () => cur && toast((await toggle(cur)) ? 'Bookmarked' : 'Bookmark removed'));
  document.addEventListener('click', (e) => {
    const a = e.target.closest('[data-section]');
    if (a) {
      e.preventDefault();
      goSection(a.dataset.section, true);
      document.body.classList.remove('cm-toc-open');
      return;
    }
    const del = e.target.closest('[data-unbm]');
    if (del) {
      marks = marks.filter((m) => m.id !== del.dataset.unbm);
      ls.set(bmKey, marks);
      renderMarks();
    }
  });
  renderMarks();

  // Arriving with #section-slug (shared link): jump once fonts/layout settle.
  if (location.hash && !/^#t\d+$/.test(location.hash)) {
    const id = decodeURIComponent(location.hash.slice(1));
    requestAnimationFrame(() => goSection(id));
  }

  return {
    get headings() {
      return liveHeadings();
    },
    bookmarkCurrent() {
      const h = currentHeading(liveHeadings());
      if (h) toggle(h).then((on) => toast(on ? 'Bookmarked' : 'Bookmark removed'));
    },
  };
}

function currentHeading(heads) {
  let cur = null;
  for (const h of heads) {
    if (h.getBoundingClientRect().top < 120) cur = h;
    else break;
  }
  return cur || heads[0];
}

/* ---------------- per-answer actions ---------------- */
export function setupActions() {
  document.addEventListener('click', async (e) => {
    const b = e.target.closest('.cm-act');
    if (!b) return;
    const turn = b.closest('.cm-actions').dataset.turn;
    if (b.dataset.act === 'copy-md') {
      try {
        const md = (await getMarkdown())[turn] || '';
        await navigator.clipboard.writeText(md);
        toast('Answer copied as Markdown');
      } catch {
        toast('Copy failed');
      }
    } else if (b.dataset.act === 'reset') {
      if (!confirm('Reset all quiz answers, sliders and checklists in this answer?')) return;
      document.dispatchEvent(new CustomEvent('cm:reset', { detail: { turn } }));
      toast('Activities reset');
    }
  });
}

/* ---------------- reading settings ---------------- */
const SIZES = [0.9, 1, 1.1, 1.2, 1.35];
export function applyPrefs() {
  const p = ls.get('cm-prefs', {});
  const root = document.documentElement;
  root.style.setProperty('--cm-zoom', String(SIZES[p.size ?? 1] ?? 1));
  root.dataset.width = p.width || 'normal';
  root.dataset.focus = p.focus ? 'on' : 'off';
  root.dataset.font = p.font || 'sans';
}

export function setupSettings() {
  applyPrefs();
  const panel = el('div', { class: 'cm-settings', role: 'dialog', 'aria-label': 'Reading settings', hidden: '' });
  const row = (label, ...ctrls) => el('div', { class: 'cm-set-row' }, el('span', { class: 'cm-set-label' }, label), el('div', { class: 'cm-seg' }, ...ctrls));
  const segBtn = (key, value, text, aria) => el('button', { type: 'button', 'data-pref': key, 'data-val': JSON.stringify(value), 'aria-label': aria || text }, text);
  const isChat = !!document.querySelector('[data-chat]');
  panel.append(
    row('Text size', ...SIZES.map((_, i) => segBtn('size', i, ['A−', 'A', 'A+', 'A++', 'A+++'][i], `Text size ${i + 1}`))),
    row('Font', segBtn('font', 'sans', 'Sans'), segBtn('font', 'serif', 'Serif')),
    ...(isChat ? [row('Width', segBtn('width', 'normal', 'Normal'), segBtn('width', 'wide', 'Wide')), row('Focus mode', segBtn('focus', false, 'Off'), segBtn('focus', true, 'On'))] : []),
    el('hr'),
    ...(isChat
      ? [
          el('a', { class: 'cm-set-action', href: `../../index.html?review=${encodeURIComponent(document.querySelector('[data-chat]').dataset.chat)}` }, 'Review this chat’s cards  →'),
          el('button', { type: 'button', class: 'cm-set-action', 'data-do': 'md' }, 'Download chat as Markdown'),
          el('button', { type: 'button', class: 'cm-set-action', 'data-do': 'print' }, 'Print / save as PDF'),
        ]
      : []),
    el('button', { type: 'button', class: 'cm-set-action', 'data-do': 'export' }, 'Export my progress & notes'),
    el('label', { class: 'cm-set-action' }, 'Import progress & notes…', el('input', { type: 'file', accept: 'application/json', hidden: '', 'data-do': 'import' })),
    el('button', { type: 'button', class: 'cm-set-action', 'data-do': 'keys' }, 'Keyboard shortcuts  ?')
  );
  document.body.append(panel);
  const sync = () => {
    const p = ls.get('cm-prefs', {});
    const cur = { size: p.size ?? 1, font: p.font || 'sans', width: p.width || 'normal', focus: !!p.focus };
    panel.querySelectorAll('[data-pref]').forEach((b) => b.setAttribute('aria-pressed', String(JSON.stringify(cur[b.dataset.pref]) === b.dataset.val)));
  };
  const open = (anchor) => {
    panel.hidden = !panel.hidden;
    if (!panel.hidden) {
      sync();
      const r = anchor.getBoundingClientRect();
      panel.style.top = `${r.bottom + 8}px`;
      panel.style.right = `${Math.max(8, innerWidth - r.right)}px`;
    }
  };
  document.addEventListener('click', async (e) => {
    const opener = e.target.closest('[data-open-settings]');
    if (opener) return open(opener);
    if (!panel.hidden && !e.target.closest('.cm-settings')) panel.hidden = true;
    const pb = e.target.closest('[data-pref]');
    if (pb) {
      const p = ls.get('cm-prefs', {});
      p[pb.dataset.pref] = JSON.parse(pb.dataset.val);
      ls.set('cm-prefs', p);
      applyPrefs();
      sync();
      return;
    }
    const act = e.target.closest('button[data-do]');
    if (!act) return;
    const what = act.dataset.do;
    if (what === 'md') {
      const main = document.querySelector('[data-chat]');
      const text = memory.chatMd || (memory.chatMd = await chunk('chat', 'md'));
      download(`${slug(main.dataset.title || 'chat')}.md`, text);
    } else if (what === 'print') {
      panel.hidden = true;
      await ensureAll().catch(() => {});
      document.querySelectorAll('.cm-turn').forEach((t) => (t.style.contentVisibility = 'visible'));
      setTimeout(() => print(), 50);
    } else if (what === 'export') {
      const data = {};
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k.startsWith('cm') && !k.startsWith('cm-pw:')) data[k] = localStorage.getItem(k);
      }
      download(`chat-library-progress-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify({ app: 'chat-mirror', exported: Date.now(), data }, null, 1), 'application/json');
    } else if (what === 'keys') {
      panel.hidden = true;
      showHelp();
    }
  });
  panel.addEventListener('change', async (e) => {
    if (e.target.dataset.do !== 'import' || !e.target.files[0]) return;
    try {
      const json = JSON.parse(await e.target.files[0].text());
      let n = 0;
      for (const [k, v] of Object.entries(json.data || {})) {
        if (!k.startsWith('cm')) continue;
        // notes/bookmarks/read-sets: merge arrays by id when both sides exist
        const mine = localStorage.getItem(k);
        let next = v;
        try {
          const a = JSON.parse(mine);
          const b = JSON.parse(v);
          if (Array.isArray(a) && Array.isArray(b)) {
            const seen = new Map();
            for (const x of [...a, ...b]) seen.set(typeof x === 'object' && x ? x.id ?? JSON.stringify(x) : x, x);
            next = JSON.stringify([...seen.values()]);
          } else if (a && b && typeof a === 'object' && 't' in b && 't' in a && a.t > b.t) next = mine; // keep newer position
        } catch {}
        localStorage.setItem(k, next);
        n++;
      }
      toast(`Imported ${n} items — reloading`);
      setTimeout(() => location.reload(), 900);
    } catch {
      toast('Not a valid progress file');
    }
  });
}

/* ---------------- keyboard shortcuts ---------------- */
const KEYS = [
  ['/', 'Search this chat (also Ctrl/⌘ K)'],
  ['j / k', 'Next / previous section'],
  ['n / p', 'Next / previous prompt'],
  ['b', 'Bookmark current section'],
  ['h', 'Highlight selected text'],
  ['Shift N', 'Notes & highlights panel'],
  ['[', 'Toggle focus mode'],
  ['+ / −', 'Bigger / smaller text'],
  ['t', 'Toggle dark mode'],
  ['g', 'Back to top'],
  ['?', 'This help'],
];
function showHelp() {
  let d = document.querySelector('.cm-help');
  if (!d) {
    d = el(
      'div',
      { class: 'cm-palette-backdrop cm-help', hidden: '' },
      el('div', { class: 'cm-palette cm-help-box', role: 'dialog', 'aria-label': 'Keyboard shortcuts' }, el('h2', {}, 'Keyboard shortcuts'), el('dl', {}, ...KEYS.flatMap(([k, v]) => [el('dt', {}, ...k.split(' / ').flatMap((x, i) => (i ? [' / ', el('kbd', {}, x)] : [el('kbd', {}, x)]))), el('dd', {}, v)])))
    );
    d.addEventListener('mousedown', (e) => e.target === d && (d.hidden = true));
    document.body.append(d);
  }
  d.hidden = !d.hidden;
}

export function setupShortcuts(headingsApi) {
  const prompts = () => [...document.querySelectorAll('.cm-turn.cm-user')];
  const jump = (list, dir) => {
    const y = 100;
    const tops = list.map((n) => n.getBoundingClientRect().top);
    let idx = dir > 0 ? tops.findIndex((t) => t > y + 4) : tops.map((t, i) => [t, i]).filter(([t]) => t < y - 4).pop()?.[1];
    if (idx == null || idx < 0) return;
    list[idx].scrollIntoView({ block: 'start' });
  };
  document.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const a = document.activeElement;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(a?.tagName) || a?.isContentEditable) return;
    if (!document.querySelector('.cm-palette-backdrop:not([hidden])') || e.key === '?' || e.key === 'Escape') {
      const p = ls.get('cm-prefs', {});
      switch (e.key) {
        case 'j':
          return jump(headingsApi?.headings || [], 1);
        case 'k':
          return jump(headingsApi?.headings || [], -1);
        case 'n':
          return jump(prompts(), 1);
        case 'p':
          return jump(prompts(), -1);
        case 'b':
          return headingsApi?.bookmarkCurrent();
        case '[':
          p.focus = !p.focus;
          ls.set('cm-prefs', p);
          return applyPrefs();
        case '+':
        case '=':
          p.size = Math.min(SIZES.length - 1, (p.size ?? 1) + 1);
          ls.set('cm-prefs', p);
          return applyPrefs();
        case '-':
          p.size = Math.max(0, (p.size ?? 1) - 1);
          ls.set('cm-prefs', p);
          return applyPrefs();
        case 't':
          return document.querySelector('[data-toggle-theme]')?.click();
        case 'g':
          return scrollTo({ top: 0 });
        case '?':
          return showHelp();
        case 'Escape':
          document.querySelectorAll('.cm-help').forEach((d) => (d.hidden = true));
          document.querySelector('.cm-settings')?.setAttribute('hidden', '');
          return;
      }
    }
  });
}

/* ---------------- library: continue reading + progress ---------------- */
const ago = (t) => {
  const s = (Date.now() - t) / 1000;
  if (s < 90) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
};
// Locked sites live in public repos: never put a readable share link in a
// public issue. Encrypt it with the site password; the workflow decrypts it.
async function sealLink(link, pw) {
  const enc = new TextEncoder();
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const base = await crypto.subtle.importKey('raw', enc.encode(pw), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: 600000, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(link)));
  const b64 = (u) => btoa(String.fromCharCode(...u)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `cmlink1.${b64(salt)}.${b64(iv)}.${b64(ct)}`;
}

/** Chats on this library page: id -> content version. */
const liveVersions = () => Object.fromEntries([...document.querySelectorAll('.cm-card[data-chat-id]')].map((c) => [c.dataset.chatId, c.dataset.v || '']));

/**
 * After "Add chats": show that publishing is under way, and reload the library once the
 * new (or updated) chat is live — by polling this site's own build.json, nothing else.
 */
function watchPublish() {
  const pending = ls.get('cm-pending-add', null);
  const box = document.querySelector('[data-add]');
  if (!pending || !box) return;
  const LIMIT = 20 * 60e3;
  let note = document.querySelector('.cm-publishing');
  if (!note) {
    note = el('div', { class: 'cm-publishing', role: 'status' });
    box.after(note);
  }
  const what = pending.n > 1 ? `${pending.n} chats` : 'your chat';
  const changed = (live) => Object.entries(live).some(([id, v]) => pending.live[id] !== v);
  // Already on a page built after it was published?
  if (changed(liveVersions())) {
    ls.set('cm-pending-add', null);
    note.replaceChildren(el('span', {}, `✓ Published ${what}.`));
    setTimeout(() => note.remove(), 6000);
    return;
  }
  const tick = async () => {
    const age = Date.now() - pending.at;
    if (age > LIMIT) {
      ls.set('cm-pending-add', null);
      note.replaceChildren(el('span', {}, 'Still not published after 20 minutes. '), el('a', { href: `https://github.com/${box.dataset.repo}/issues`, target: '_blank', rel: 'noopener' }, 'Check the issue on GitHub'));
      return;
    }
    note.replaceChildren(el('span', { class: 'cm-spinner', 'aria-hidden': 'true' }), el('span', {}, `Publishing ${what}… usually 1–2 minutes after you submit the issue (${Math.round(age / 60e3)} min so far). This page updates by itself.`));
    try {
      const live = (await (await fetch('build.json', { cache: 'no-store' })).json()).chats || {};
      if (changed(live)) {
        ls.set('cm-pending-add', null);
        note.replaceChildren(el('span', {}, `✓ Published ${what} — loading…`));
        setTimeout(() => location.reload(), 800);
        return;
      }
    } catch {}
    setTimeout(tick, document.hidden ? 30000 : 12000);
  };
  tick();
}

const SHARE_RE = /https?:\/\/(?:chatgpt\.com|chat\.openai\.com)\/share\/(?:e\/)?[0-9a-f-]{36}/gi;

function setupAddBox() {
  const form = document.querySelector('[data-add]');
  if (!form) return;
  // Arrived through the installed app's share sheet: fill the box in, one tap to submit.
  const params = new URLSearchParams(location.search);
  const shared = ['share_url', 'share_text', 'share_title'].map((k) => params.get(k) || '').join(' ');
  if (shared.trim()) {
    history.replaceState(null, '', location.pathname);
    const links = [...new Set(shared.match(SHARE_RE) || [])];
    if (links.length) {
      form.link.value = links.join(' ');
      form.scrollIntoView({ block: 'center' });
      form.querySelector('button[type=submit]')?.focus();
      toast(`Tap Add to publish ${links.length > 1 ? `${links.length} chats` : 'this chat'}`, 4000);
    } else toast('No ChatGPT share link in what was shared', 4000);
  }
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const links = [...new Set(form.link.value.match(SHARE_RE) || [])];
    if (!links.length) {
      toast('That does not look like a share link (…/share/<id>)');
      return;
    }
    let body = links.join('\n');
    if (form.hasAttribute('data-locked')) {
      // Sealed with the remembered site key (no password prompt); else ask for the password.
      if (site.key) body = (await Promise.all(links.map((l) => sealWithKey(l, site.key)))).join('\n');
      else {
        const pw = prompt('Site password (used to encrypt the links before they go into a public GitHub issue):');
        if (!pw) return;
        body = (await Promise.all(links.map((l) => sealLink(l, pw)))).join('\n');
      }
    }
    const title = links.length > 1 ? `Add ${links.length} chats` : 'Add chat';
    // Open synchronously-ish: some browsers block popups after await, so fall back to same tab.
    const url = `https://github.com/${form.dataset.repo}/issues/new?title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`;
    ls.set('cm-pending-add', { at: Date.now(), n: links.length, live: liveVersions() });
    if (!window.open(url, '_blank', 'noopener')) location.href = url;
    form.reset();
    watchPublish();
    toast(`Submit the issue on GitHub — ${links.length > 1 ? 'the chats appear' : 'the chat appears'} here in a minute or two`);
  });
}

export function setupLibrary() {
  setupAddBox();
  watchPublish();
  const cards = [...document.querySelectorAll('.cm-card[data-chat-id]')];
  if (!cards.length) return;
  const info = cards.map((c) => {
    const id = c.dataset.chatId;
    const pos = ls.get(`cm-pos:${id}`, null);
    const read = ls.get(`cm-read:${id}`, []).length;
    const pct = Math.min(100, Math.round((read / Math.max(1, Number(c.dataset.turns))) * 100));
    const notes = ls.get(`cm-notes:${id}`, []);
    return { c, id, t: pos?.t || 0, pct, notes: Array.isArray(notes) ? notes.length : 0 };
  });
  for (const i of info) {
    if (!i.t) continue;
    const bar = i.c.querySelector('.cm-card-progress');
    bar.hidden = false;
    bar.querySelector('span').style.width = i.pct + '%';
    bar.title = `${i.pct}% read`;
    const meta = i.c.querySelector('.cm-meta');
    meta.append(` · read ${ago(i.t)}`, i.notes ? ` · ${i.notes} note${i.notes > 1 ? 's' : ''}` : '');
  }
  const recent = info.filter((i) => i.t).sort((a, b) => b.t - a.t)[0];
  const box = document.querySelector('.cm-continue');
  if (recent && box) {
    box.hidden = false;
    box.append(
      el(
        'a',
        { class: 'cm-continue-card', href: recent.c.getAttribute('href') },
        el('span', { class: 'cm-continue-k' }, 'Continue reading'),
        el('span', { class: 'cm-continue-title' }, recent.c.querySelector('.cm-card-title').textContent),
        el('span', { class: 'cm-continue-meta' }, `${recent.pct}% read · ${ago(recent.t)}`),
        el('span', { class: 'cm-card-progress' }, el('span', { style: `width:${recent.pct}%` }))
      )
    );
  }
}
