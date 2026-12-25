// Site key + chunk loading (format v2, see src/chunks.mjs).
//
// The site key is derived from the password once (PBKDF2, ~0.5 s), then kept as a
// non-extractable CryptoKey in IndexedDB: pages open without re-deriving it, and the
// raw key bytes are never readable by script. "Remember" off = the key is dropped when
// the browser session ends. Locked chunks are fetched as raw bytes (no base64) and
// decrypted + gunzipped off the parse path.

const DB = 'chat-mirror';
const STORE = 'keys';
const SESSION_MARK = 'cm-session';
const siteRoot = new URL('../', import.meta.url).pathname;
// Hint for the inline head script (no secret): a key is probably remembered.
const hint = (on) => {
  try {
    if (on) localStorage.setItem('cm-key', '1');
    else localStorage.removeItem('cm-key');
  } catch {}
};
const LEGACY_PW = `cm-pw:${siteRoot}`;

function idb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbDo(mode, fn) {
  const db = await idb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const req = fn(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(req?.result);
    tx.onerror = () => reject(tx.error);
  });
}

const slotOf = (kdf) => `${siteRoot}|${kdf.salt}|${kdf.iter}`;

export async function deriveKey(password, kdf) {
  const { subtle } = crypto;
  const base = await subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  return subtle.deriveKey(
    { name: 'PBKDF2', salt: new TextEncoder().encode(kdf.salt), iterations: kdf.iter, hash: 'SHA-256' },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt', 'encrypt'] // encrypt: sealing "Add chat" links for the public issue
  );
}

const b64url = (u) => btoa(String.fromCharCode(...u)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** `cmlink2.<iv>.<ct>`: a share link encrypted with the site key (the workflow derives it too). */
export async function sealWithKey(text, key) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode('link') }, key, new TextEncoder().encode(text)));
  return `cmlink2.${b64url(iv)}.${b64url(ct)}`;
}

let memoKey = null;

/** The remembered key for this site, if any (migrating a legacy remembered password). */
export async function rememberedKey(kdf) {
  if (memoKey) return memoKey;
  try {
    const entry = await idbDo('readonly', (s) => s.get(slotOf(kdf)));
    if (entry?.key) {
      if (entry.session && !sessionStorage.getItem(SESSION_MARK)) await forgetKey(kdf);
      else {
        hint(true);
        return (memoKey = entry.key);
      }
    }
  } catch {}
  let legacy = null;
  try {
    legacy = JSON.parse(localStorage.getItem(LEGACY_PW) || 'null');
  } catch {}
  if (legacy) {
    // Stored (and the password dropped) by keepLegacyKey once it has opened something.
    const key = await deriveKey(legacy, kdf);
    pendingLegacy = { key, kdf };
    return key;
  }
  return null;
}

let pendingLegacy = null;

/** The key from a legacy remembered password worked: keep it, and drop the password. */
export async function keepLegacyKey(key) {
  if (pendingLegacy?.key !== key) return;
  await storeKey(key, pendingLegacy.kdf, true);
  pendingLegacy = null;
  try {
    localStorage.removeItem(LEGACY_PW); // never keep the password itself
  } catch {}
}

export async function storeKey(key, kdf, remember) {
  memoKey = key;
  try {
    if (!remember) sessionStorage.setItem(SESSION_MARK, '1');
    await idbDo('readwrite', (s) => s.put({ key, session: !remember }, slotOf(kdf)));
    hint(true);
  } catch {}
}

export async function forgetKey(kdf) {
  memoKey = null;
  hint(false);
  try {
    await idbDo('readwrite', (s) => s.delete(slotOf(kdf)));
  } catch {}
}

/** Keep the password itself only for sealing "Add chat" links (session only, never stored). */
export const session = { password: null };

async function gunzipText(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).text();
}

export async function decryptChunk(buf, key, aad) {
  const bytes = new Uint8Array(buf);
  const gz = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: bytes.subarray(0, 12), additionalData: new TextEncoder().encode(aad) },
    key,
    bytes.subarray(12)
  );
  return gunzipText(gz);
}

/** Encrypted bytes of a parsed `.enc.json` file. */
export const chunkBytes = (file) => Uint8Array.from(atob(file.data), (c) => c.charCodeAt(0));

/** Text of a chunk: plain files as-is, `.enc.json` files decrypted with the site key. */
export async function loadChunk(url, { key, aad } = {}) {
  const res = await fetch(url, { credentials: 'same-origin' });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  if (!/\.enc\.json(\?|$)/.test(url)) return res.text();
  if (!key) throw new Error('locked chunk without a key');
  return decryptChunk(chunkBytes(await res.json()), key, aad);
}
