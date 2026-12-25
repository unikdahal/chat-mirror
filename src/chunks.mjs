// Site format v2: every chat ships as small, independently fetched chunks.
//
//   c/<slug>/index.html   tiny shell (plain: the frame is inline; locked: lock screen)
//   c/<slug>/frame.*      header, contents, prompts, empty answer slots   (locked only)
//   c/<slug>/t/<n>.*      one answer's HTML, loaded when scrolled near
//   c/<slug>/w/<n>.*      one widget program, loaded when it is about to hydrate
//   c/<slug>/md.*, chat.* markdown for copy / export / search
//
// Plain sites use .html/.json/.md (GitHub Pages gzips them). Locked sites use
// .enc.json, an ordinary JSON file: {"v":2,"data":"<base64>"}, where data is
//   iv (12 bytes) || AES-256-GCM( gzip(payload) ), additional data = the chunk's path
// under one site key = PBKDF2-SHA256(password, SITE_SALT, 600k). The salt is stable
// and public, so the browser derives the key once and keeps it (non-extractable,
// IndexedDB) across pages and deploys; no per-page key derivation. Base64 costs little on
// the wire: GitHub Pages gzips .json.
import crypto from 'node:crypto';
import zlib from 'node:zlib';

export const KDF = { v: 2, salt: 'chat-mirror/site-key/v2', iter: 600000 };

const keys = new Map();
export function siteKey(password) {
  if (!keys.has(password)) keys.set(password, crypto.pbkdf2Sync(password, KDF.salt, KDF.iter, 32, 'sha256'));
  return keys.get(password);
}

/** gzip + AES-GCM; `aad` binds the chunk to its path (no swapping chunks between URLs). */
export function seal(text, key, aad) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(aad, 'utf8'));
  const body = Buffer.concat([c.update(zlib.gzipSync(Buffer.from(text, 'utf8'), { level: 9 })), c.final()]);
  return Buffer.concat([iv, body, c.getAuthTag()]);
}

/** The published file for a locked chunk (`<name>.enc.json`). */
export const sealFile = (text, key, aad) => JSON.stringify({ v: KDF.v, data: seal(text, key, aad).toString('base64') });

export function open(buf, key, aad) {
  const d = crypto.createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12));
  d.setAAD(Buffer.from(aad, 'utf8'));
  d.setAuthTag(buf.subarray(buf.length - 16));
  return zlib.gunzipSync(Buffer.concat([d.update(buf.subarray(12, buf.length - 16)), d.final()])).toString('utf8');
}
