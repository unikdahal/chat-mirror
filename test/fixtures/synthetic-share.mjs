// A synthetic `backend-api/share/<id>` payload, so the whole pipeline (add → build →
// browser checks) runs on a fresh clone without a private chat export.
//
//   node test/fixtures/synthetic-share.mjs <out.json> [--sessions 8] [--id <uuid>] [--title "…"]
//
// It mimics a long study chat: "Start Session N" prompts, each answered by a large DIL
// widget (titles, text, a slider with derived output, buttons, checkboxes, a radio quiz,
// an SVG diagram, formulas, a "Start Session N+1" button wired to GenUI.issueNewTurn),
// plus plain markdown answers with headings, code, a table, math and reasoning activity.
// Deterministic: the same arguments give the same bytes.
import fs from 'node:fs';
import path from 'node:path';

const TOPICS = [
  'IPv4 addressing and the subnet mask',
  'CIDR notation and prefix lengths',
  'Variable-length subnet masking (VLSM)',
  'Routing tables and longest-prefix match',
  'Supernetting and route summarization',
  'IPv6 address structure',
  'NAT and private address ranges',
  'Troubleshooting with ping and traceroute',
  'DHCP leases and relay agents',
  'ARP, MAC tables and broadcast domains',
  'VLANs and inter-VLAN routing',
  'Subnetting drills under time pressure',
];

const S = JSON.stringify;
const jsx = (type, props, ...kids) => `__dil.jsx(${/^([A-Z]|__dil\.)/.test(type) ? type : S(type)},${props ? props : 'null'}${kids.length ? ',' + kids.join(',') : ''})`;
const text = (s) => jsx('text', null, S(s));

/** Small deterministic PRNG (mulberry32). */
function rng(seed) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WORDS = 'network host prefix octet boundary block address router gateway broadcast range mask binary decimal interface route summary aggregate allocate segment'.split(' ');
function paragraph(r, topic, n = 3) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const w = Array.from({ length: 14 + Math.floor(r() * 10) }, () => WORDS[Math.floor(r() * WORDS.length)]);
    out.push(`${i === 0 ? `In ${topic.toLowerCase()}, the subnet mask` : 'Each'} ${w.join(' ')}.`);
  }
  return out.join(' ');
}

/** Three [front, back] cards per session. */
function flashcards(k) {
  const n = 20 + (k % 8);
  return [
    [`How many usable hosts does a /${n} have?`, `${2 ** (32 - n) - 2}`],
    [`Write the /${n} mask in dotted decimal.`, maskOf(n)],
    [`Block size in the interesting octet for /${n}?`, `${256 - Number(maskOf(n).split('.').find((o) => o !== '255') ?? 256)}`],
  ];
}

function sessionWidget(k, topic, r, total) {
  const sections = [];
  const md = [`# Session ${k} — ${topic}`];
  for (let s = 0; s < 14; s++) {
    const a = paragraph(r, topic, 4);
    const b = paragraph(r, topic, 3);
    md.push(`## ${s + 1}. ${topic} — part ${s + 1}`, a, `$$2^{32-${20 + (s % 10)}}-2$$`, b);
    // Section titles sit at the widget's top level (as in real chats): they get heading tools.
    sections.push(
      jsx('title', '{size:"md"}', S(`${s + 1}. ${topic} — part ${s + 1}`)),
      jsx(
        'card',
        '{gap:3}',
        text(a),
        jsx('math', `{value:${S(`2^{32-${20 + (s % 10)}}-2 = ${2 ** (32 - (20 + (s % 10))) - 2}`)},block:true}`),
        text(b),
      ),
    );
  }
  const hostsAt = `(2**(32-p)-2)`;
  const lab = jsx(
    'card',
    '{gap:3}',
    jsx('title', null, '"Prefix explorer"'),
    jsx('slider', '{min:8,max:30,step:1,value:p,onChange:setP,"aria-label":"Prefix length"}'),
    jsx('text', null, '"Prefix /"', 'p', '" leaves "', hostsAt, '" usable hosts per subnet."'),
    jsx('row', '{gap:2}', jsx('button', '{onClick:()=>setP(24)}', '"Reset to /24"'), jsx('button', '{variant:"outline",onClick:()=>setShow(!show)}', 'show?"Hide binary":"Show binary"')),
    `show&&${jsx('code', null, '("1".repeat(p)+"0".repeat(32-p)).replace(/(.{8})(?!$)/g,"$1.")')}`,
  );
  const quiz = jsx(
    'card',
    '{gap:2}',
    jsx('title', null, '"Quick check"'),
    text(`Which mask matches a /${20 + (k % 8)} prefix?`),
    jsx('radio-group', '{value:ans,onChange:setAns,"aria-label":"Answer"}', ...['255.255.240.0', '255.255.255.0', '255.255.252.0'].map((v) => jsx('radio', `{value:${S(v)}}`, S(v)))),
    `ans&&${jsx('badge', '{color:ans==="255.255.240.0"?"success":"danger"}', 'ans==="255.255.240.0"?"Correct":"Not quite"')}`,
  );
  const checklist = jsx(
    'card',
    '{gap:2}',
    jsx('title', null, '"Checklist"'),
    ...['Convert the mask to binary', 'Find the block size', 'List the subnet ranges'].map((t, i) =>
      jsx('checkbox', `{checked:!!done[${i}],lineThrough:true,onChange:(v)=>setDone({...done,[${i}]:v})}`, S(t)),
    ),
  );
  const diagram = jsx(
    'svg',
    '{viewBox:"0 0 320 80",width:320,height:80}',
    ...[0, 1, 2, 3].map((i) => jsx('rect', `{x:${10 + i * 76},y:20,width:68,height:36,rx:6,fill:"blue",fillOpacity:0.15}`)),
    ...[0, 1, 2, 3].map((i) => jsx('text', `{x:${44 + i * 76},y:43,textAnchor:"middle",fontSize:13}`, S(`octet ${i + 1}`))),
  );
  const next =
    k < total
      ? jsx('button', `{onClick:()=>GenUI.issueNewTurn(${S(`Start Session ${k + 1}: ${TOPICS[k % TOPICS.length]}`)})}`, S(`Start Session ${k + 1}`))
      : text('That was the last session.');
  const body = jsx(
    '__dil.Fragment',
    null,
    jsx('title', '{size:"lg"}', S(`Session ${k} — ${topic}`)),
    text(paragraph(r, topic, 3)),
    lab,
    diagram,
    ...sections.slice(0, 14),
    quiz,
    ...sections.slice(14),
    checklist,
    // ChatGPT's flashcard component; session 2 repeats session 1's deck (the build dedupes).
    jsx('LearningFlashcards', `{title:${S(`Session ${k} flashcards`)},cards:${S(flashcards(k === 2 ? 1 : k))}}`),
    next,
  );
  const code =
    `DIL.render(__dil.jsx(()=>{const __dilConstants=DIL.useConstants();` +
    `const [p,setP]=DIL.useState(24,{key:"prefix"});const [show,setShow]=DIL.useState(false,{key:"bin"});` +
    `const [ans,setAns]=DIL.useState(null,{key:"quiz"});const [done,setDone]=DIL.useState({},{key:"done"});` +
    `return ${body}},{key:"body:0"}))`;
  const source = md.join('\n\n');
  return { code, source };
}

/** The first answer, as in real study chats: an interactive plan with a "Start Session N" per session. */
function planWidget(sessions, r) {
  const md = ['# Your subnetting plan'];
  const days = [];
  for (let k = 1; k <= sessions; k++) {
    const topic = TOPICS[(k - 1) % TOPICS.length];
    const blurb = `${paragraph(r, topic, 2)} Expect around 45 minutes, with drills at the end.`;
    md.push(`## Session ${k} · Day ${k}`, `${topic}. ${blurb}`);
    days.push(
      jsx('title', '{size:"md"}', S(`Session ${k} · Day ${k}`)),
      jsx(
        'card',
        '{gap:2}',
        jsx('text', null, S(`${topic}. `), S(blurb)),
        jsx('row', '{gap:2}', jsx('badge', `{color:done[${k}]?"success":"secondary"}`, `done[${k}]?"Done":"Planned"`), jsx('button', `{variant:"outline",onClick:()=>setDone({...done,[${k}]:!done[${k}]})}`, `done[${k}]?"Undo":"Mark done"`)),
        jsx('button', `{onClick:()=>GenUI.issueNewTurn(${S(`Start Session ${k}: ${topic}`)})}`, S(`Start Session ${k}`)),
      ),
    );
  }
  const body = jsx(
    '__dil.Fragment',
    null,
    jsx('title', '{size:"lg"}', '"Your subnetting plan"'),
    jsx(
      'card',
      '{gap:3}',
      jsx('row', '{gap:2}', jsx('button', '{variant:"outline",onClick:()=>setShow(!show)}', 'show?"Hide pacing":"Show pacing"'), jsx('button', '{variant:"outline",onClick:()=>setMin(30)}', '"Reset to 30 min"')),
      jsx('slider', '{min:15,max:120,step:5,value:min,onChange:setMin,"aria-label":"Minutes per day"}'),
      jsx('text', null, '"About "', `Math.ceil(${sessions}*45/min)`, '" days at "', 'min', '" minutes a day."'),
      `show&&${text('Front-load the binary drills; leave routing for when masks feel automatic.')}`,
    ),
    ...days,
  );
  const code =
    `DIL.render(__dil.jsx(()=>{const [min,setMin]=DIL.useState(30,{key:"min"});const [show,setShow]=DIL.useState(false,{key:"pace"});` +
    `const [done,setDone]=DIL.useState({},{key:"done"});return ${body}},{key:"body:0"}))`;
  return { code, source: md.join('\n\n') };
}

function markdownAnswer(k, topic, r) {
  return [
    `# Recap: ${topic}`,
    paragraph(r, topic, 4),
    `## Worked example`,
    `For \`192.168.${k}.0/26\` the subnet mask is \`255.255.255.192\`, so each block holds $2^{6} = 64$ addresses:`,
    '$$\n\\text{hosts} = 2^{32-n} - 2\n$$',
    '| Prefix | Mask | Hosts |\n|---|---|---|\n' + [24, 25, 26, 27, 28].map((n) => `| /${n} | ${maskOf(n)} | ${2 ** (32 - n) - 2} |`).join('\n'),
    '```python\nimport ipaddress\nnet = ipaddress.ip_network("10.0.0.0/22")\nfor sub in net.subnets(new_prefix=24):\n    print(sub, sub.num_addresses - 2)\n```',
    `## Common mistakes`,
    ['Forgetting the network and broadcast addresses', 'Counting the block size from the wrong octet', 'Mixing up /23 and /24'].map((x) => `- ${x}`).join('\n'),
    paragraph(r, topic, 5),
  ].join('\n\n');
}

function maskOf(n) {
  const m = n === 0 ? 0 : (~0 << (32 - n)) >>> 0;
  return [24, 16, 8, 0].map((s) => (m >>> s) & 255).join('.');
}

export function makeShare({ sessions = 8, id = '6b5e7a1c-0f3d-4c2b-9a8e-1d2c3b4a5f60', title = 'Networking study plan' } = {}) {
  const r = rng(sessions * 7919 + 17);
  const mapping = {};
  let n = 0;
  let parent = null;
  const t0 = 1764547200; // 2025-12-01
  const add = (message) => {
    const mid = `m${String(++n).padStart(4, '0')}`;
    mapping[mid] = { id: mid, parent, children: [], message: { id: mid, create_time: t0 + n * 60, recipient: 'all', ...message } };
    if (parent) mapping[parent].children.push(mid);
    parent = mid;
  };
  add({ author: { role: 'system' }, content: { content_type: 'text', parts: [''] }, metadata: { is_visually_hidden_from_conversation: true } });
  const user = (s) => add({ author: { role: 'user' }, content: { content_type: 'text', parts: [s] }, metadata: {} });
  const assistant = (content, metadata = {}, channel = 'final') => add({ author: { role: 'assistant' }, channel, content, metadata: { model_slug: 'gpt-5-thinking', ...metadata } });

  user(`I want a ${sessions}-session study plan for subnetting. Keep it interactive.`);
  assistant({ content_type: 'thoughts', thoughts: [{ summary: 'Planning the sessions', content: 'Order topics from masks to routing.' }] });
  assistant({ content_type: 'reasoning_recap', content: 'Thought for 12s' });
  const plan = planWidget(sessions, r);
  assistant(
    { content_type: 'text', parts: [plan.source] },
    { model_dil_v2: { code: plan.code, constants: {}, appData: { opGenui: { componentResults: {} } }, clientDefinedWidgets: {}, fallbackMarkdown: plan.source } },
  );
  for (let k = 1; k <= sessions; k++) {
    const topic = TOPICS[(k - 1) % TOPICS.length];
    user(`Start Session ${k}: ${topic}`);
    assistant({ content_type: 'text', parts: [`Searching for ${topic.toLowerCase()} references.`] }, { search_queries: [{ q: topic }] }, 'commentary');
    mapping[parent].message.recipient = 'web.run';
    const { code, source } = sessionWidget(k, topic, r, sessions);
    assistant(
      { content_type: 'text', parts: [source] },
      { model_dil_v2: { code, constants: {}, appData: { opGenui: { componentResults: {} } }, clientDefinedWidgets: {}, fallbackMarkdown: source } },
    );
    if (k % 3 === 0) {
      user(`Can you recap ${topic.toLowerCase()} in plain text?`);
      assistant({ content_type: 'text', parts: [markdownAnswer(k, topic, r)] });
    }
  }
  return {
    conversation_id: id,
    title,
    create_time: t0,
    update_time: t0 + n * 60,
    default_model_slug: 'gpt-5-thinking',
    current_node: parent,
    mapping,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const opt = (k, d) => (args.includes(`--${k}`) ? args[args.indexOf(`--${k}`) + 1] : d);
  const out = args.find((a, i) => !a.startsWith('--') && !args[i - 1]?.startsWith('--'));
  if (!out) {
    console.error('Usage: node test/fixtures/synthetic-share.mjs <out.json> [--sessions 8] [--id <uuid>] [--title "…"]');
    process.exit(2);
  }
  const share = makeShare({ sessions: Number(opt('sessions', 8)), id: opt('id', undefined), title: opt('title', undefined) });
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(share));
  console.log(`${out}: ${(fs.statSync(out).size / 1e3).toFixed(0)} kB, ${Object.keys(share.mapping).length} messages`);
}
