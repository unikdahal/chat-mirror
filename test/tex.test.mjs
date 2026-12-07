import assert from 'node:assert/strict';
import test from 'node:test';
import { repairTex, texToHtml } from '../src/render/tex.mjs';

test('combining overline becomes \\overline', () => {
  assert.equal(repairTex('I=IO/M̅'), 'I=IO/\\overline{M}');
  assert.equal(repairTex('C̅S̅=0'), '\\overline{CS}=0');
});

test('quoted characters become text', () => {
  assert.equal(repairTex("'A'=41H,\\quad 'a'=61H"), "\\text{'A'}=41H,\\quad \\text{'a'}=61H");
});

test('repaired formulas render without KaTeX errors; hopeless ones fall back to plain text', () => {
  for (const tex of ['I=IO/M̅', "'A'=41H,\\quad 'a'=61H", 'G1=1,\\quad G2A̅=0']) {
    const html = texToHtml(tex);
    assert.ok(!html.includes('katex-error') && html.includes('class="katex"'), tex);
  }
  const bad = texToHtml('\\frac{1}{');
  assert.ok(bad.includes('tex-fallback') && !bad.includes('#cc0000'));
  assert.ok(texToHtml("f'(x)=2x").includes('class="katex"')); // real primes untouched
});
