// Split an answer's HTML into a small head (what the first screens show) and the rest.
//
// Answers are mostly one widget root holding dozens of sections, so the cut is made
// between top-level nodes of the answer, or between the children of the first widget
// root (`.dl-root`) when the budget runs out inside it. The head stays well-formed
// (the widget root is closed); the client appends the remaining widget children back
// into that same root, then the remaining answer nodes, before the widget hydrates.
//
// Works on HTML this project generates (preact-render-to-string, markdown-it, KaTeX,
// highlight.js): quoted attributes, escaped text, no raw-text elements except <script>/<style>.

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);

/** Top-level nodes of `html` as [start, end) offsets (text runs included). */
function topLevel(html, from = 0, to = html.length) {
  const out = [];
  let depth = 0;
  let start = from;
  let i = from;
  const flushText = (until) => {
    if (depth === 0 && until > start && html.slice(start, until).trim()) out.push([start, until]);
  };
  while (i < to) {
    const lt = html.indexOf('<', i);
    if (lt < 0 || lt >= to) break;
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt);
      i = end < 0 ? to : end + 3;
      continue;
    }
    // find tag end, skipping quoted attribute values
    let j = lt + 1;
    let quote = null;
    for (; j < to; j++) {
      const c = html[j];
      if (quote) {
        if (c === quote) quote = null;
      } else if (c === '"' || c === "'") quote = c;
      else if (c === '>') break;
    }
    const tag = html.slice(lt + 1, j);
    const closing = tag.startsWith('/');
    const name = (closing ? tag.slice(1) : tag).match(/^[a-zA-Z][\w:-]*/)?.[0]?.toLowerCase() || '';
    const selfClosing = !closing && (tag.endsWith('/') || VOID.has(name));
    if (!closing && depth === 0) {
      flushText(lt);
      start = lt;
    }
    if (closing) {
      depth--;
      if (depth === 0) {
        out.push([start, j + 1]);
        start = j + 1;
      }
    } else if (selfClosing) {
      if (depth === 0) {
        out.push([lt, j + 1]);
        start = j + 1;
      }
    } else {
      depth++;
      if (name === 'script' || name === 'style') {
        const end = html.indexOf(`</${name}`, j);
        j = end < 0 ? to - 1 : end - 1;
      }
    }
    i = j + 1;
  }
  if (depth === 0) flushText(to);
  return out;
}

/**
 * @returns {{ head: string, widgetTail: string, tail: string } | null}  null = no useful split
 *   head        well-formed HTML to show first
 *   widgetTail  children to append into the head's last `.dl-root` (may be '')
 *   tail        answer nodes to append after it (may be '')
 */
export function splitAnswer(html, budget = 20000) {
  if (html.length < budget * 2) return null;
  const nodes = topLevel(html);
  let size = 0;
  for (let k = 0; k < nodes.length; k++) {
    const [s, e] = nodes[k];
    const node = html.slice(s, e);
    if (size + node.length <= budget) {
      size += node.length;
      continue;
    }
    if (/^<div class="dl-root"/.test(node)) {
      // Cut inside the widget root, between its children.
      const open = node.indexOf('>') + 1;
      const close = node.lastIndexOf('</div>');
      const kids = topLevel(node, open, close);
      let used = size + open;
      let cut = 0;
      while (cut < kids.length && (cut === 0 || used + (kids[cut][1] - kids[cut][0]) <= budget)) {
        used += kids[cut][1] - kids[cut][0];
        cut++;
      }
      if (cut >= kids.length) return k + 1 < nodes.length ? { head: html.slice(0, e), widgetTail: '', tail: html.slice(e) } : null;
      const headEnd = kids[cut - 1]?.[1] ?? open;
      return {
        head: html.slice(0, s) + node.slice(0, headEnd) + '</div>',
        widgetTail: node.slice(headEnd, close),
        tail: html.slice(e),
      };
    }
    if (k === 0) return null;
    return { head: html.slice(0, s), widgetTail: '', tail: html.slice(s) };
  }
  return null;
}
