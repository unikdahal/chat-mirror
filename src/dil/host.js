// DIL host: executes a ChatGPT "model_dil_v2" program with Preact.
//
// A DIL program is model-generated JS of the form
//   DIL.render(__dil.jsx(() => { const [x,setX] = DIL.useState(0,{key:"x"}); ... return __dil.jsx("card",{gap:3}, ...) }, {key:"body:0"}))
// It references free identifiers DIL, __dil, Cite, FileCite, Link, MemoryCite.
// String element types ("card", "slider", "text", "rect", ...) are resolved via
// the primitives map (src/dil/primitives.js). Works in Node (SSR) and browser.

import { h, Fragment, createContext } from 'preact';
import { useState, useContext, useMemo, useCallback, useRef, useEffect, useLayoutEffect, useReducer } from 'preact/hooks';

/**
 * ChatGPT's widget runtime API (`GenUI.issueNewTurn(prompt)`, `GenUI.copy(text)`, …),
 * backed by whatever the page provides. Unknown methods are harmless no-ops so a
 * future API never crashes a widget.
 */
function makeGenUI(impl = {}) {
  return new Proxy(impl, {
    get(target, name) {
      if (typeof name !== 'string') return undefined;
      if (typeof target[name] === 'function') return target[name];
      return () => {
        if (typeof console !== 'undefined') console.info(`[chat-mirror] GenUI.${name} is not available in the mirror`);
      };
    },
  });
}

/** Per-program data: { components, codeBlocks, cdw, constants, persist?: {get,set} } */
export const DilContext = createContext(null);

const BASE_COMPONENTS = ['Cite', 'FileCite', 'Link', 'MemoryCite'];

/** Component identifiers a program uses as free variables (e.g. Entity), beyond the classic four. */
function componentNames(code) {
  const names = new Set(BASE_COMPONENTS);
  for (const m of code.matchAll(/__dil\.jsx\(([A-Z][\w$]*)[,)]/g)) {
    const name = m[1];
    if (!new RegExp(`(?:function|const|let|var)\\s+${name}\\b`).test(code)) names.add(name);
  }
  return [...names];
}

const compiled = new Map();
function compile(code) {
  let entry = compiled.get(code);
  if (!entry) {
    const names = componentNames(code);
    // eslint-disable-next-line no-new-func
    entry = { names, fn: new Function('DIL', '__dil', 'GenUI', ...names, code) };
    compiled.set(code, entry);
  }
  return entry;
}

/**
 * Build the vnode tree for one DIL block.
 * @param {object} block  normalized dil block {code, constants, components, codeBlocks, cdw}
 * @param {object} primitives  map from DIL type name -> Preact component (must include Cite, FileCite, Link, MemoryCite, Unknown)
 * @param {object} [opts] { persist: {get(key), set(key,value)}, genui: host actions (see makeGenUI) }
 */
export function buildDil(block, primitives, opts = {}) {
  const persist = opts.persist || null;
  const resolve = (type) => {
    if (typeof type !== 'string') return type;
    return primitives[type] || primitives.Unknown;
  };
  const __dil = {
    Fragment,
    jsx(type, props, ...children) {
      const t = resolve(type);
      const p = props ? { ...props } : {};
      // DIL uses `ref` as data (citation ids, e.g. ref="turn0search3"); in Preact
      // `ref` is reserved and gets assigned `.current`, so move it aside.
      if ('ref' in p) {
        p.dilRef = p.ref;
        delete p.ref;
      }
      if (typeof type === 'string' && !primitives[type]) p.__type = type;
      return h(t, p, ...children);
    },
  };
  const DIL = {
    useState(initial, opts2) {
      const key = opts2 && opts2.key;
      const [v, setV] = useState(() => {
        if (key && persist) {
          const saved = persist.get(key);
          if (saved !== undefined) return saved;
        }
        return typeof initial === 'function' ? initial() : initial;
      });
      const set = (next) =>
        setV((prev) => {
          const val = typeof next === 'function' ? next(prev) : next;
          if (key && persist) persist.set(key, val);
          return val;
        });
      return [v, set];
    },
    // React-style hooks newer programs use (e.g. useMemo for simulations).
    useMemo,
    useCallback,
    useRef,
    useEffect,
    useLayoutEffect,
    useReducer,
    useConstants() {
      return useContext(DilContext).constants;
    },
    useAppData(selector) {
      // Only modelDataBindings is ever read in practice; components resolve via context.
      const ctx = useContext(DilContext);
      return selector({ opGenui: { modelDataBindings: {}, componentResults: ctx.components } });
    },
    render(el) {
      DIL.__root = el;
    },
    __root: null,
  };
  const { names, fn } = compile(block.code);
  fn(DIL, __dil, makeGenUI(opts.genui), ...names.map((name) => primitives[name] ?? primitives.UnknownComponent));
  const ctx = {
    constants: block.constants || {},
    components: block.components || {},
    codeBlocks: block.codeBlocks || [],
    cdw: block.cdw || {},
    tex: block.tex || null, // pre-rendered formulas (see MathText)
    persist, // for built-in components (flashcards) that keep progress like DIL.useState({key})
  };
  return h(DilContext.Provider, { value: ctx }, DIL.__root);
}
