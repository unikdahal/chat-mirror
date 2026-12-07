import hljs from 'highlight.js';
import katex from 'katex';
import MarkdownIt from 'markdown-it';
import table from 'markdown-it/lib/rules_block/table.mjs';
import linkify from 'markdown-it/lib/rules_inline/linkify.mjs';
import text from 'markdown-it/lib/rules_inline/text.mjs';

const md = new MarkdownIt({ html: false, linkify: true });
const { escapeHtml, unescapeAll } = md.utils;

const plainLanguages = new Set(['plain', 'plaintext', 'text', 'txt']);
const autoLanguages = [
  'bash', 'c', 'cpp', 'css', 'diff', 'go', 'ini', 'java', 'javascript', 'json',
  'markdown', 'python', 'ruby', 'rust', 'sql', 'typescript', 'xml', 'yaml',
];
const maxAutoHighlightSize = 4_096;
const puaCharacters = /[\uE200-\uE2FF]/g;
const markerStart = '\uE200';
const markerEnd = '\uE201';
const markerSeparator = '\uE202';

export function renderCode(code, lang) {
  const name = lang?.trim().toLowerCase() || '';
  if (plainLanguages.has(name)) return { lang: 'plaintext', html: escapeHtml(code) };
  if (/^[a-z0-9_+.-]+$/.test(name) && hljs.getLanguage(name)?.name) {
    return { lang: name, html: hljs.highlight(code, { language: name, ignoreIllegals: true }).value };
  }
  if (code.length <= maxAutoHighlightSize && code.trim()) {
    const result = hljs.highlightAuto(code, autoLanguages);
    return { lang: result.language || 'plaintext', html: result.value };
  }
  return { lang: 'plaintext', html: escapeHtml(code) };
}

export function renderMath(tex, display = false) {
  return katex.renderToString(tex, {
    displayMode: display,
    output: 'htmlAndMathml',
    throwOnError: false,
    strict: 'ignore',
  });
}

function findMathEnd(source, start, max, opening) {
  const slash = opening[0] === '\\';
  const single = opening === '$';
  const closing = opening === '\\(' ? '\\)' : opening === '\\[' ? '\\]' : opening;
  let delimiters;
  if (slash) delimiters = /\\[\\()[\]]/g;
  else if (single) delimiters = /\\[^\n]|\n|\$+/g;
  else delimiters = /\\[\s\S]|\$+/g;
  delimiters.lastIndex = start;

  for (let match; (match = delimiters.exec(source)) && match.index < max;) {
    const [delimiter] = match;
    if (match.index + delimiter.length > max) break;
    if (delimiter === closing) return match.index;
    if (delimiter === opening || (single && (delimiter === '\n' || delimiter.startsWith('$')))) break;
  }
  return -1;
}

function blockMath(state, startLine, endLine, silent) {
  const start = state.bMarks[startLine] + state.tShift[startLine];
  const open = state.src.slice(start, start + 2);
  if (open !== '\\[' && open !== '$$') return false;
  if (state.sCount[startLine] - state.blkIndent >= 4 || (open === '$$' && state.src[start + 2] === '$')) {
    return false;
  }

  const startEnd = state.eMarks[startLine];
  const firstLine = state.src.slice(start + 2, startEnd);
  let close = findMathEnd(firstLine, 0, firstLine.length, open);
  let closeLine = startLine;
  let tex;
  if (close >= 0) {
    if (firstLine.slice(close + 2).trim()) return false;
    tex = firstLine.slice(0, close);
  } else {
    for (closeLine = startLine + 1; closeLine < endLine; closeLine++) {
      if (!state.isEmpty(closeLine) && state.sCount[closeLine] < state.blkIndent) return false;
      const from = state.bMarks[closeLine] + state.tShift[closeLine];
      const line = state.src.slice(from, state.eMarks[closeLine]);
      if (open === '\\[' && line.startsWith(open)) return false;
      close = findMathEnd(line, 0, line.length, open);
      if (close < 0) continue;
      if (line.slice(close + 2).trim()) return false;
      const middle = state.getLines(startLine + 1, closeLine, state.blkIndent, true);
      tex = firstLine + '\n' + middle + line.slice(0, close);
      break;
    }
    if (close < 0) return false;
  }

  if (!tex.trim()) return false;
  if (silent) return true;
  state.line = closeLine + 1;
  const token = state.push('math_block', 'div', 0);
  token.content = tex.trim();
  token.map = [startLine, state.line];
  return true;
}

function inlineMath(state, silent) {
  const { src, pos, posMax } = state;
  const first = src[pos];
  if (first !== '$' && first !== '\\') return false;
  const pair = src.slice(pos, pos + 2);
  let opening;
  if (pair === '\\(' || pair === '\\[' || pair === '$$') {
    if (pair === '$$' && (src[pos - 1] === '$' || src[pos + 2] === '$')) return false;
    opening = pair;
  } else if (first === '$' && src[pos - 1] !== '$' && !/\s/.test(src[pos + 1] || ' ')) {
    opening = '$';
  } else {
    return false;
  }

  const start = pos + opening.length;
  const end = findMathEnd(src, start, posMax, opening);
  if (end <= start) return false;

  // A closing dollar must touch the expression and cannot introduce another price.
  if (opening === '$' && (/\s/.test(src[end - 1]) || /[0-9]/.test(src[end + 1] || ''))) return false;
  if (!silent) {
    const token = state.push('math_inline', 'span', 0);
    token.content = src.slice(start, end);
    token.meta = { display: opening === '$$' || opening === '\\[', start, end };
  }
  state.pos = end + opening.length;
  return true;
}

md.block.ruler.before('table', 'chat_math', blockMath, {
  alt: ['paragraph', 'reference', 'blockquote'],
});
md.inline.ruler.before('escape', 'chat_math', inlineMath);
md.renderer.rules.math_block = (tokens, i) => '<div class="md-math-display">' +
  renderMath(tokens[i].content, true) + '</div>\n';
md.renderer.rules.math_inline = (tokens, i) => {
  const { content, meta: { display } } = tokens[i];
  const html = renderMath(content, display);
  return display ? '<span class="md-math-display">' + html + '</span>' : html;
};

function mathAwareTable(state, startLine, endLine, silent) {
  if (startLine + 1 >= endLine) return false;
  const { src, bMarks, tShift, eMarks } = state;
  const separator = src.slice(bMarks[startLine + 1] + tShift[startLine + 1], eMarks[startLine + 1]);
  if (!/^[|:-][|: \t-]*$/.test(separator)) return false;

  const parts = [];
  const placeholder = '\u0001';
  let unmodified = 0;
  for (let row = startLine; row < endLine && !state.isEmpty(row); row++) {
    if (state.sCount[row] < state.blkIndent) break;
    if (row === startLine + 1) continue;
    const offset = bMarks[row] + tShift[row];
    const line = src.slice(offset, eMarks[row]);
    if (!line.includes('|') || !/\\[[(]|\$/.test(line)) continue;
    const tokens = [];
    md.inline.parse(line, md, state.env, tokens);
    for (const token of tokens) {
      if (token.type !== 'math_inline' || !token.content.includes('|')) continue;
      const { start, end } = token.meta;
      parts.push(src.slice(unmodified, offset + start), token.content.replaceAll('|', placeholder));
      unmodified = offset + end;
    }
  }

  if (!parts.length || src.includes(placeholder)) return table(state, startLine, endLine, silent);
  parts.push(src.slice(unmodified));
  const firstToken = state.tokens.length;
  // Preserve source offsets while hiding the TeX pipes from GFM's cell splitter.
  state.src = parts.join('');
  try {
    return table(state, startLine, endLine, silent);
  } finally {
    state.src = src;
    for (let i = firstToken; i < state.tokens.length; i++) {
      const token = state.tokens[i];
      if (token.type === 'inline') token.content = token.content.replaceAll(placeholder, '|');
    }
  }
}

md.block.ruler.at('table', mathAwareTable, { alt: ['paragraph', 'reference'] });

function stripTracking(url) {
  const query = url.indexOf('?');
  const hash = url.indexOf('#');
  if (query === -1 || (hash !== -1 && hash < query)) return url;

  const params = url.slice(query + 1, hash === -1 ? url.length : hash);
  const segments = params.split('&');
  const kept = segments.filter((segment) => {
    const key = new URLSearchParams(segment).keys().next().value;
    return !/^utm_/i.test(key);
  });
  if (kept.length === segments.length) return url;
  const suffix = hash === -1 ? '' : url.slice(hash);
  return url.slice(0, query) + (kept.some(Boolean) ? '?' + kept.join('&') : '') + suffix;
}

function citationItem(item) {
  let url = '';
  let host = '';
  try {
    const parsed = new URL(item.url);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      url = stripTracking(parsed.href);
      host = parsed.hostname;
    }
  } catch {
    // An item can be a source without a public URL.
  }
  return { url, label: item.label || host || item.title || 'Source', title: item.title };
}

function resolveMarker(match, refs) {
  const ref = refs.get(match);
  if (ref?.type === 'hidden') return null;
  if (ref?.items?.length) {
    return { items: ref.items.filter(Boolean).map(citationItem), text: ref.alt || '' };
  }

  if (match.startsWith(markerStart) && match.endsWith(markerEnd)) {
    const marker = match.slice(1, -1);
    const separator = marker.indexOf(markerSeparator);
    const name = marker.slice(0, separator === -1 ? marker.length : separator);
    const payload = marker.slice(separator + 1);
    if (name === 'entity') {
      try {
        const data = JSON.parse(payload);
        if (Array.isArray(data) && typeof data[1] === 'string') return { text: data[1] };
      } catch {
        // The display text is unavailable when the entity payload is incomplete.
      }
    }
    if (name === 'url') {
      const [label, url] = payload.split(markerSeparator);
      if (label && url) return { link: citationItem({ url, label }) };
    }
  }
  return ref?.alt ? { text: ref.alt } : null;
}

function referencePattern(refs) {
  const markers = /\uE200[^\uE200\uE201\n]*\uE201|[\uE200-\uE2FF]/;
  if (!refs.size) return new RegExp(markers, 'g');
  const exact = [...refs.keys()].sort((a, b) => b.length - a.length)
    .map((match) => match.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp([...exact, markers.source].join('|'), 'g');
}

const inlineReferences = new WeakMap();

function nextReference(state) {
  let references = inlineReferences.get(state);
  if (!references) {
    const { pattern } = state.env;
    references = { matches: [...state.src.matchAll(pattern)], cursor: 0 };
    inlineReferences.set(state, references);
  }

  // Markdown-it can rewind while looking for the end of a link label.
  const { matches } = references;
  while (references.cursor > 0 && matches[references.cursor - 1].index >= state.pos) {
    references.cursor--;
  }
  while (matches[references.cursor]?.index < state.pos) references.cursor++;
  const next = matches[references.cursor];
  return next && next.index + next[0].length <= state.posMax ? next : undefined;
}

function inlineHighlight(state, silent) {
  const references = inlineReferences.get(state);
  if (references.highlightEnd === undefined ||
      (references.highlightEnd !== -1 && references.highlightEnd <= state.pos)) {
    references.highlightEnd = state.src.indexOf('\uE204', state.pos + 1);
  }
  const end = references.highlightEnd;
  if (end === -1 || end >= state.posMax) return false;

  if (!silent) {
    const max = state.posMax;
    state.push('highlight_open', 'mark', 1).attrSet('class', 'md-highlight');
    state.pos++;
    state.posMax = end;
    state.md.inline.tokenize(state);
    state.posMax = max;
    state.push('highlight_close', 'mark', -1);
  }
  state.pos = end + 1;
  return true;
}

md.inline.ruler.at('text', (state, silent) => {
  const next = nextReference(state);
  if (!next) return text(state, silent);

  if (next.index > state.pos) {
    const max = state.posMax;
    state.posMax = next.index;
    const consumed = text(state, silent);
    state.posMax = max;
    return consumed;
  }

  const [match] = next;
  if (match === '\uE203' && !state.env.refs.has(match) && inlineHighlight(state, silent)) return true;
  if (!silent) {
    const content = resolveMarker(match, state.env.refs);
    if (content) {
      const token = state.push('chat_reference', '', 0);
      token.meta = { ...content, insideLink: state.linkLevel > 0 };
    }
  }
  state.pos += next[0].length;
  return true;
});

md.inline.ruler.at('linkify', (state, silent) => {
  if (state.src[state.pos] !== ':') return false;
  const next = nextReference(state);
  if (!next) return linkify(state, silent);

  // The URL scanner reads the source directly, so stop it before any citation.
  const { src, posMax } = state;
  state.src = src.slice(0, next.index);
  state.posMax = next.index;
  try {
    return linkify(state, silent);
  } finally {
    state.src = src;
    state.posMax = posMax;
  }
});

const linkAttributes = ' target="_blank" rel="noopener noreferrer"';

function sourceLink(url, html, classes = '') {
  return url
    ? '<a' + classes + ' href="' + escapeHtml(url) + '"' + linkAttributes + '>' + html + '</a>'
    : '<span' + classes + '>' + html + '</span>';
}

md.renderer.rules.chat_reference = (tokens, i) => {
  const { items, text, link, insideLink } = tokens[i].meta;
  if (link) return sourceLink(insideLink ? '' : link.url, escapeHtml(link.label));
  if (!items?.length) return escapeHtml(text);
  const first = items[0];
  const extra = items.length > 1 ? '<span class="md-cite-count">+' + (items.length - 1) + '</span>' : '';
  if (insideLink) return '<span class="md-cite">' + escapeHtml(first.label) + extra + '</span>';

  const sources = items.map(({ url, label, title }) => {
    const description = escapeHtml(title || label);
    const details = (title && title !== label ? '<span>' + escapeHtml(label) + '</span>' : '') +
      (url ? '<span class="md-cite-url">' + escapeHtml(url) + '</span>' : '');
    return '<span role="listitem">' + sourceLink(url, description + details, ' class="md-cite-source"') + '</span>';
  }).join('');
  const chip = sourceLink(first.url, escapeHtml(first.label) + extra, ' class="md-cite-link"');
  return '<span class="md-cite"' + (first.url ? '' : ' tabindex="0"') + '>' + chip +
    '<span class="md-cite-popover" role="list" aria-label="Citation sources">' + sources + '</span></span>';
};

md.renderer.rules.link_open = (tokens, i, options, env, renderer) => {
  const token = tokens[i];
  token.attrSet('href', stripTracking(token.attrGet('href')));
  token.attrSet('target', '_blank');
  token.attrSet('rel', 'noopener noreferrer');
  return renderer.renderToken(tokens, i, options);
};

function codeCard(code, requested) {
  const { lang, html } = renderCode(code, requested);
  const label = requested || (lang !== 'plaintext' ? lang : 'text');
  return '<div class="md-code"><div class="md-code-head"><span>' + escapeHtml(label) +
    '</span><button class="md-copy" type="button" data-copy>Copy</button></div>' +
    '<pre><code class="hljs language-' + escapeHtml(lang) + '">' + html + '</code></pre></div>\n';
}

md.renderer.rules.fence = (tokens, i) => {
  const { content, info } = tokens[i];
  return codeCard(content, unescapeAll(info).trim().split(/\s+/, 1)[0]);
};
md.renderer.rules.code_block = (tokens, i) => codeCard(tokens[i].content, 'text');
md.renderer.rules.table_open = () => '<div class="md-table" tabindex="0" role="region" aria-label="Scrollable table"><table>\n';
md.renderer.rules.table_close = () => '</table></div>\n';

md.core.ruler.before('inline', 'chat_tasks', (state) => {
  const { tokens } = state;
  for (let i = 2; i < tokens.length; i++) {
    const inline = tokens[i];
    if (inline.type !== 'inline' || tokens[i - 1].type !== 'paragraph_open' ||
        tokens[i - 2].type !== 'list_item_open') continue;
    const marker = /^\[([ xX])\](?:[ \t]+|$)/.exec(inline.content);
    if (!marker) continue;

    tokens[i - 2].attrJoin('class', 'md-task');
    const checkbox = new state.Token('task_checkbox', 'input', 0);
    checkbox.meta = marker[1] !== ' ';
    inline.children.push(checkbox);
    inline.content = inline.content.slice(marker[0].length);
  }
});

md.renderer.rules.task_checkbox = (tokens, i) => '<input class="md-task-checkbox" type="checkbox" disabled' +
  (tokens[i].meta ? ' checked aria-label="Completed task"' : ' aria-label="Incomplete task"') + '> ';

export function renderMarkdown(text, { refs = [], plain = false } = {}) {
  if (plain) return '<div class="md-user">' + escapeHtml(text) + '</div>';
  const matches = new Map();
  for (const ref of refs) {
    if (ref?.match) matches.set(ref.match.replace(/\r\n?/g, '\n'), ref);
  }
  const env = { refs: matches, pattern: referencePattern(matches) };
  return md.render(text, env).replace(puaCharacters, '');
}
