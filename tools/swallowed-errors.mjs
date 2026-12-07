// Lists errors that DIL programs swallow via __dilSafe (render shows blanks instead).
// Usage: node tools/swallowed-errors.mjs <share.json>...
import fs from 'node:fs';
import { renderToString } from 'preact-render-to-string';
import { normalizeShare } from '../src/normalize.mjs';
import { buildDil } from '../src/dil/host.js';
import { primitives } from '../src/dil/primitives.js';
import '../src/dil/server-tex.mjs';

const SAFE = 'function __dilSafe(evaluate,failureValue){try{return evaluate()}catch{return failureValue}}';
for (const file of process.argv.slice(2)) {
  const chat = normalizeShare(JSON.parse(fs.readFileSync(file, 'utf8')));
  const seen = new Map();
  let w = 0;
  for (const block of chat.turns.flatMap((t) => t.blocks).filter((b) => b.type === 'dil')) {
    w++;
    const code = block.code.replace(SAFE, `function __dilSafe(evaluate,failureValue){try{return evaluate()}catch(e){globalThis.__swallow(e);return failureValue}}`);
    globalThis.__swallow = (e) => { const k = `w${w}: ${e.message}`; seen.set(k, (seen.get(k) || 0) + 1); };
    try { renderToString(buildDil({ ...block, code }, primitives)); } catch (e) { seen.set(`w${w}: RENDER CRASH ${e.message}`, 1); }
  }
  console.log(`${file}: ${seen.size ? '' : 'clean'}`);
  for (const [k, n] of seen) console.log(`  ${k} ×${n}`);
}
