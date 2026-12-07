// Server/tooling side: render formulas synchronously with KaTeX (the browser bundle loads it lazily).
import { setTexRenderer } from './primitives.js';
import { texToHtml } from '../render/tex.mjs';

setTexRenderer(texToHtml);
