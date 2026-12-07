import assert from 'node:assert/strict';
import test from 'node:test';
import { renderCode, renderMarkdown, renderMath } from '../src/render/markdown.mjs';

test('protects TeX before Markdown and renders display and inline math', () => {
  const text = String.raw`Consider \(x_i * y\) and $a_1$.

\[
x_{i_0} * y
\]

$$z_0^2$$

> \[
> q_i * r
> \]`;
  const html = renderMarkdown(text);
  assert.equal((html.match(/class="katex"/g) || []).length, 5);
  assert.equal((html.match(/class="katex-display"/g) || []).length, 3);
  assert.match(html, /<annotation encoding="application\/x-tex">x_i \* y<\/annotation>/);
  assert.match(html, /<annotation encoding="application\/x-tex">x_\{i_0\} \* y<\/annotation>/);
  assert.doesNotMatch(html, /\\[[(]|<em>|katex-error/);
  assert.match(renderMath('x_1', true), /<math .*display="block"/);
});

test('leaves currency and literal code untouched', () => {
  const html = renderMarkdown('Cost $5 and $10, or $20. Use `\\(x_1\\)` to show the delimiters.');
  assert.match(html, /Cost \$5 and \$10, or \$20\./);
  assert.match(html, /<code>\\\(x_1\\\)<\/code>/);
  assert.doesNotMatch(html, /class="katex"/);
});

test('renders exact references with a source chip and strips marker characters', () => {
  const citation = 'citeturn0search0turn0news3';
  const fileCitation = 'fileciteturn1file0';
  const refs = [
    {
      type: 'grouped_webpages', match: citation,
      items: [
        { url: 'https://first.example/docs?utm_source=chat&keep=1', title: 'First <page>' },
        { url: 'https://second.example/', title: 'Second page', label: 'The second site' },
      ],
    },
    { type: 'grouped_webpages', match: fileCitation, items: [{ url: 'https://file.example/', label: 'Notes' }] },
  ];
  const html = renderMarkdown('Sources' + citation + fileCitation + '  on the subject.', { refs });
  assert.match(html, /class="md-cite"/);
  assert.match(html, /href="https:\/\/first\.example\/docs\?keep=1" target="_blank" rel="noopener noreferrer">first.example/);
  assert.match(html, /class="md-cite-count">\+1/);
  assert.match(html, /class="md-cite-popover".*First &lt;page&gt;.*Second page.*The second site/);
  assert.match(html, />Notes<\/a>/);
  assert.doesNotMatch(html, /[\uE200-\uE2FF]|turn0search0|turn1file0|utm_source/);
  const afterUrl = renderMarkdown('https://example.test/path' + citation, { refs });
  assert.match(afterUrl, /href="https:\/\/example\.test\/path".*<\/a><span class="md-cite">/);
});

test('removes hidden refs, parses entity fallback, and keeps highlights balanced', () => {
  const hidden = 'citesecret';
  const html = renderMarkdown(
    'Before' + hidden + ' after entity["book","A <book>"]. *Highlighted* Still visible.',
    { refs: [{ type: 'hidden', match: hidden }, { type: 'hidden', match: 'before deletion' }] },
  );
  assert.equal(html, '<p>Before after A &lt;book&gt;. <mark class="md-highlight"><em>Highlighted</em></mark> Still visible.</p>\n');
  assert.equal(renderMarkdown('before deletion and citemissing.', {
    refs: [{ type: 'hidden', match: 'before deletion' }],
  }), '<p> and .</p>\n');
  assert.equal(renderMarkdown('Unknown entityinvalid or filecitenone.'), '<p>Unknown  or .</p>\n');
});

test('escapes HTML and refuses unsafe citation URLs', () => {
  const marker = 'citeturn0';
  const html = renderMarkdown('<script>alert(1)</script> ' + marker, {
    refs: [{ match: marker, items: [{ url: 'javascript:alert(2)', label: '<custom label>' }] }],
  });
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /&lt;custom label&gt;/);
  assert.doesNotMatch(html, /<script|href="javascript:/);
});

test('cleans tracking from absolute and relative links', () => {
  const html = renderMarkdown('[Docs](https://example.test/p?utm_campaign=x&q=a%20b#section) ' +
    '[Local](/p?UTM_source=a#b)');
  assert.match(html, /href="https:\/\/example\.test\/p\?q=a%20b#section" target="_blank" rel="noopener noreferrer"/);
  assert.match(html, /href="\/p#b" target="_blank" rel="noopener noreferrer"/);
  assert.doesNotMatch(html, /utm_/i);
});

test('highlights fences and widget code, and caps auto-detection for long blocks', () => {
  const html = renderMarkdown('```js\nconst value = "<small>";\n```');
  assert.match(html, /class="md-code-head"><span>js<\/span><button class="md-copy" type="button" data-copy>Copy<\/button>/);
  assert.match(html, /class="hljs language-js"><span class="hljs-keyword">const<\/span>/);
  assert.match(html, /&lt;small&gt;/);
  const code = renderCode('{"ready": true}', 'unknown-language');
  assert.equal(code.lang, 'json');
  assert.match(code.html, /hljs-(?:attr|literal)/);
  const long = '<x>'.repeat(2_000);
  assert.deepEqual(renderCode(long), { lang: 'plaintext', html: '&lt;x&gt;'.repeat(2_000) });
});

test('wraps GFM tables and renders tasks in nested lists', () => {
  const html = renderMarkdown('| Header | Value |\n| :-- | --: |\n| Item | 5 |\n\n' +
    '- [x] Complete\n  - [ ] Pending\n- Ordinary');
  assert.match(html, /class="md-table".*<table>/);
  assert.match(html, /<td style="text-align:right">5<\/td>/);
  assert.match(html, /<li class="md-task"><input class="md-task-checkbox" type="checkbox" disabled checked/);
  assert.match(html, /<li class="md-task"><input class="md-task-checkbox" type="checkbox" disabled aria-label="Incomplete task"/);
  assert.match(html, /<li>Ordinary<\/li>/);
});

test('keeps TeX pipes inside their table cells', () => {
  const html = renderMarkdown(String.raw`| \(x|y\) | Description |
| --- | --- |
| \(\|x\|\) | Norm |`);
  assert.match(html, /<annotation encoding="application\/x-tex">x\|y<\/annotation>/);
  assert.match(html, /<annotation encoding="application\/x-tex">\\\|x\\\|<\/annotation>/);
  assert.match(html, /<td>Norm<\/td>/);
});

test('renders user text verbatim with HTML escaped', () => {
  const plain = '  # Heading\n\n- **item**\n<tag> & "text"  ';
  assert.equal(renderMarkdown(plain, { plain: true }),
    '<div class="md-user">  # Heading\n\n- **item**\n&lt;tag&gt; &amp; &quot;text&quot;  </div>');
});
