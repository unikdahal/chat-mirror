import assert from 'node:assert/strict';
import test from 'node:test';
import { recoverDroppedDeclarations } from '../src/dil/recover.mjs';

const head = 'DIL.render(__dil.jsx(()=>{const __dilConstants=DIL.useConstants();';
const code = `${head}const [i,setI]=DIL.useState(0);return deck[i][0]}))`;

test('repairs a mismatched bracket and injects the dropped declaration', () => {
  const src = 'text\n{@body const deck=[\n["Q1","A1"],\n["Q2","A2 } ok"},\n["Q3","A3"]\n]}\n<card/>';
  const out = recoverDroppedDeclarations(code, src);
  assert.deepEqual(out.recovered, ['deck']);
  assert.ok(out.code.includes('const deck=[["Q1","A1"],["Q2","A2 } ok"],["Q3","A3"]];'));
  assert.equal(new Function('DIL', '__dil', out.code).length, 2); // still parses
});

test('leaves declarations the compiler kept alone', () => {
  const kept = `${head}const deck=[["a","b"]];return deck[0][0]}))`;
  assert.deepEqual(recoverDroppedDeclarations(kept, '{@body const deck=[["a","b"]]}').recovered, []);
});

test('skips values that depend on widget state', () => {
  const src = '{@body const deck=items.map((x)=>[x,x])}';
  assert.deepEqual(recoverDroppedDeclarations(code, src).recovered, []);
});

import { restoreLiteralBraces } from '../src/dil/recover.mjs';

test('restores set notation the compiler turned into an expression', () => {
  const c = `${head}const [x,setX]=DIL.useState(1);return [__dilSafe(()=>(B,D),null),__dilSafe(()=>(x),null),__dilSafe(()=>(items.map((t)=>t)),null)]}))`;
  const out = restoreLiteralBraces(c, 'If instead RS(T2) = {B,D}, then: {x}');
  assert.deepEqual(out.restored, ['B,D']);
  assert.ok(out.code.includes('"{B,D}"'));
  assert.ok(out.code.includes('__dilSafe(()=>(x),null)')); // declared state stays an expression
});

test('leaves expressions the source does not spell as literal braces', () => {
  const c = `${head}return __dilSafe(()=>(A,B),null)}))`;
  assert.deepEqual(restoreLiteralBraces(c, 'no braces here A,B').restored, []);
});

test('borrows a helper function declared in another message of the chat', () => {
  const c = `${head}return __dilSafe(()=>(\`addr \${hx(255)}H\`),null)}))`;
  const other = '{@body const hx=(n,w=2)=>n.toString(16).toUpperCase().padStart(w,"0")}';
  const out = recoverDroppedDeclarations(c, 'no decl here', other);
  assert.deepEqual(out.recovered, ['hx']);
  assert.ok(out.code.includes('const hx=(n,w=2)=>'));
});

test('ignores names that only appear as property keys, member access or text', () => {
  const c = `${head}const o={questions:1};return [o.questions,"questions"]}))`;
  assert.deepEqual(recoverDroppedDeclarations(c, '', '{@body const questions=[1,2]}').recovered, []);
});

import { recoverDroppedBody } from '../src/dil/recover.mjs';

test('recompiles a wholesale-dropped @body block in source order', () => {
  const bind = 'const __dilModelDataBindings=DIL.useAppData((appData)=>appData.opGenui?.modelDataBindings??{});';
  const c = `${head}${bind}return __dil.jsx("text",null,__dilSafe(()=>(label),null))}))`;
  const src = '{@body const [n,setN]=DIL.useState(2)}\n{@body const items=[1,2,3]}\n{@body const label=`${n} of ${items.length}`}\n<text>{label}</text>';
  const out = recoverDroppedBody(c, src);
  assert.deepEqual(out.recovered, ['n', 'setN', 'items', 'label']);
  assert.ok(out.code.includes('const [n,setN]=DIL.useState(2,{key:"n"})'));
  assert.ok(out.code.indexOf('const items') < out.code.indexOf('const label'));
  let state;
  const DIL = { useConstants: () => ({}), useAppData: () => ({}), useState: (v) => [v, (x) => (state = x)], render: (el) => el };
  const __dil = { jsx: (t, p, ...k) => (typeof t === 'function' ? t(p) : k) };
  const rendered = new Function('DIL', '__dil', `function __dilSafe(f,d){try{return f()}catch{return d}}\nreturn ${out.code}`)(DIL, __dil);
  assert.deepEqual(rendered, ['2 of 3']);
});

test('inserts a single dropped statement before the next kept one', () => {
  const c = `${head}\nconst [a,setA]=DIL.useState(1,{key:"a"})\nconst c=__dilSafe(()=>(b+1),undefined)\nreturn c}))`;
  const out = recoverDroppedBody(c, '{@body const [a,setA]=DIL.useState(1)}{@body const b=a*10}{@body const c=b+1}');
  assert.deepEqual(out.recovered, ['b']);
  assert.ok(out.code.indexOf('const b=') > out.code.indexOf('const [a') && out.code.indexOf('const b=') < out.code.indexOf('const c='));
});

test('closes a @body statement whose final brace is missing', () => {
  const c = `${head}return __dilSafe(()=>(go()),null)}))`;
  const out = recoverDroppedBody(c, '{@body const go=()=>{return 1} \n{@body const two=2}\n<text>{go()}</text>');
  assert.deepEqual(out.recovered, ['go', 'two']);
  assert.ok(out.code.includes('const go=__dilSafe(()=>(()=>{return 1}),undefined)'));
});
