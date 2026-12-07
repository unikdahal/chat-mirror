// Recover `{@body const NAME = <data>}` declarations that ChatGPT's DIL compiler
// silently dropped because the model wrote a small syntax slip inside the data
// (seen in the wild: `["q","a"},` — a `}` where `]` belongs). On chatgpt.com the
// widget then renders empty ("1/", blank flashcard). We find such declarations in
// the message source, repair mismatched closing brackets, and inject them back —
// but only when the repaired value parses AND evaluates on its own as plain data.

const PAIRS = { '[': ']', '{': '}', '(': ')' };
const CLOSERS = new Set([']', '}', ')']);

/**
 * Scan from `start` (an opening bracket) to its matching closer, string-aware.
 * Mismatched closers are rewritten to the expected one. Returns { end, text, fixes } or null.
 */
function scanBalanced(src, start, { closeAtNextBlock = false } = {}) {
  const out = [];
  const stack = [];
  let fixes = 0;
  for (let i = start; i < src.length; i++) {
    const ch = src[i];
    // A `{@body …` statement missing its final `}`: the next line starts another block or markup.
    if (closeAtNextBlock && ch === '\n' && stack.length === 1 && /^\s*(?:\{[@#/:]|<[A-Za-z/])/.test(src.slice(i + 1, i + 40))) {
      return { end: i, text: `${out.join('').trimEnd()}}`, fixes: fixes + 1 };
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      let j = i + 1;
      while (j < src.length && src[j] !== ch) {
        if (src[j] === '\\') j++;
        else if (ch !== '`' && src[j] === '\n') return null; // unterminated string
        j++;
      }
      out.push(src.slice(i, j + 1));
      i = j;
      continue;
    }
    if (PAIRS[ch]) {
      stack.push(PAIRS[ch]);
      out.push(ch);
      continue;
    }
    if (CLOSERS.has(ch)) {
      const want = stack.pop();
      if (!want) return null;
      // The outermost `{…}` of `{@body …}` must close with a real `}`; inner mismatches get repaired.
      if (ch !== want) {
        fixes++;
        out.push(want);
      } else out.push(ch);
      if (!stack.length) return { end: i, text: out.join(''), fixes };
      continue;
    }
    out.push(ch);
  }
  return null;
}

/** Code with string/template literal contents blanked, so identifiers inside text don't count. */
function stripStrings(code) {
  return code.replace(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g, (lit) =>
    // Template literals keep their ${…} expressions: those are code.
    lit[0] === '`' ? ` ${[...lit.matchAll(/\$\{([^}]*)\}/g)].map((m) => m[1]).join(' ; ')} ` : '""');
}

/** `name` used as a free variable: not a property access (`.name`) nor an object key (`name:`). */
function referencesFree(bare, name) {
  return new RegExp(`(?<![.\\w$])${name}(?![\\w$])(?!\\s*:(?!:))`).test(bare);
}

function declares(code, name) {
  return new RegExp(`(?:const|let|var)\\s+${name}\\s*=|(?:const|let|var)\\s*\\[[^\\]]*\\b${name}\\b[^\\]]*\\]\\s*=`).test(code);
}

/**
 * @param {string} code    compiled DIL program
 * @param {string} source  the assistant message's source text (contains `{@body …}` blocks)
 * @param {string} [chatSource]  every message's source; models sometimes reuse a helper
 *   (e.g. a hex formatter) declared in an earlier widget of the same chat
 * @returns {{ code: string, recovered: string[] }}
 */
export function recoverDroppedDeclarations(code, source, chatSource = '') {
  const recovered = [];
  source = `${source || ''}\n${chatSource || ''}`;
  if (!code || !source.includes('{@body')) return { code, recovered };
  const anchor = 'const __dilConstants=DIL.useConstants();';
  const at = code.indexOf(anchor);
  if (at < 0) return { code, recovered };
  const inject = [];
  const bare = stripStrings(code);
  for (const m of source.matchAll(/\{@body\s+(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=/g)) {
    const name = m[1];
    if (declares(code, name) || !referencesFree(bare, name) || recovered.includes(name)) continue;
    const block = scanBalanced(source, m.index);
    if (!block) continue;
    // block.text is "{@body const NAME = <rhs>}"
    const rhs = block.text.slice(block.text.indexOf('=') + 1, -1).trim().replace(/;$/, '');
    let value;
    try {
      // Plain data only: evaluates without access to widget state; throws otherwise.
      value = new Function(`"use strict"; return (${rhs});`)();
    } catch {
      continue;
    }
    if (value === undefined) continue;
    // Data is re-serialised; a helper function keeps its (repaired) source — if it needs
    // something missing it throws at call time inside __dilSafe, exactly as before.
    inject.push(`const ${name}=${typeof value === 'function' ? rhs : JSON.stringify(value)};`);
    recovered.push(name);
  }
  if (!inject.length) return { code, recovered };
  const pos = at + anchor.length;
  const next = code.slice(0, pos) + inject.join('') + code.slice(pos);
  try {
    // eslint-disable-next-line no-new-func
    new Function('DIL', '__dil', next); // e.g. a clash with a declaration we failed to see
  } catch {
    return { code, recovered: [] };
  }
  return { code: next, recovered };
}

function declaredNames(code) {
  const names = new Set();
  for (const m of code.matchAll(/\b(?:const|let|var|function)\s+([A-Za-z_$][\w$]*)/g)) names.add(m[1]);
  for (const m of code.matchAll(/\b(?:const|let|var)\s*[[{]([^\]}=]*)[\]}]\s*=/g)) for (const n of m[1].split(/[\s,:]+/)) if (n) names.add(n);
  for (const m of code.matchAll(/\(([^()]*)\)\s*=>/g)) for (const n of m[1].split(/[\s,{}[\]=]+/)) if (n) names.add(n);
  for (const m of code.matchAll(/\b([A-Za-z_$][\w$]*)\s*=>/g)) names.add(m[1]);
  return names;
}

/**
 * Prose such as "RS(T2) = {B,D}" inside a DIL text node compiles to the JS expression
 * `B,D`, which throws (swallowed by __dilSafe) and renders blank. When every name in
 * such an expression is undeclared and the source literally contains `{…}`, put the
 * literal text back.
 */
export function restoreLiteralBraces(code, source) {
  const restored = [];
  if (!source || !code) return { code, restored };
  const declared = declaredNames(code);
  const next = code.replace(/__dilSafe\(\(\)=>\(([A-Za-z_$][\w$]*(?:\s*,\s*[\w$]+)*)\),(null|undefined)\)/g, (all, expr) => {
    const ids = expr.split(/\s*,\s*/).filter((t) => /^[A-Za-z_$]/.test(t));
    if (ids.some((id) => declared.has(id) || id in globalThis || ['DIL', '__dil', '__dilConstants'].includes(id))) return all;
    if (!source.includes(`{${expr}}`)) return all;
    restored.push(expr);
    return JSON.stringify(`{${expr}}`);
  });
  return { code: next, restored };
}

const BINDINGS = 'const __dilModelDataBindings=DIL.useAppData((appData)=>appData.opGenui?.modelDataBindings??{});';

/** Compile one `{@body …}` statement the way ChatGPT's DIL compiler does. Returns { names, js } or null. */
function compileBodyStatement(stmt) {
  let m = stmt.match(/^(const|let)\s+\[\s*([A-Za-z_$][\w$]*)\s*,\s*([A-Za-z_$][\w$]*)\s*\]\s*=\s*DIL\.useState\(([\s\S]*)\)$/);
  if (m) {
    const [, kind, value, setter, init] = m;
    return { names: [value, setter], js: `${kind} [${value},${setter}]=DIL.useState(${init.trim() || 'undefined'},{key:${JSON.stringify(value)}})` };
  }
  m = stmt.match(/^(const|let)\s+([A-Za-z_$][\w$]*)\s*=([\s\S]+)$/);
  if (m) return { names: [m[2]], js: `${m[1]} ${m[2]}=__dilSafe(()=>(${m[3].trim()}),undefined)` };
  m = stmt.match(/^(const|let)\s+(\[[^\]=]*\]|\{[^}=]*\})\s*=([\s\S]+)$/);
  if (m) {
    const names = m[2].slice(1, -1).split(/[\s,:]+/).filter((n) => /^[A-Za-z_$][\w$]*$/.test(n));
    return { names, js: `${m[1]} ${m[2]}=__dilSafe(()=>(${m[3].trim()}),${m[2][0] === '[' ? '[]' : '{}'})` };
  }
  return null;
}

function syntaxOk(js) {
  try {
    // eslint-disable-next-line no-new-func
    new Function('DIL', '__dil', '__dilSafe', js);
    return true;
  } catch {
    return false;
  }
}

/** Where `name`'s compiled declaration starts (line start), or -1. */
function declarationAt(code, name) {
  const m = new RegExp(`(?:const|let|var)\\s+(?:\\[[^\\]]*?)?\\b${name.replace(/\$/g, '\\$')}\\b`).exec(code);
  return m ? m.index : -1;
}

/**
 * ChatGPT's compiler sometimes drops `{@body …}` statements wholesale (one DSA widget lost
 * all 62: every state variable undefined, every control dead). Recompile each missing
 * statement from the message source in the compiler's own shape — state with a key,
 * everything else wrapped in __dilSafe — and put it back in source order.
 * @returns {{ code: string, recovered: string[] }}
 */
export function recoverDroppedBody(code, source) {
  const recovered = [];
  if (!code || !source || !source.includes('{@body')) return { code, recovered };
  const anchor = 'const __dilConstants=DIL.useConstants();';
  const at = code.indexOf(anchor);
  if (at < 0) return { code, recovered };
  const top = code.indexOf(BINDINGS, at) === at + anchor.length ? at + anchor.length + BINDINGS.length : at + anchor.length;

  const stmts = [];
  for (const m of source.matchAll(/\{@body\s/g)) {
    const block = scanBalanced(source, m.index, { closeAtNextBlock: true });
    if (!block) continue;
    const text = block.text.slice(block.text.indexOf('@body') + 5, -1).trim().replace(/;\s*$/, '');
    const c = compileBodyStatement(text);
    if (!c || !c.names.length) continue;
    c.present = c.names.some((n) => declares(code, n));
    stmts.push(c);
  }
  const missing = stmts.filter((s) => !s.present && syntaxOk(s.js));
  if (!missing.length) return { code, recovered };

  // Insert each missing statement before the next statement (in source order) that the
  // compiler did keep; with none left, at the top of the component body.
  const inserts = new Map(); // position -> [js]
  for (let i = 0; i < stmts.length; i++) {
    const s = stmts[i];
    if (!missing.includes(s)) continue;
    let pos = -1;
    for (let k = i + 1; k < stmts.length && pos < 0; k++) {
      if (!stmts[k].present) continue;
      const p = declarationAt(code.slice(top), stmts[k].names[0]);
      if (p >= 0) pos = top + p;
    }
    if (pos < 0) {
      // after the last kept statement before this one, else the top
      pos = top;
      for (let k = i - 1; k >= 0; k--) {
        if (!stmts[k].present) continue;
        const p = declarationAt(code.slice(top), stmts[k].names[0]);
        if (p >= 0) {
          const eol = code.indexOf('\n', top + p);
          if (eol >= 0) pos = eol + 1;
          break;
        }
      }
    }
    if (!inserts.has(pos)) inserts.set(pos, []);
    inserts.get(pos).push(s.js);
    recovered.push(...s.names);
  }
  let next = code;
  for (const pos of [...inserts.keys()].sort((a, b) => b - a)) {
    next = `${next.slice(0, pos)}\n${inserts.get(pos).join(';\n')};\n${next.slice(pos)}`;
  }
  if (!syntaxOk(next)) return { code, recovered: [] };
  return { code: next, recovered };
}
