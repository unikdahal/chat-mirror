// Prints a javascript: URL for tools/bookmarklet.js (drag-and-drop into bookmarks).
import fs from 'node:fs';
import { transform } from 'esbuild';

const src = fs.readFileSync(new URL('./bookmarklet.js', import.meta.url), 'utf8');
const { code } = await transform(src, { minify: true, target: 'es2020' });
console.log('javascript:' + encodeURIComponent(code.trim()));
