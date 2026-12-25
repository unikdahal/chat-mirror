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

// Runs inline at the top of <head> (before the stylesheets, which would block it), so a
// reader whose key is remembered sees the page without waiting for app.js: remembered key
// (IndexedDB, same slot as client/vault.js) → decrypt → swap in. kind 'chat': decrypt the
// frame, swap the body in, start the preloaded answer chunks; 'titles' (library): decrypt
// and show the card titles. app.js adopts the result via window.__cmEarly.
// No key at all → show the password form at once (no app.js wait). Anything unusual
// (session-only key from an old session, wrong key, network) → null: app.js does the full path.
// localStorage 'cm-key' is a hint, no secret: "a key is probably remembered" → the head
// script hides placeholder titles (html.cm-auto) instead of flashing "Locked chat".
export function earlyScript(meta, rel, kind = 'chat') {
  return `<script>window.__cmEarly=(async()=>{
const H=document.documentElement,m=${JSON.stringify({ slug: meta.slug || '', salt: meta.salt, iter: meta.iter })};
const root=new URL(${JSON.stringify(rel)},location.href).pathname,V=(document.querySelector('meta[name=cm-build]')||{}).content;
const ready=()=>document.readyState!=='loading'||new Promise((r)=>document.addEventListener('readystatechange',r,{once:true}));
let e=null;
try{const db=await new Promise((ok,no)=>{const r=indexedDB.open('chat-mirror',1);r.onupgradeneeded=()=>r.result.createObjectStore('keys');r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error)});
e=await new Promise((ok,no)=>{const r=db.transaction('keys').objectStore('keys').get(root+'|'+m.salt+'|'+m.iter);r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error)});
db.close()}catch(x){return null}
if(!e||!e.key||(e.session&&!sessionStorage.getItem('cm-session'))){try{
localStorage.removeItem('cm-key');
if(!localStorage.getItem('cm-pw:'+root)){await ready();H.classList.remove('cm-auto');
document.querySelector('[data-unlocking]')?.setAttribute('hidden','');
for(const f of document.querySelectorAll('[data-unlock],[data-index-unlock]'))f.hidden=false}}catch(x){}
return null}
try{localStorage.setItem('cm-key','1')}catch(x){}
try{performance.mark('cm:key');
const te=new TextEncoder();
const open=(n,a)=>fetch(n+'.enc.json'+(V&&!a?'?v='+V:''),{credentials:'same-origin'}).then((r)=>{if(!r.ok)throw r.status;return r.json()}).then((j)=>{const b=Uint8Array.from(atob(j.data),(c)=>c.charCodeAt(0));return crypto.subtle.decrypt({name:'AES-GCM',iv:b.subarray(0,12),additionalData:te.encode(a||m.slug+'/'+n)},e.key,b.subarray(12))}).then((g)=>new Response(new Blob([g]).stream().pipeThrough(new DecompressionStream('gzip'))).text());
${
  kind === 'titles'
    ? `const map=JSON.parse(await open('titles','titles'));
await ready();
for(const c of document.querySelectorAll('.cm-card[data-chat-id]')){const t=map[c.dataset.chatId];if(!t)continue;c.querySelector('.cm-card-title').textContent=t.title;const p=c.querySelector('.cm-card-preview');if(p)p.textContent=t.preview||''}
H.classList.remove('cm-auto');
return{key:e.key,map}`
    : `const f=JSON.parse(await open('frame'));
await ready();
performance.mark('cm:frame');
document.body.classList.remove('cm-locked');document.body.innerHTML=f.body;document.title=f.title;
const warm={};
for(const l of document.querySelectorAll('link[rel=preload][href^="t/"]')){const n=l.getAttribute('href').replace(/\\.enc\\.json(\\?.*)?$/,'');(warm[n]=open(n)).catch(()=>{})}
return{key:e.key,slug:m.slug,warm}`
}}catch(x){return null}})();</script>`.replace(/\n/g, '');
}

export function lockScreen(meta, chatId = '') {
  // The form stays hidden while the app checks for a remembered key (usually: open at once).
  return `<main class="cm-lockscreen">
  <p class="cm-unlocking" data-unlocking>Opening…</p>
  <form class="cm-lock-card" data-unlock data-chat-id="${chatId}" hidden action="javascript:void 0" onsubmit="event.preventDefault();this.dataset.pending=1">
    <svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>
    <h1>This chat is locked</h1>
    <p>Enter the password to decrypt it in your browser.</p>
    <input type="password" name="pw" autocomplete="current-password" placeholder="Password" required autofocus>
    <label class="cm-remember"><input type="checkbox" name="remember" checked> Remember on this device</label>
    <button type="submit">Unlock</button>
    <p class="cm-lock-err" role="alert" hidden>Wrong password.</p>
  </form>
</main>
<script type="application/json" id="cm-vault">${JSON.stringify(meta)}</script>`;
}
