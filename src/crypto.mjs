// Optional password protection. The rendered page + widget programs are gzipped
// and encrypted with AES-256-GCM, key derived via PBKDF2-SHA256. The browser
// decrypts with WebCrypto after the reader types the password. Without the
// password the published HTML contains only ciphertext.
import zlib from 'node:zlib';

export const KDF_ITERATIONS = 600000;

const b64 = (buf) => Buffer.from(buf).toString('base64');

export async function encryptHtml(plaintext, password) {
  const { subtle } = globalThis.crypto;
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const base = await subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  const key = await subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: KDF_ITERATIONS, hash: 'SHA-256' },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt']
  );
  const data = zlib.gzipSync(Buffer.from(plaintext, 'utf8'), { level: 9 });
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv }, key, data);
  return { v: 1, kdf: 'PBKDF2-SHA256', iter: KDF_ITERATIONS, salt: b64(salt), iv: b64(iv), ct: b64(ct) };
}

export function lockScreen(vault, chatId = '') {
  return `<main class="cm-lockscreen">
  <form class="cm-lock-card" data-unlock data-chat-id="${chatId}" action="javascript:void 0" onsubmit="event.preventDefault();this.dataset.pending=1">
    <svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>
    <h1>This chat is locked</h1>
    <p>Enter the password to decrypt it in your browser.</p>
    <input type="password" name="pw" autocomplete="current-password" placeholder="Password" required autofocus>
    <label class="cm-remember"><input type="checkbox" name="remember"> Remember on this device</label>
    <button type="submit">Unlock</button>
    <p class="cm-lock-err" role="alert" hidden>Wrong password.</p>
  </form>
</main>
<script type="application/json" id="cm-vault">${JSON.stringify(vault)}</script>`;
}
