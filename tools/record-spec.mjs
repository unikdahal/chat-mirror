// Executes every DIL program in a share JSON with a recording stub runtime and
// writes spec/spec.json: for each primitive, which props it receives, observed
// literal values, child shapes, and handler call conventions.
import fs from 'node:fs';

const file = process.argv[2] || 'fixtures/sample-share.json';
const out = process.argv[3] || 'spec/spec.json';
const share = JSON.parse(fs.readFileSync(file, 'utf8'));

const spec = {}; // type -> { count, props: {name: {count, values:Set, kinds:Set}}, childKinds:Set, parents:Set }
const fnArity = {};
const errors = [];
let currentParent = null;

const kindOf = v => v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v;
function note(type, props, children) {
  const s = spec[type] ??= { count: 0, props: {}, childKinds: new Set(), parents: new Set(), examples: [] };
  s.count++;
  for (const [k, v] of Object.entries(props || {})) {
    const p = s.props[k] ??= { count: 0, values: new Set(), kinds: new Set() };
    p.count++; p.kinds.add(kindOf(v));
    if (typeof v === 'function') p.kinds.add('fn/' + v.length);
    else if (['string', 'number', 'boolean'].includes(typeof v)) { if (p.values.size < 40) p.values.add(String(v).slice(0, 80)); }
    else if (v && typeof v === 'object' && p.values.size < 6) p.values.add(JSON.stringify(v).slice(0, 200));
  }
  for (const c of children.flat(Infinity)) {
    const k = c && typeof c === 'object' && c.__t ? 'el:' + c.__t : kindOf(c);
    s.childKinds.add(k);
  }
  if (s.examples.length < 2) s.examples.push(JSON.stringify({ props: Object.fromEntries(Object.entries(props || {}).map(([k, v]) => [k, typeof v === 'function' ? 'fn' : v])) }).slice(0, 400));
}

function makeRuntime(dil, nodeId) {
  const constants = dil.constants || {};
  const appData = dil.appData || {};
  const handlers = [];
  const jsx = (type, props, ...children) => {
    const name = typeof type === 'string' ? type : type === Fragment ? 'Fragment' : (type.__name || 'Component');
    note(name, props, children);
    // capture handlers so we can poke them later
    for (const [k, v] of Object.entries(props || {})) if (typeof v === 'function') handlers.push([name, k, v]);
    if (typeof type === 'function' && type !== Fragment && !type.__name) {
      return { __t: 'Fn', out: type({ ...(props || {}), children }) };
    }
    return { __t: name, props, children };
  };
  const Fragment = () => null;
  const named = n => Object.assign(() => null, { __name: n });
  const DIL = {
    useState: (init, opts) => { const v = typeof init === 'function' ? init() : init; return [v, (x) => { DIL.__setCalls.push([opts?.key, typeof x]); }]; },
    useConstants: () => constants,
    useMemo: (f) => f(),
    useCallback: (f) => f,
    useRef: (v) => ({ current: v }),
    useEffect: () => {},
    useLayoutEffect: () => {},
    useReducer: (r, init) => [init, () => {}],
    useAppData: sel => sel(appData),
    render: el => { DIL.__root = el; },
    __setCalls: [],
  };
  return { DIL, __dil: { jsx, Fragment }, comps: { Cite: named('Cite'), FileCite: named('FileCite'), Link: named('Link'), MemoryCite: named('MemoryCite') }, handlers };
}

let ok = 0, total = 0;
const handlerReport = {};
for (const [id, node] of Object.entries(share.mapping)) {
  const dil = node.message?.metadata?.model_dil_v2;
  if (!dil) continue;
  total++;
  const rt = makeRuntime(dil, id);
  try {
    const fn = new Function('DIL', '__dil', 'Cite', 'FileCite', 'Link', 'MemoryCite', dil.code);
    fn(rt.DIL, rt.__dil, rt.comps.Cite, rt.comps.FileCite, rt.comps.Link, rt.comps.MemoryCite);
    if (!rt.DIL.__root) throw new Error('render() not called');
    ok++;
  } catch (e) { errors.push([id, String(e).slice(0, 300)]); }
  // Probe handlers: call each with representative args and see what the setter receives
  for (const [name, prop, f] of rt.handlers) {
    const key = name + '.' + prop + '/arity' + f.length;
    handlerReport[key] = (handlerReport[key] || 0) + 1;
  }
}

const ser = {};
for (const [t, s] of Object.entries(spec).sort((a, b) => b[1].count - a[1].count)) {
  ser[t] = {
    count: s.count,
    childKinds: [...s.childKinds].slice(0, 30),
    props: Object.fromEntries(Object.entries(s.props).sort((a, b) => b[1].count - a[1].count).map(([k, p]) => [k, { count: p.count, kinds: [...p.kinds], values: [...p.values] }])),
    examples: s.examples,
  };
}
fs.writeFileSync(out, JSON.stringify({ programs: total, ok, errors, handlers: handlerReport, primitives: ser }, null, 1));
console.log(`programs ${total} ok ${ok} errors ${errors.length}`);
console.log(Object.keys(ser).join(' '));
