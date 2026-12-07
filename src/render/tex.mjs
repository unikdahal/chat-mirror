// KaTeX with repairs for TeX the model writes but KaTeX rejects. Shared by markdown
// and DIL <math>. Never returns KaTeX's red error markup: a formula that still fails
// is shown as plain text in the normal ink.
import katex from 'katex';

const COMBINING_OVERLINE = /((?:[A-Za-z0-9]̅)+)/g; // "M̅", "C̅S̅" (active-low signals)

/** Model-isms → valid TeX. Exported for tests. */
export function repairTex(tex) {
  return tex
    .replace(COMBINING_OVERLINE, (run) => `\\overline{${run.replace(/̅/g, '')}}`)
    .replace(/̅/g, '') // stray combining overline on something else
    // 'A' (a quoted character) parses as a dangling prime; show it as text.
    .replace(/(^|[^\w\\}])'([^'\s\\{}]{1,8})'/g, (_, pre, ch) => `${pre}\\text{'${ch}'}`);
}

const escapeHtml = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

export function texToHtml(tex, { display = false, output = 'htmlAndMathml' } = {}) {
  const source = String(tex ?? '');
  for (const candidate of [source, repairTex(source)]) {
    try {
      return katex.renderToString(candidate, { displayMode: display, output, throwOnError: true, strict: 'ignore' });
    } catch {
      // try the next candidate
    }
  }
  return `<span class="tex-fallback" title="Formula shown as written">${escapeHtml(source)}</span>`;
}
