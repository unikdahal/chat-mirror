// One command for the whole suite, on any clone (no private chat export needed):
//
//   node test/run.mjs            unit tests, then build a site and run the browser checks
//   node test/run.mjs --locked   the same against a password-locked build
//   node test/run.mjs --unit     unit tests only (no browser)
//   node test/run.mjs --only features,notes
//
// Chats: fixtures/sample-share.json (your own export, git-ignored) when present, plus
// synthetic chats from test/fixtures/synthetic-share.mjs, so the suite always has two
// chats (library, cross-chat search) and widgets of every interactive kind.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeShare } from './fixtures/synthetic-share.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const locked = args.includes('--locked');
const unitOnly = args.includes('--unit');
const only = args.includes('--only') ? args[args.indexOf('--only') + 1].split(',') : null;
const PASSWORD = 'test-pass-123';
const work = path.join(ROOT, '.cache', locked ? 'test-locked' : 'test');
const chats = path.join(work, 'chats');
const site = path.join(work, 'site');
const env = { ...process.env, CHAT_MIRROR_PASSWORD: locked ? PASSWORD : '' };

const t0 = Date.now();
const failed = [];
function run(label, cmd, cmdArgs, opts = {}) {
  if (only && opts.suite && !only.includes(opts.suite)) return;
  const t = Date.now();
  console.log(`\n▶ ${label}`);
  const r = spawnSync(cmd, cmdArgs, { cwd: ROOT, env, stdio: 'inherit' });
  const ok = r.status === 0;
  console.log(`${ok ? '✔' : '✘'} ${label} (${((Date.now() - t) / 1000).toFixed(1)} s)`);
  if (!ok) failed.push(label);
  return ok;
}

const units = fs.readdirSync(path.join(ROOT, 'test')).filter((f) => f.endsWith('.test.mjs')).map((f) => `test/${f}`);
if (!locked) run('unit tests', process.execPath, ['--test', ...units], { suite: 'unit' });

if (!unitOnly && !(locked && failed.length)) {
  fs.rmSync(work, { recursive: true, force: true });
  fs.mkdirSync(work, { recursive: true });
  const inputs = [];
  const own = path.join(ROOT, 'fixtures/sample-share.json');
  if (fs.existsSync(own)) inputs.push(own);
  else {
    const f = path.join(work, 'synthetic-a.json');
    fs.writeFileSync(f, JSON.stringify(makeShare({ sessions: 8 })));
    inputs.push(f);
  }
  const g = path.join(work, 'synthetic-b.json');
  fs.writeFileSync(g, JSON.stringify(makeShare({ sessions: 3, id: '7c1d2e3f-4a5b-4c6d-8e7f-90a1b2c3d4e5', title: 'Routing refresher' })));
  inputs.push(g);
  const cli = path.join(ROOT, 'bin/chat-mirror.mjs');
  if (run('archive fixture chats', process.execPath, [cli, 'add', ...inputs, '--chats', chats]) && run('build site', process.execPath, [cli, 'build', '--chats', chats, '--out', site])) {
    if (locked) run('locked site', process.execPath, ['test/locked.e2e.mjs', site, PASSWORD], { suite: 'locked' });
    else {
      run('pages, widgets, themes', process.execPath, ['test/e2e.mjs', '--out', site, '--shots', path.join(work, 'shots')], { suite: 'e2e' });
      run('reader features', process.execPath, ['test/features.e2e.mjs', '--out', site], { suite: 'features' });
      run('notes & highlights', process.execPath, ['test/notes.e2e.mjs', '--out', site], { suite: 'notes' });
      for (const f of fs.readdirSync(path.join(ROOT, 'test')).filter((f) => f.endsWith('.e2e.mjs') && !/^(e2e|features|notes|locked)\./.test(f))) {
        run(f.replace('.e2e.mjs', ''), process.execPath, [`test/${f}`, '--out', site], { suite: f.replace('.e2e.mjs', '') });
      }
    }
  }
}

console.log(`\n${failed.length ? `✘ ${failed.length} failed: ${failed.join(', ')}` : '✔ all passed'} in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
process.exit(failed.length ? 1 : 0);
