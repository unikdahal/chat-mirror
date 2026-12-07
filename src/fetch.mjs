// Fetch a shared conversation's JSON.
//
// Primary path: the public, unauthenticated endpoint the share page itself uses:
//   GET https://chatgpt.com/backend-api/share/<share-id>
// Fallback: if a bot wall answers instead of JSON, drive a real Chrome via
// Playwright, open the share page and run the same fetch from inside it.

import crypto from 'node:crypto';
import fs from 'node:fs';
import { siteKey } from './chunks.mjs';

const UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/** Decrypt a `cmlink1.<salt>.<iv>.<ct>` token produced by the library's Add box. */
export function unsealLink(token, password = process.env.CHAT_MIRROR_PASSWORD || '') {
  if (!password) throw new Error('Sealed link needs CHAT_MIRROR_PASSWORD');
  const b = (s) => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  if (token.startsWith('cmlink2.')) {
    // Sealed in the browser with the site key (see src/chunks.mjs).
    const [, iv, ct] = token.split('.');
    const raw = b(ct);
    const d = crypto.createDecipheriv('aes-256-gcm', siteKey(password), b(iv));
    d.setAAD(Buffer.from('link'));
    d.setAuthTag(raw.subarray(raw.length - 16));
    return Buffer.concat([d.update(raw.subarray(0, raw.length - 16)), d.final()]).toString('utf8');
  }
  const [, salt, iv, ct] = token.split('.');
  const key = crypto.pbkdf2Sync(password, b(salt), 600000, 32, 'sha256');
  const raw = b(ct);
  const d = crypto.createDecipheriv('aes-256-gcm', key, b(iv));
  d.setAuthTag(raw.subarray(raw.length - 16));
  return Buffer.concat([d.update(raw.subarray(0, raw.length - 16)), d.final()]).toString('utf8');
}

/** Accepts a share URL (chatgpt.com/share/<id>, chat.openai.com/share/<id>, .../share/e/<id>) or bare id. */
export function parseShareId(input) {
  const s = String(input).trim();
  const m = s.match(/\/share\/(?:e\/)?([0-9a-f-]{36})/i) || s.match(new RegExp('^' + UUID.source + '$', 'i'));
  if (!m) return null;
  return (m[1] || m[0]).toLowerCase();
}

export const shareUrl = (id) => `https://chatgpt.com/share/${id}`;
export const apiUrl = (id) => `https://chatgpt.com/backend-api/share/${id}`;

class FetchError extends Error {}

async function viaHttp(id, { retries = 3, log = () => {} } = {}) {
  let lastErr;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const res = await fetch(apiUrl(id), {
        headers: {
          'User-Agent': UA,
          Accept: 'application/json',
          'Accept-Language': 'en-US,en;q=0.9',
          Referer: shareUrl(id),
        },
      });
      const ct = res.headers.get('content-type') || '';
      if (res.status === 404) throw Object.assign(new FetchError(`Share ${id} not found (deleted, private, or wrong link).`), { fatal: true });
      if (!res.ok || !ct.includes('json')) {
        throw new FetchError(`HTTP ${res.status} (${ct || 'no content-type'})${res.headers.get('cf-mitigated') ? ' — Cloudflare challenge' : ''}`);
      }
      const json = await res.json();
      if (!json.mapping) throw new FetchError('Response has no `mapping` — not a conversation payload.');
      return json;
    } catch (e) {
      if (e.fatal) throw e;
      lastErr = e;
      log(`  attempt ${attempt} failed: ${e.message}`);
      await new Promise((r) => setTimeout(r, 800 * attempt));
    }
  }
  throw lastErr;
}

async function viaBrowser(id, { log = () => {}, headless = true } = {}) {
  let chromium;
  try {
    ({ chromium } = await import('playwright'));
  } catch {
    throw new FetchError('Playwright not installed; cannot use browser fallback (npm i -D playwright).');
  }
  log('  falling back to a real browser…');
  const launchOpts = { headless, args: ['--disable-blink-features=AutomationControlled'] };
  let browser;
  try {
    browser = await chromium.launch({ ...launchOpts, channel: 'chrome' });
  } catch {
    browser = await chromium.launch(launchOpts);
  }
  try {
    const page = await (await browser.newContext({ userAgent: UA })).newPage();
    await page.goto(shareUrl(id), { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
    await page.waitForTimeout(3000);
    const result = await page.evaluate(async (u) => {
      const r = await fetch(u, { credentials: 'include', headers: { Accept: 'application/json' } });
      return { status: r.status, text: await r.text() };
    }, apiUrl(id));
    if (result.status !== 200) throw new FetchError(`Browser fetch got HTTP ${result.status}`);
    return JSON.parse(result.text);
  } finally {
    await browser.close();
  }
}

/**
 * Load a conversation payload from a share URL/id or a local .json file
 * (e.g. one saved by the bookmarklet).
 */
export async function loadConversation(input, { log = () => {}, browserFallback = true } = {}) {
  if (fs.existsSync(input) && fs.statSync(input).isFile()) {
    const json = JSON.parse(fs.readFileSync(input, 'utf8'));
    const payload = json.mapping ? json : json.data?.mapping ? json.data : null;
    if (!payload) throw new FetchError(`${input} is not a conversation JSON (no mapping).`);
    // Share payloads carry is_public and their conversation_id is the share id.
    const sourceUrl = payload.is_public && payload.conversation_id ? shareUrl(payload.conversation_id) : null;
    return { payload, sourceUrl };
  }
  if (/^cmlink[12]\./.test(input)) input = unsealLink(input);
  const id = parseShareId(input);
  if (!id) throw new FetchError(`Not a share link or id: ${input}`);
  log(`Fetching ${apiUrl(id)}`);
  try {
    return { payload: await viaHttp(id, { log }), sourceUrl: shareUrl(id) };
  } catch (e) {
    if (e.fatal || !browserFallback) throw e;
    return { payload: await viaBrowser(id, { log }), sourceUrl: shareUrl(id) };
  }
}
