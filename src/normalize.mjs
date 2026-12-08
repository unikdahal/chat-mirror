// Turns a raw `backend-api/share/<id>` payload into the compact archive format
// the site builder consumes (see docs/FORMAT.md). Everything the viewer does not
// need (search dumps, tool output, system prompts, internal ids) is dropped.

import { recoverDroppedBody, recoverDroppedDeclarations, restoreLiteralBraces } from './dil/recover.mjs';

const FENCE_RE = /^([ \t]*)(`{3,}|~{3,})([^\n`]*)\n([\s\S]*?)\n\1\2[ \t]*$/gm;

/** Extract fenced code blocks from markdown in document order. */
export function extractFences(md) {
  const out = [];
  if (!md) return out;
  FENCE_RE.lastIndex = 0;
  let m;
  while ((m = FENCE_RE.exec(md))) {
    out.push({ lang: (m[3] || '').trim().split(/\s+/)[0] || '', code: m[4] });
  }
  return out;
}

/** Markdown ATX headings (levels 1-3) outside code fences, cleaned for display. */
export function extractHeadings(md) {
  const out = [];
  let fence = null;
  for (const line of String(md || '').split('\n')) {
    const f = line.match(/^\s*(`{3,}|~{3,})/);
    if (f) {
      if (!fence) fence = f[1][0];
      else if (f[1][0] === fence) fence = null;
      continue;
    }
    if (fence) continue;
    const m = line.match(/^(#{1,3})\s+(.+?)\s*#*\s*$/);
    if (!m) continue;
    const text = m[2]
      .replace(/<[^>]+>/g, '')
      .replace(/\\([\\`*_{}\[\]()#+\-.!|])/g, '$1')
      .replace(/[*_`]/g, '')
      .trim();
    if (text) out.push({ level: m[1].length, text });
  }
  return out;
}

const textOf = (content) =>
  (content?.parts || []).filter((p) => typeof p === 'string').join('\n');

/** Keep only what the viewer needs from a component result (Cite, Link, FileCite...). */
function slimComponent(r) {
  const s = r?.state || {};
  switch (r?.componentName) {
    case 'Cite':
      return {
        name: 'Cite',
        items: (s.items || []).map((i) => ({
          url: stripTracking(i.url),
          title: i.title || null,
          label: i.source_label || null,
          snippet: i.snippet || null,
        })),
      };
    case 'Link':
      return { name: 'Link', url: stripTracking(s.url), title: s.title || null, domain: s.domain || null };
    case 'FileCite':
      return {
        name: 'FileCite',
        file: s.file_name || null,
        pages:
          s.file_action_payload?.page_range_start != null
            ? [s.file_action_payload.page_range_start, s.file_action_payload.page_range_end]
            : null,
      };
    case 'AsyncImage':
    case 'AsyncImageGroup':
      // Image search results. `src` is remote here; `add` embeds it (see src/images.mjs).
      return {
        name: r.componentName,
        layout: s.layout || null,
        images: (s.images || []).slice(0, 12).map((im) => ({
          src: im.thumbnail_url || im.content_url || im.original_content_url || null,
          // Fallbacks tried by embedImages; dropped once embedded.
          alts: [im.content_url, im.original_content_url].filter((u) => u && u !== im.thumbnail_url),
          alt: im.title || im.image_search_query || '',
          page: stripTracking(im.url) || null,
          w: im.thumbnail_size?.width || im.content_size?.width || null,
          h: im.thumbnail_size?.height || im.content_size?.height || null,
        })).filter((im) => im.src),
      };
    case 'MemoryCite':
      // Never export memory contents.
      return { name: 'MemoryCite' };
    default:
      return { name: r?.componentName || 'Unknown' };
  }
}

export function stripTracking(url) {
  if (!url || typeof url !== 'string') return url;
  try {
    const u = new URL(url);
    for (const k of [...u.searchParams.keys()]) if (/^utm_/.test(k)) u.searchParams.delete(k);
    return u.toString();
  } catch {
    return url;
  }
}

/** Slim content_references used by plain markdown messages (no DIL). */
function slimRefs(refs) {
  if (!Array.isArray(refs)) return [];
  const out = [];
  for (const r of refs) {
    if (!r || !r.matched_text) continue;
    if (r.type === 'hidden') {
      out.push({ type: 'hidden', match: r.matched_text });
      continue;
    }
    if (r.type === 'client_defined_widget') continue;
    const items = (r.items || []).map((i) => ({
      url: stripTracking(i.url),
      title: i.title || null,
      label: i.attribution || i.source_label || null,
      snippet: i.snippet || null,
    }));
    const sources = (r.sources || []).map((i) => ({ url: stripTracking(i.url), title: i.title || null, label: i.attribution || null }));
    out.push({
      type: r.type, // grouped_webpages, sources_footnote, image_v2, ...
      match: r.matched_text,
      alt: r.alt || null,
      items: items.length ? items : sources,
    });
  }
  return out;
}

// Source text of every DIL message in the chat being normalized (see recoverDroppedDeclarations).
let chatSource = '';

function dilBlock(msg) {
  const md = msg.metadata;
  const dil = md.model_dil_v2;
  const results = dil.appData?.opGenui?.componentResults || {};
  const components = {};
  for (const [id, r] of Object.entries(results)) components[id] = slimComponent(r);
  const fences = extractFences(textOf(msg.content));
  const cdw = {};
  for (const [id, w] of Object.entries(dil.clientDefinedWidgets || {})) {
    if (typeof w?.refIndex === 'number') cdw[id] = w.refIndex;
  }
  // Declarations ChatGPT's compiler dropped over a model typo (widget renders empty there).
  const source = textOf(msg.content);
  const { code: withBody, recovered: body } = recoverDroppedBody(dil.code, source);
  const { code: withData, recovered: data } = recoverDroppedDeclarations(withBody, source, chatSource);
  const recovered = [...body, ...data];
  const { code } = restoreLiteralBraces(withData, source);
  return {
    type: 'dil',
    code,
    recovered: recovered.length ? recovered : undefined,
    constants: dil.constants || {},
    components,
    codeBlocks: fences,
    cdw,
    fallbackMarkdown: dil.fallbackMarkdown || textOf(msg.content),
    headings: extractHeadings(textOf(msg.content)),
  };
}

function isVisibleAssistantText(msg) {
  const md = msg.metadata || {};
  return (
    msg.author?.role === 'assistant' &&
    msg.content?.content_type === 'text' &&
    (msg.recipient == null || msg.recipient === 'all') &&
    !md.is_visually_hidden_from_conversation
  );
}

function userBlocks(msg) {
  const blocks = [];
  const atts = msg.metadata?.attachments || [];
  if (atts.length) {
    blocks.push({ type: 'attachments', files: atts.map((a) => ({ name: a.name, mime: a.mime_type || null, size: a.size || null })) });
  }
  const parts = msg.content?.parts || [];
  for (const p of parts) {
    if (typeof p === 'string') {
      if (p.trim()) blocks.push({ type: 'markdown', text: p, refs: [], plain: true });
    } else if (p && p.content_type === 'image_asset_pointer') {
      blocks.push({ type: 'image', pointer: p.asset_pointer, width: p.width, height: p.height, src: null });
    }
  }
  return blocks;
}

function assistantBlocks(msg) {
  const md = msg.metadata || {};
  if (md.model_dil_v2?.code) return [dilBlock(msg)];
  const blocks = [];
  for (const p of msg.content?.parts || []) {
    if (typeof p === 'string') {
      if (p.trim()) blocks.push({ type: 'markdown', text: p, refs: slimRefs(md.content_references) });
    } else if (p && p.content_type === 'image_asset_pointer') {
      blocks.push({ type: 'image', pointer: p.asset_pointer, width: p.width, height: p.height, src: null });
    }
  }
  return blocks;
}

/**
 * @param {object} share raw share payload
 * @param {{sourceUrl?: string}} opts
 */
export function normalizeShare(share, opts = {}) {
  const mapping = share.mapping || {};
  // Active branch only: walk current_node -> root.
  const path = [];
  for (let cur = share.current_node; cur && mapping[cur]; cur = mapping[cur].parent) path.push(cur);
  path.reverse();
  chatSource = path
    .map((id) => mapping[id].message)
    .filter((m) => m?.metadata?.model_dil_v2?.code)
    .map((m) => textOf(m.content))
    .join('\n');

  /** turns: [{role, id, time, model, blocks:[], activity:[]}] */
  const turns = [];
  let turn = null;
  const newTurn = (role, msg) => {
    turn = { role, id: msg.id, time: msg.create_time || null, model: null, blocks: [], activity: [] };
    turns.push(turn);
    return turn;
  };

  for (const id of path) {
    const msg = mapping[id].message;
    if (!msg) continue;
    const role = msg.author?.role;
    const md = msg.metadata || {};
    const ct = msg.content?.content_type;

    if (role === 'user') {
      if (md.is_visually_hidden_from_conversation) continue;
      const blocks = userBlocks(msg);
      if (!blocks.length) continue;
      newTurn('user', msg).blocks.push(...blocks);
      continue;
    }
    if (role !== 'assistant') continue; // system + tool output never shown

    const t = turn && turn.role === 'assistant' ? turn : newTurn('assistant', msg);
    if (md.model_slug && !t.model) t.model = md.model_slug;

    if (ct === 'thoughts') {
      for (const th of msg.content.thoughts || []) {
        if (th.summary || th.content) t.activity.push({ kind: 'thought', summary: th.summary || '', text: th.content || '' });
      }
      continue;
    }
    if (ct === 'reasoning_recap') {
      t.activity.push({ kind: 'recap', summary: msg.content.content || '' });
      continue;
    }
    if (role === 'assistant' && ct === 'text' && msg.recipient === 'web.run' && md.search_queries?.length) {
      t.activity.push({ kind: 'search', summary: md.search_queries.map((q) => q.q || q).join(' · ') });
      continue;
    }
    if (!isVisibleAssistantText(msg)) continue;
    const blocks = assistantBlocks(msg);
    if (blocks.length) {
      for (const b of blocks) b.channel = msg.channel || null; // 'commentary' = preamble, 'final' = answer
      t.blocks.push(...blocks);
    }
  }

  // Drop assistant turns that ended up with nothing visible.
  const cleaned = turns.filter((t) => t.blocks.length || (t.role === 'assistant' && t.activity.length));

  return {
    format: 'chat-mirror/1',
    id: share.conversation_id,
    title: share.title || 'Untitled chat',
    created: share.create_time || null,
    updated: share.update_time || null,
    model: share.default_model_slug || null,
    source: opts.sourceUrl || null,
    exportedAt: new Date().toISOString(),
    turns: cleaned,
  };
}
