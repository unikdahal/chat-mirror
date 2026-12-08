// Archive store: chats/<slug>.json.gz (plain) or chats/<slug>.json.enc (encrypted).
//
// When CHAT_MIRROR_PASSWORD is set, archives are written encrypted
// (AES-256-GCM, PBKDF2-SHA256 600k) so a public repo never holds readable chats.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

export const CHATS_DIR = 'chats';
const MAGIC = Buffer.from('CMENC1');
const ITER = 600000;

const password = () => process.env.CHAT_MIRROR_PASSWORD || '';

export function slugify(title, id) {
  const base = String(title || 'chat')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/, '');
  return `${base || 'chat'}-${String(id || '').slice(0, 8)}`;
}

function encrypt(buf, pw) {
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = crypto.pbkdf2Sync(pw, salt, ITER, 32, 'sha256');
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([c.update(buf), c.final()]);
  return Buffer.concat([MAGIC, salt, iv, c.getAuthTag(), ct]);
}

function decrypt(buf, pw) {
  if (!buf.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('not a chat-mirror encrypted archive');
  let o = MAGIC.length;
  const salt = buf.subarray(o, (o += 16));
  const iv = buf.subarray(o, (o += 12));
  const tag = buf.subarray(o, (o += 16));
  const key = crypto.pbkdf2Sync(pw, salt, ITER, 32, 'sha256');
  const d = crypto.createDecipheriv('aes-256-gcm', key, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(buf.subarray(o)), d.final()]);
}

// Encrypted archives hide the title, so the file name is just the id prefix.
const fileFor = (chat, dir, enc) => path.join(dir, enc ? `chat-${String(chat.id).slice(0, 8)}.json.enc` : `${slugify(chat.title, chat.id)}.json.gz`);

/** The archived copy of a conversation, if any (to keep its library title and order on re-add). */
export function previousChat(id, dir = CHATS_DIR) {
  if (!fs.existsSync(dir)) return null;
  const short = String(id).slice(0, 8);
  for (const f of fs.readdirSync(dir)) {
    if (!(f.endsWith(`-${short}.json.gz`) || f === `chat-${short}.json.enc`)) continue;
    try {
      const c = readChat(path.join(dir, f));
      if (c.id === id) return c;
    } catch {}
  }
  return null;
}

export function saveChat(chat, dir = CHATS_DIR) {
  fs.mkdirSync(dir, { recursive: true });
  const pw = password();
  // Replace any previous export of the same conversation (title or format may differ).
  const short = String(chat.id).slice(0, 8);
  for (const f of fs.readdirSync(dir)) {
    if (f.endsWith(`-${short}.json.gz`) || f === `chat-${short}.json.enc`) fs.rmSync(path.join(dir, f));
  }
  const file = fileFor(chat, dir, !!pw);
  const gz = zlib.gzipSync(JSON.stringify(chat), { level: 9 });
  fs.writeFileSync(file, pw ? encrypt(gz, pw) : gz);
  return { slug: slugify(chat.title, chat.id), file };
}

export function readChat(file) {
  let buf = fs.readFileSync(file);
  if (file.endsWith('.enc')) {
    const pw = password();
    if (!pw) throw new Error(`${file} is encrypted: set CHAT_MIRROR_PASSWORD`);
    buf = decrypt(buf, pw);
  }
  const text = file.endsWith('.json') ? buf.toString('utf8') : zlib.gunzipSync(buf).toString('utf8');
  return JSON.parse(text);
}

/** Lists archives; slug is derived from the chat itself (titles live inside encrypted files). */
export function listChats(dir = CHATS_DIR) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => /\.json(\.gz|\.enc)?$/.test(f))
    .map((f) => {
      const file = path.join(dir, f);
      return {
        file,
        get slug() {
          if (!f.endsWith('.enc')) return f.replace(/\.json(\.gz)?$/, '');
          const c = readChat(file);
          return password() ? `chat-${String(c.id).slice(0, 8)}` : slugify(c.title, c.id);
        },
      };
    });
}
