// Format v2 crypto: the browser (src/client/vault.js) and the build/workflow (Node)
// must agree on the site key, chunk sealing and "Add chat" link sealing.
import assert from 'node:assert/strict';
import test from 'node:test';
import { KDF, open, seal, sealFile, siteKey } from '../src/chunks.mjs';
import { unsealLink } from '../src/fetch.mjs';
import { chunkBytes, decryptChunk, deriveKey, sealWithKey } from '../src/client/vault.js';

const PW = 'correct horse battery staple';
const browserKey = deriveKey(PW, KDF);

test('a link sealed in the browser unseals in the workflow', async () => {
  const link = 'https://chatgpt.com/share/00000000-0000-0000-0000-000000000000';
  const token = await sealWithKey(link, await browserKey);
  assert.match(token, /^cmlink2\./);
  assert.equal(unsealLink(token, PW), link);
  assert.throws(() => unsealLink(token, 'wrong password'));
});

test('a chunk sealed by the build decrypts in the browser, and only under its own name', async () => {
  const text = '<p>answer ✓ ünïcode</p>'.repeat(50);
  const buf = seal(text, siteKey(PW), 'chat-x/t/2');
  assert.equal(open(buf, siteKey(PW), 'chat-x/t/2'), text);
  assert.equal(await decryptChunk(buf, await browserKey, 'chat-x/t/2'), text);
  await assert.rejects(decryptChunk(buf, await browserKey, 'chat-x/t/4'));
});

test('a published locked chunk is plain JSON that the browser can decrypt', async () => {
  const text = '<p>answer ✓ ünïcode</p>'.repeat(50);
  const file = JSON.parse(sealFile(text, siteKey(PW), 'chat-x/t/2'));
  assert.deepEqual(Object.keys(file), ['v', 'data']);
  assert.equal(await decryptChunk(chunkBytes(file), await browserKey, 'chat-x/t/2'), text);
});
