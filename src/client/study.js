// Library-wide study tools:
// - search inside every chat from the library (plain and locked sites), results open the
//   chat at the matching passage (`?find=<text>#t<n>`, see setupFind)
// - a spaced-repetition review deck built from your highlights and notes in all chats
//   (scheduling lives in localStorage `cm-srs`, so Export/Import in Settings carries it)
import { site, ensureTurn, versioned } from './turns.js';
import { loadChunk } from './vault.js';

const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids) if (c != null && c !== false) n.append(c);
  return n;
};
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

/** Library cards → { chatId: { title, base (c/<slug>/), slug } }; titles read lazily (locked sites reveal them late). */
function chats() {
  const out = new Map();
  for (const card of document.querySelectorAll('.cm-card[data-chat-id]')) {
    const base = card.getAttribute('href').replace(/index\.html$/, '');
    out.set(card.dataset.chatId, {
      card,
      base,
      slug: base.split('/').filter(Boolean).pop(),
      v: card.dataset.v || '',
      get title() {
        return card.querySelector('.cm-card-title')?.textContent.trim() || 'Chat';
      },
    });
  }
  return out;
}

const keyboard = () => globalThis.matchMedia?.('(hover: hover) and (pointer: fine)').matches;

const chatLink = (base, turn, find) => `${base}index.html${find ? `?find=${encodeURIComponent(find.slice(0, 80))}` : ''}${turn ? `#${turn}` : ''}`;

/* ====================================================================== */
/* search inside every chat                                               */

/** Markdown → searchable paragraphs with the heading they sit under. */
export function paragraphs(md) {
  const out = [];
  let section = '';
  let fence = null;
  let buf = [];
  const flush = () => {
    const text = buf
      .join(' ')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/[*_`>|]+/g, ' ')
      .replace(/\$\$?/g, ' ')
      .replace(/\\([\\`*_{}[\]()#+\-.!|])/g, '$1')
      .replace(/\s+/g, ' ')
      .trim();
    if (text.length > 1) out.push({ section, text, lower: text.toLowerCase() });
    buf = [];
  };
  for (const line of String(md || '').split('\n')) {
    const f = line.match(/^\s*(`{3,}|~{3,})/);
    if (f) {
      if (!fence) {
        flush();
        fence = f[1][0];
      } else if (f[1][0] === fence) {
        fence = null;
        flush();
      }
      continue;
    }
    const h = !fence && line.match(/^(#{1,4})\s+(.+?)\s*#*\s*$/);
    if (h) {
      flush();
      section = h[2].replace(/[*_`]/g, '').trim();
      out.push({ section, text: section, lower: section.toLowerCase(), heading: true });
      continue;
    }
    if (!fence && !line.trim()) flush();
    else if (!/^\s*(\|?\s*:?-{3,}|-{3,}\s*$)/.test(line)) buf.push(line);
    if (buf.length > 12) flush(); // long lists / code: keep hits close to the text
  }
  flush();
  return out;
}

/** Hits for `q` in a corpus [{chatId, turns:[{turn, paras}]}]: every term must appear. */
export function searchCorpus(corpus, q, limit = 80) {
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return [];
  const phrase = terms.join(' ');
  const hits = [];
  for (const chat of corpus) {
    for (const { turn, paras } of chat.turns) {
      for (const p of paras) {
        if (!terms.every((t) => p.lower.includes(t))) continue;
        const score = (p.heading ? 0 : 4) + (p.lower.includes(phrase) ? 0 : 3) + Math.min(3, p.text.length / 400);
        hits.push({ chatId: chat.chatId, turn, section: p.section, text: p.text, heading: !!p.heading, score });
      }
    }
  }
  return hits.sort((a, b) => a.score - b.score).slice(0, limit);
}

function snippet(text, q) {
  const lower = text.toLowerCase();
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  const at = Math.max(0, lower.indexOf(terms.join(' ')) >= 0 ? lower.indexOf(terms.join(' ')) : lower.indexOf(terms[0]));
  const start = Math.max(0, at - 70);
  const piece = (start ? '…' : '') + text.slice(start, start + 220) + (start + 220 < text.length ? '…' : '');
  // mark every term
  const frag = document.createDocumentFragment();
  const re = new RegExp(terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'gi');
  let last = 0;
  for (const m of piece.matchAll(re)) {
    frag.append(piece.slice(last, m.index), el('mark', {}, m[0]));
    last = m.index + m[0].length;
  }
  frag.append(piece.slice(last));
  return frag;
}

export function setupLibrarySearch() {
  const input = document.querySelector('[data-filter]');
  const list = chats();
  if (!input || !list.size) return;
  input.placeholder = `Search titles and inside every chat…${keyboard() ? '  ( / )' : ''}`;
  const box = el('section', { class: 'cm-hits', hidden: true, 'aria-live': 'polite', 'aria-label': 'Matches inside chats' });
  input.after(box);

  let corpus = null; // promise of [{chatId, turns}]
  const load = () => {
    if (corpus) return corpus;
    if (site.locked && !site.key) return null; // titles still locked: nothing to search yet
    corpus = Promise.all(
      [...list].map(async ([chatId, c]) => {
        try {
          const text = await loadChunk(versioned(`${c.base}md.${site.locked ? 'enc.json' : 'json'}`, c.v), { key: site.key, aad: `${c.slug}/md` });
          const md = JSON.parse(text);
          return { chatId, turns: Object.entries(md).map(([turn, m]) => ({ turn, paras: paragraphs(m) })) };
        } catch {
          return null; // offline and not cached yet, or a chat from an older build
        }
      })
    ).then((all) => all.filter(Boolean));
    corpus.then((all) => {
      if (all.length < list.size) corpus = null; // try the missing ones again next time
    });
    return corpus;
  };

  let seq = 0;
  const run = async () => {
    const q = input.value.trim();
    const mine = ++seq;
    if (q.length < 2) {
      box.hidden = true;
      return;
    }
    const pending = load();
    if (!pending) {
      box.hidden = false;
      box.replaceChildren(el('p', { class: 'cm-muted' }, 'Unlock the library to search inside chats.'));
      return;
    }
    if (!box.childElementCount || box.hidden) {
      box.hidden = false;
      box.replaceChildren(el('p', { class: 'cm-muted' }, 'Searching every chat…'));
    }
    const all = await pending;
    if (mine !== seq) return;
    const hits = searchCorpus(all, q);
    box.hidden = false;
    if (!hits.length) {
      box.replaceChildren(el('p', { class: 'cm-muted' }, `No matches inside chats for “${q}”.`));
      return;
    }
    const byChat = new Map();
    for (const h of hits) (byChat.get(h.chatId) || byChat.set(h.chatId, []).get(h.chatId)).push(h);
    const PER = 4;
    box.replaceChildren(
      el('div', { class: 'cm-hits-head' }, `${hits.length}${hits.length === 80 ? '+' : ''} match${hits.length === 1 ? '' : 'es'} in ${byChat.size} chat${byChat.size === 1 ? '' : 's'}`),
      ...[...byChat].map(([chatId, hs]) => {
        const c = list.get(chatId);
        const group = el('div', { class: 'cm-hits-chat' }, el('div', { class: 'cm-hits-title' }, c.title));
        const items = hs.map((h) =>
          el(
            'a',
            { class: 'cm-hit' + (h.heading ? ' is-heading' : ''), href: chatLink(c.base, h.turn, h.heading ? h.text : q) },
            h.section && !h.heading ? el('span', { class: 'cm-hit-section' }, h.section) : null,
            el('span', { class: 'cm-hit-text' }, snippet(h.text, q))
          )
        );
        group.append(...items.slice(0, PER));
        if (items.length > PER) {
          const more = el('button', { type: 'button', class: 'cm-hits-more' }, `${items.length - PER} more in this chat`);
          more.addEventListener('click', () => more.replaceWith(...items.slice(PER)));
          group.append(more);
        }
        return group;
      })
    );
  };
  // Arrived from a chat's search ("Search all chats for …"): run it here.
  const asked = new URLSearchParams(location.search).get('q');
  if (asked) {
    history.replaceState(null, '', location.pathname + location.hash);
    input.value = asked;
    input.dispatchEvent(new Event('input')); // title filter
    run();
  }
  let timer = 0;
  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(run, 120);
  });
  // Warm the corpus as soon as the reader shows intent to search.
  input.addEventListener('focus', () => load(), { once: true });
  document.addEventListener('keydown', (e) => {
    const a = document.activeElement;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(a?.tagName) || a?.isContentEditable) return;
    if (e.key === '/' || (e.key === 'k' && (e.metaKey || e.ctrlKey))) {
      e.preventDefault();
      input.focus();
      input.select();
    }
  });
}

/* ====================================================================== */
/* arriving from a search hit or a review card: show the passage            */

export async function setupFind() {
  const params = new URLSearchParams(location.search);
  const q = params.get('find');
  if (!q) return;
  history.replaceState(null, '', location.pathname + location.hash); // a reload should not jump again
  const turn = location.hash && document.getElementById(decodeURIComponent(location.hash.slice(1)));
  if (!turn) return;
  await ensureTurn(turn).catch(() => {});
  await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
  const range = findText(turn, q) || findText(turn, q.split(/\s+/)[0]);
  if (!range) return;
  const host = range.startContainer.parentElement;
  host.scrollIntoView({ block: 'center' });
  if (globalThis.CSS?.highlights && globalThis.Highlight) {
    CSS.highlights.set('cm-find', new Highlight(range));
    setTimeout(() => CSS.highlights.delete('cm-find'), 6000);
  }
  host.classList.add('cm-found');
  setTimeout(() => host.classList.remove('cm-found'), 2400);
}

/** Range of the first occurrence of `q` (case/space-insensitive) in `root`'s text. */
export function findText(root, q) {
  const want = q.toLowerCase().replace(/\s+/g, ' ').trim();
  if (!want) return null;
  const nodes = [];
  let text = '';
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.parentElement?.closest('svg, script, style, .katex-mathml') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  // Collapse whitespace as we go, remembering where each node's text starts.
  while (walker.nextNode()) {
    const n = walker.currentNode;
    const map = [];
    let s = '';
    for (let i = 0; i < n.data.length; i++) {
      const ch = /\s/.test(n.data[i]) ? ' ' : n.data[i].toLowerCase();
      if (ch === ' ' && (text + s).endsWith(' ')) continue;
      map.push(i);
      s += ch;
    }
    if (!s) continue;
    nodes.push({ n, start: text.length, map });
    text += s;
  }
  const at = text.indexOf(want);
  if (at < 0) return null;
  const pos = (offset, end) => {
    let k = nodes.length - 1;
    while (k > 0 && nodes[k].start > offset - (end ? 1 : 0)) k--;
    const x = nodes[k];
    const i = Math.min(x.map.length - 1, offset - x.start - (end ? 1 : 0));
    return [x.n, x.map[Math.max(0, i)] + (end ? 1 : 0)];
  };
  const range = document.createRange();
  range.setStart(...pos(at, false));
  range.setEnd(...pos(at + want.length, true));
  return range;
}

/* ====================================================================== */
/* spaced repetition: your highlights + the flashcard decks in your chats  */

const SRS = 'cm-srs';
const LOG = 'cm-review-log'; // { 'YYYY-MM-DD': reviews }
const PREFS = 'cm-review-prefs';
const DAY = 86400e3;
const NEW_PER_DAY = 20;

/** Every highlight/note in this browser, across chats. */
export function deck(known = chats()) {
  const cards = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (!k?.startsWith('cm-notes:')) continue;
    const chatId = k.slice('cm-notes:'.length);
    const chat = known.get(chatId);
    if (!chat) continue; // a chat no longer in the library
    for (const n of ls.get(k, [])) if (n?.id && n.quote) cards.push({ ...n, kind: 'note', chatId, chat });
  }
  return cards;
}

/** Flashcards ChatGPT made in your chats (collected by the build into each chat's cards chunk). */
const flashCache = new Map(); // chatId -> promise of cards
export function loadFlashcards(known = chats()) {
  if (site.locked && !site.key) return Promise.resolve([]);
  return Promise.all(
    [...known]
      .filter(([, c]) => c.card.hasAttribute('data-cards'))
      .map(([chatId, c]) => {
        if (!flashCache.has(chatId)) {
          const p = loadChunk(versioned(`${c.base}cards.${site.locked ? 'enc.json' : 'json'}`, c.v), { key: site.key, aad: `${c.slug}/cards` })
            .then((text) => JSON.parse(text).map((x, i) => ({ ...x, kind: 'flash', id: `fc:${chatId}:${x.id}`, turnId: x.turn, created: i, chatId, chat: c })))
            .catch(() => {
              flashCache.delete(chatId); // offline and never fetched: try again later
              return [];
            });
          flashCache.set(chatId, p);
        }
        return flashCache.get(chatId);
      })
  ).then((all) => all.flat());
}

/** Next scheduling state after a rating (0 again, 1 hard, 2 good, 3 easy). SM-2, simplified. */
export function schedule(s = {}, rating, now = Date.now()) {
  let { ivl = 0, ease = 2.5, reps = 0, lapses = 0 } = s;
  if (rating === 0) {
    lapses++;
    reps = 0;
    ease = Math.max(1.3, ease - 0.2);
    return { ivl: 0, ease, reps, lapses, due: now + 10 * 60e3, seen: now };
  }
  if (rating === 1) {
    ivl = Math.max(1, ivl * 1.2);
    ease = Math.max(1.3, ease - 0.15);
  } else if (rating === 2) ivl = reps === 0 ? 1 : reps === 1 ? 3 : Math.max(ivl + 1, ivl * ease);
  else {
    ivl = reps === 0 ? 4 : Math.max(ivl + 1, ivl * ease * 1.3);
    ease += 0.15;
  }
  reps++;
  ivl = Math.round(ivl * 10) / 10;
  return { ivl, ease: Math.round(ease * 100) / 100, reps, lapses, due: now + ivl * DAY - 2 * 3600e3, seen: now };
}

const fmtIvl = (s) => (s.ivl === 0 ? '10 min' : s.ivl < 1.5 ? '1 day' : s.ivl < 30 ? `${Math.round(s.ivl)} days` : s.ivl < 365 ? `${Math.round(s.ivl / 30)} mo` : `${(s.ivl / 365).toFixed(1)} y`);

/** Cards to review now: everything due, plus up to NEW_PER_DAY never-seen ones (your highlights first). */
export function dueCards(cards, srs, now = Date.now()) {
  const today = new Date(now).toDateString();
  const newToday = Object.values(srs).filter((s) => s.first && new Date(s.first).toDateString() === today).length;
  const due = cards.filter((c) => srs[c.id] && srs[c.id].due <= now).sort((a, b) => srs[a.id].due - srs[b.id].due);
  const fresh = cards
    .filter((c) => !srs[c.id])
    .sort((a, b) => (a.kind === b.kind ? a.created - b.created : a.kind === 'note' ? -1 : 1))
    .slice(0, Math.max(0, NEW_PER_DAY - newToday));
  return [...due, ...fresh];
}

const dayKey = (t = Date.now()) => new Date(t).toLocaleDateString('en-CA'); // local YYYY-MM-DD

/** Reviews today and the run of consecutive days with reviews (today, or up to yesterday). */
export function streak(log, now = Date.now()) {
  let days = 0;
  let t = now;
  if (!log[dayKey(t)]) t -= DAY; // not reviewed yet today: the streak is still alive
  while (log[dayKey(t)]) {
    days++;
    t -= DAY;
  }
  return { today: log[dayKey(now)] || 0, days };
}

export function setupReview() {
  const list = chats();
  if (!list.size) return;
  const anchor = document.querySelector('.cm-continue');
  if (!anchor) return;
  const strip = el('section', { class: 'cm-study', 'aria-label': 'Review' });
  anchor.after(strip);
  let flash = [];
  const prefs = () => ls.get(PREFS, { flashcards: true });
  const all = () => [...deck(list), ...(prefs().flashcards ? flash : [])];
  const paint = () => {
    const cards = all();
    const srs = ls.get(SRS, {});
    const due = dueCards(cards, srs);
    const learned = cards.filter((c) => srs[c.id]?.reps >= 2).length;
    const notes = cards.filter((c) => c.kind === 'note').length;
    const st = streak(ls.get(LOG, {}));
    const toggle = flash.length
      ? el('label', { class: 'cm-study-opt' }, el('input', { type: 'checkbox', 'data-flash-toggle': true, checked: prefs().flashcards }), ` Include ${flash.length} flashcards from your chats`)
      : null;
    if (!cards.length) {
      strip.replaceChildren(
        el('div', { class: 'cm-study-card is-empty' }, el('span', { class: 'cm-continue-k' }, 'Review'), el('span', {}, 'Select text in any chat and pick a color: every highlight becomes a review card here, scheduled with spaced repetition.'), toggle)
      );
      return;
    }
    const parts = [notes && `${notes} highlight${notes === 1 ? '' : 's'}`, cards.length - notes && `${cards.length - notes} flashcards`, `${learned} learned`, st.today && `${st.today} reviewed today`, st.days > 1 && `${st.days}-day streak`].filter(Boolean);
    // Due per chat (same rules as the whole deck), for "review just this chat".
    const byChat = [...list]
      .map(([id, c]) => [id, c, dueCards(cards.filter((x) => x.chatId === id), srs).length])
      .filter(([, , n]) => n);
    strip.replaceChildren(
      el(
        'div',
        { class: 'cm-study-box' },
        el(
          'button',
          { type: 'button', class: 'cm-study-card', 'data-review': true, disabled: !due.length },
          el('span', { class: 'cm-continue-k' }, 'Review'),
          el('span', { class: 'cm-study-big' }, due.length ? `${due.length} card${due.length === 1 ? '' : 's'} due` : 'All caught up'),
          el('span', { class: 'cm-continue-meta' }, parts.join(' · ') + (due.length && keyboard() ? ' · press r' : ''))
        ),
        byChat.length > 1
          ? el('div', { class: 'cm-study-chats', role: 'group', 'aria-label': 'Review one chat' }, ...byChat.map(([id, c, n]) => el('button', { type: 'button', class: 'cm-study-chip', 'data-review-chat': id }, el('span', {}, c.title), el('b', {}, String(n)))))
          : null,
        toggle
      )
    );
  };
  const refresh = () =>
    loadFlashcards(list).then((cards) => {
      flash = cards;
      paint();
    });
  paint();
  // Arrived from a chat's "Review this chat": start once its flashcards are in.
  const asked = new URLSearchParams(location.search).get('review');
  if (asked) history.replaceState(null, '', location.pathname + location.hash);
  refresh().then(() => asked && list.has(asked) && start(asked));
  document.addEventListener('cm:unlocked', refresh); // locked library: the key arrived
  addEventListener('storage', (e) => (e.key === SRS || e.key === LOG || e.key?.startsWith('cm-notes:')) && paint());
  strip.addEventListener('change', (e) => {
    if (!e.target.matches('[data-flash-toggle]')) return;
    ls.set(PREFS, { ...prefs(), flashcards: e.target.checked });
    paint();
  });
  const start = (chatId) => {
    const queue = dueCards(all().filter((c) => !chatId || c.chatId === chatId), ls.get(SRS, {}));
    if (queue.length) openReview(queue, paint);
    else if (chatId) toast('Nothing to review in this chat right now');
  };
  strip.addEventListener('click', (e) => {
    const one = e.target.closest('[data-review-chat]');
    if (one) start(one.dataset.reviewChat);
    else if (e.target.closest('[data-review]')) start();
  });
  document.addEventListener('keydown', (e) => {
    const a = document.activeElement;
    if (e.key !== 'r' || e.metaKey || e.ctrlKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(a?.tagName) || document.querySelector('.cm-review')) return;
    start();
  });
}

function toast(msg) {
  const t = el('div', { class: 'cm-toast is-in', role: 'status' }, el('span', {}, msg));
  document.body.append(t);
  setTimeout(() => t.remove(), 2200);
}

function openReview(queue, done) {
  const srs = ls.get(SRS, {});
  let i = 0;
  let shown = false;
  let reviewed = 0;
  const box = el('div', { class: 'cm-review', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Review' });
  const close = () => {
    box.remove();
    document.body.classList.remove('cm-noscroll');
    removeEventListener('keydown', onKey, true);
    done();
  };
  const RATES = [
    ['Again', 0],
    ['Hard', 1],
    ['Good', 2],
    ['Easy', 3],
  ];
  const rate = (r) => {
    const c = queue[i];
    const next = schedule(srs[c.id], r);
    next.first = srs[c.id]?.first || Date.now();
    srs[c.id] = next;
    ls.set(SRS, srs);
    const log = ls.get(LOG, {});
    log[dayKey()] = (log[dayKey()] || 0) + 1;
    ls.set(LOG, log);
    reviewed++;
    if (r === 0) queue.push(c); // see it again this session
    i++;
    shown = false;
    render();
  };
  const hidden = (text) => el('mark', {}, '?'.repeat(Math.min(24, Math.max(6, Math.round(text.length / 6)))));
  const body = (c) => {
    if (c.kind === 'flash') {
      return [el('h2', { class: 'cm-review-q' }, c.front), shown ? el('blockquote', { class: 'cm-review-a is-shown is-flash' }, c.back) : null];
    }
    const quote = c.displayQuote || c.quote;
    const before = (c.prefix || '').replace(/\s+/g, ' ').trimStart();
    const after = (c.suffix || '').replace(/\s+/g, ' ').trimEnd();
    return [
      el('h2', { class: 'cm-review-q' }, c.section || 'What did this passage say?'),
      c.note ? el('p', { class: 'cm-review-note' }, el('strong', {}, 'Your note: '), c.note) : null,
      el('blockquote', { class: `cm-review-a cm-hl-bg-${c.color}` + (shown ? ' is-shown' : '') }, before ? `…${before} ` : '', shown ? el('mark', {}, quote) : hidden(quote), after ? ` ${after}…` : ''),
    ];
  };
  const render = () => {
    if (i >= queue.length) {
      const st = streak(ls.get(LOG, {}));
      box.replaceChildren(
        el(
          'div',
          { class: 'cm-review-card is-done' },
          el('h2', {}, 'Session complete'),
          el('p', {}, `${reviewed} review${reviewed === 1 ? '' : 's'} done${st.days > 1 ? ` · ${st.days}-day streak` : ''}. Cards come back as they are due.`),
          el('div', { class: 'cm-review-rate' }, el('button', { type: 'button', class: 'is-primary', onclick: close }, 'Back to library'))
        )
      );
      box.querySelector('button').focus();
      return;
    }
    const c = queue[i];
    const s = srs[c.id];
    box.replaceChildren(
      el(
        'div',
        { class: 'cm-review-card' },
        el('div', { class: 'cm-review-top' }, el('span', {}, `${Math.min(i + 1, queue.length)} / ${queue.length}`), el('button', { type: 'button', class: 'cm-review-x', 'aria-label': 'Close review', onclick: close }, '×')),
        el('div', { class: 'cm-review-where' }, c.chat.title, c.kind === 'flash' ? ` · ${c.deck || 'Flashcards'}` : ''),
        ...body(c),
        shown
          ? el(
              'div',
              { class: 'cm-review-rate' },
              ...RATES.map(([label, r], k) =>
                el('button', { type: 'button', class: r === 2 ? 'is-primary' : '', onclick: () => rate(r) }, el('span', {}, label), el('small', {}, `${k + 1} · ${fmtIvl(schedule(s, r))}`))
              )
            )
          : el('div', { class: 'cm-review-rate' }, el('button', { type: 'button', class: 'is-primary', onclick: () => ((shown = true), render()) }, 'Show answer', el('small', {}, 'Space'))),
        el('a', { class: 'cm-review-open', href: chatLink(c.chat.base, c.turnId, c.kind === 'flash' ? null : c.quote) }, 'Open in chat →')
      )
    );
    box.querySelector('.cm-review-rate .is-primary')?.focus();
  };
  const onKey = (e) => {
    if (e.key === 'Escape') return close();
    if (i >= queue.length) return;
    if (!shown && (e.key === ' ' || e.key === 'Enter')) {
      e.preventDefault();
      shown = true;
      render();
    } else if (shown && /^[1-4]$/.test(e.key)) {
      e.preventDefault();
      rate(Number(e.key) - 1);
    }
  };
  addEventListener('keydown', onKey, true);
  document.body.append(box);
  document.body.classList.add('cm-noscroll');
  render();
}
