// Answers load on demand: the page ships prompts + empty, height-estimated answer slots;
// each answer's HTML is its own chunk, fetched (and, on locked sites, decrypted) when it
// comes within a couple of screens. Everything that reads answer DOM listens for the
// `cm:turn` event, or awaits ensureTurn()/ensureAll() before it looks.
import { loadChunk } from './vault.js';

// v: this chat's content version (build.mjs): chunk URLs carry it, so caches can keep them.
export const site = { key: null, slug: '', locked: false, v: globalThis.document?.querySelector('meta[name=cm-build]')?.content || '' };
export const versioned = (url, v = site.v) => (v ? `${url}?v=${v}` : url);

const pending = new Map();

export const isLoaded = (turn) => !turn?.querySelector(':scope > .cm-answer:is([data-pending], [data-partial])');

const warm = new Map(); // chunk name -> text promise started early (see warmFirstAnswers)

/** Chunk text by name ("t/3", "w/0", "md", "chat"); plainExt is the unlocked file extension. */
export function chunk(name, plainExt) {
  if (warm.has(name)) {
    const p = warm.get(name);
    warm.delete(name);
    return p;
  }
  return loadChunk(versioned(`${name}.${site.locked ? 'enc.json' : plainExt}`), { key: site.key, aad: `${site.slug}/${name}` });
}

/** Chunk promises started by the inline bootstrap (see EARLY in src/crypto.mjs). */
export function adoptWarm(map) {
  for (const [name, p] of Object.entries(map)) warm.set(name, p);
  return Object.keys(map);
}

/** The answers the page preloads (the first one): fetch + decrypt now, alongside the frame. */
export function warmFirstAnswers() {
  for (const link of document.querySelectorAll('link[rel=preload][href^="t/"]')) {
    const name = link.getAttribute('href').replace(/\?.*$/, '').replace(/\.(enc\.json|html|json)$/, '');
    if (!warm.has(name)) {
      const p = chunk(name, name.endsWith('-rest') ? 'json' : 'html');
      p.catch(() => warm.delete(name));
      warm.set(name, p);
    }
  }
  return [...warm.keys()];
}

// Next frame painted (rAF runs before paint; the timeout after it runs once it is on screen).
const afterPaint = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));

export function ensureTurn(turn) {
  if (!turn?.dataset?.chunk || isLoaded(turn)) return Promise.resolve(turn);
  if (pending.has(turn)) return pending.get(turn);
  const rest = turn.dataset.chunk.endsWith('-rest');
  const p = chunk(turn.dataset.chunk, rest ? 'json' : 'html')
    // The head of a split answer is what the reader sees first; let it paint before the
    // (much larger) rest is parsed in below it.
    .then((text) => (rest ? afterPaint().then(() => text) : text))
    .then((text) => {
      performance.mark(`cm:fetched:${turn.id}`);
      const answer = turn.querySelector(':scope > .cm-answer');
      // (CSS scroll anchoring keeps the reader's place when an answer above grows.)
      if (rest) {
        // The head is already on screen: append the rest of its widget, then the answer.
        const { widget, tail } = JSON.parse(text);
        const last = answer.lastElementChild;
        const root = last?.classList.contains('dl-root') ? last : answer;
        if (widget) root.insertAdjacentHTML('beforeend', widget);
        if (tail) answer.insertAdjacentHTML('beforeend', tail);
        answer.removeAttribute('data-partial');
      } else {
        answer.innerHTML = text;
        answer.removeAttribute('data-pending');
      }
      performance.mark(`cm:inserted:${turn.id}`);
      turn.dispatchEvent(new CustomEvent('cm:turn', { bubbles: true, detail: { turn } }));
      return turn;
    })
    .catch((err) => {
      pending.delete(turn);
      console.warn('[chat-mirror] answer failed to load', turn.id, err);
      throw err;
    });
  pending.set(turn, p);
  return p;
}

const slots = () => [...document.querySelectorAll('.cm-turn[data-chunk]')];

/** Load every answer (search, print, section links). In order, so the page grows downward. */
export async function ensureAll() {
  for (const t of slots()) await ensureTurn(t);
}

/** Load the answers up to and including `turn` (stable heading numbering above it). */
export async function ensureThrough(turn) {
  for (const t of slots()) {
    await ensureTurn(t);
    if (t === turn) break;
  }
}

export function setupTurns(first = []) {
  const all = slots();
  if (!all.length) return;
  // Already on its way (preloaded + warmed): insert as soon as it is ready, no layout wait.
  for (const name of first) {
    const t = all.find((x) => x.dataset.chunk === name);
    if (t) ensureTurn(t).catch(() => {});
  }
  // The answer the reader is going to (link target), then whatever is near the viewport.
  const target = location.hash && document.getElementById(decodeURIComponent(location.hash.slice(1)));
  if (target?.matches?.('.cm-turn')) ensureTurn(target.matches('[data-chunk]') ? target : target.nextElementSibling);
  const io = new IntersectionObserver(
    (entries) => {
      for (const en of entries) {
        if (!en.isIntersecting) continue;
        io.unobserve(en.target);
        ensureTurn(en.target).catch(() => {});
      }
    },
    { rootMargin: '150% 0px' }
  );
  for (const t of all) io.observe(t);
}
