#!/usr/bin/env node
// chat-mirror — export shared ChatGPT conversations to a static site.
//
//   chat-mirror add <share-link | conversation.json> [...more]   fetch + archive into chats/
//                   [--title "Display name"] [--order N]          (one chat) library name / position
//   chat-mirror build [--out site] [--password ...]                render chats/ into a static site
//   chat-mirror serve [--port 4173] [--out site]                   preview the built site locally
//   chat-mirror list                                               list archived chats
//   chat-mirror remove <slug|id>                                   delete an archived chat
//   chat-mirror refresh [--chats chats]                            re-fetch every archived share link; save the ones that changed
//   chat-mirror rekey                                              re-encrypt archives: OLD_PASSWORD -> CHAT_MIRROR_PASSWORD
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { loadConversation } from '../src/fetch.mjs';
import { normalizeShare } from '../src/normalize.mjs';
import { embedImages } from '../src/images.mjs';
import { listChats, previousChat, readChat, saveChat } from '../src/store.mjs';

const [, , cmd, ...rest] = process.argv;

function flag(name, fallback) {
  const i = rest.indexOf(`--${name}`);
  if (i === -1) return fallback;
  const v = rest[i + 1];
  rest.splice(i, 2);
  return v;
}

const usage = () => {
  console.log(fs.readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(1, 11).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
};

const isLocked = () => !!process.env.CHAT_MIRROR_PASSWORD;
const quiet = (log) => (m) => !isLocked() && log(m); // locked mode: keep links and titles out of (public) CI logs

/** Everything that decides what a reader sees (not export time, not embedded image bytes). */
function contentSignature(chat) {
  return JSON.stringify({ title: chat.title, turns: chat.turns }, (k, v) => (k === 'src' || k === 'alts' || k === 'exportedAt' ? undefined : v));
}

/** Fetch + normalize + archive one conversation. Returns null when `ifChanged` and nothing changed. */
async function archive(input, { chatsDir, title, order, ifChanged = false }) {
  const { payload, sourceUrl } = await loadConversation(input, { log: quiet(console.log) });
  const chat = normalizeShare(payload, { sourceUrl });
  // Re-adding (e.g. after the chat grew in ChatGPT) keeps the library name and position.
  const prev = previousChat(chat.id, chatsDir);
  if (title) chat.title = title;
  else if (prev?.title) chat.title = prev.title;
  if (order !== undefined && Number.isFinite(+order)) chat.order = +order;
  else if (prev?.order !== undefined) chat.order = prev.order;
  if (!chat.source && prev?.source) chat.source = prev.source;
  if (ifChanged && prev && contentSignature(prev) === contentSignature(chat)) return null;
  const images = await embedImages(chat, { log: quiet(console.log) });
  if (images.total) console.log(`  images: ${images.embedded}/${images.total} embedded`);
  const { slug, file } = saveChat(chat, chatsDir);
  const widgets = chat.turns.flatMap((t) => t.blocks).filter((b) => b.type === 'dil').length;
  const grew = prev ? ` (+${chat.turns.length - prev.turns.length} turns)` : '';
  console.log(`✓ ${isLocked() ? 'chat' : chat.title}  →  ${file}  (${chat.turns.length} turns, ${widgets} rich blocks)${grew}`);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `slug=${slug}\n`);
  return { slug, file };
}

const redact = (input, e) => `✗ ${isLocked() ? 'link' : input}: ${e.message.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi, '<id>')}`;

async function cmdAdd(inputs) {
  const chatsDir = flag('chats', 'chats');
  const title = flag('title');
  const order = flag('order');
  if (!inputs.length) {
    console.error('Usage: chat-mirror add <share-link | file.json> [...]');
    process.exit(2);
  }
  let failed = 0;
  for (const input of inputs.flatMap((s) => s.split(/[\s,]+/)).filter(Boolean)) {
    try {
      await archive(input, { chatsDir, title, order });
    } catch (e) {
      failed++;
      console.error(redact(input, e));
    }
  }
  if (failed) process.exit(1);
}

/**
 * Re-fetch every archived chat that came from a share link and save the ones whose
 * content changed (ChatGPT → Share → "Update link" after continuing a chat). Title and
 * library position are kept. A chat that can no longer be fetched is left as it is.
 */
async function cmdRefresh() {
  const chatsDir = flag('chats', 'chats');
  let changed = 0;
  let failed = 0;
  let checked = 0;
  for (const { file } of listChats(chatsDir)) {
    let source;
    try {
      source = readChat(file).source;
    } catch (e) {
      console.error(`✗ ${file}: ${e.message}`);
      failed++;
      continue;
    }
    if (!/^https:\/\/chatgpt\.com\/share\//.test(source || '')) continue;
    checked++;
    try {
      if (await archive(source, { chatsDir, ifChanged: true })) changed++;
      else console.log(`= ${file} unchanged`);
    } catch (e) {
      failed++;
      console.error(redact(source, e));
    }
    await new Promise((r) => setTimeout(r, 1500)); // be gentle with chatgpt.com
  }
  console.log(`Refreshed ${checked} chat(s): ${changed} changed, ${failed} failed`);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `changed=${changed}\n`);
}

async function cmdBuild() {
  const out = flag('out', 'site');
  const password = flag('password', process.env.CHAT_MIRROR_PASSWORD || '');
  const { buildSite } = await import('../src/build.mjs');
  await buildSite({ out, password, chatsDir: flag('chats', 'chats') });
}

function cmdServe() {
  const out = path.resolve(flag('out', 'site'));
  const port = Number(flag('port', 4173));
  const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png' };
  http
    .createServer((req, res) => {
      let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      if (p.endsWith('/')) p += 'index.html';
      const file = path.join(out, p);
      if (!file.startsWith(out) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        res.writeHead(404).end('not found');
        return;
      }
      res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' });
      fs.createReadStream(file).pipe(res);
    })
    .listen(port, () => console.log(`Serving ${out} at http://localhost:${port}/`));
}

function cmdList() {
  for (const { file } of listChats()) {
    const c = readChat(file);
    console.log(`${file}\t${c.title}\t${c.turns.length} turns\t${c.source || ''}`);
  }
}

function cmdRemove(keys) {
  for (const key of keys) {
    const hit = listChats().find(({ file }) => file.includes(key) || readChat(file).id === key || file.includes(key.slice(0, 8)));
    if (!hit) {
      console.error(`No chat matching ${key}`);
      process.exitCode = 1;
      continue;
    }
    fs.rmSync(hit.file);
    console.log(`Removed ${hit.file}`);
  }
}

function cmdRekey() {
  const next = process.env.CHAT_MIRROR_PASSWORD || '';
  const old = process.env.OLD_PASSWORD ?? '';
  for (const { file } of listChats()) {
    process.env.CHAT_MIRROR_PASSWORD = old;
    const chat = readChat(file);
    process.env.CHAT_MIRROR_PASSWORD = next;
    fs.rmSync(file);
    const { file: out } = saveChat(chat);
    console.log(`${file} -> ${out}`);
  }
}

switch (cmd) {
  case 'rekey':
    cmdRekey();
    break;
  case 'add':
    await cmdAdd(rest);
    break;
  case 'refresh':
    await cmdRefresh();
    break;
  case 'build':
    await cmdBuild();
    break;
  case 'serve':
    cmdServe();
    break;
  case 'list':
    cmdList();
    break;
  case 'remove':
  case 'rm':
    cmdRemove(rest);
    break;
  default:
    usage();
    process.exit(cmd ? 2 : 0);
}
