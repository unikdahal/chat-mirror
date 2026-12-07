// Embed image-search results (AsyncImage / AsyncImageGroup) as data: URIs at archive
// time. The office network blocks OpenAI image hosts, the site must work offline, and
// a locked chat must not leak what it is about through image requests — so the bytes
// travel inside the (encrypted) archive instead.

const MAX_BYTES = 1.5 * 1024 * 1024;
const TYPES = /^image\/(jpeg|png|webp|gif|avif)$/;

async function toDataUri(url) {
  const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 chat-mirror', Accept: 'image/avif,image/webp,image/*' }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const type = (res.headers.get('content-type') || '').split(';')[0].trim();
  if (!TYPES.test(type)) throw new Error(`not an image (${type || 'unknown type'})`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_BYTES) throw new Error(`too large (${buf.length} bytes)`);
  return `data:${type};base64,${buf.toString('base64')}`;
}

/** Mutates `chat`: every remote image src becomes a data: URI (failures keep the remote URL). */
export async function embedImages(chat, { log = () => {} } = {}) {
  const jobs = [];
  for (const block of chat.turns.flatMap((t) => t.blocks)) {
    for (const comp of Object.values(block.components || {})) {
      for (const im of comp.images || []) if (/^https?:/.test(im.src || '')) jobs.push(im);
    }
  }
  let ok = 0;
  const queue = [...jobs];
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let im; (im = queue.shift());) {
      const candidates = [im.src, im.src, ...(im.alts || [])]; // thumbnail twice: transient failures are common
      let error;
      for (const url of candidates) {
        try {
          im.src = await toDataUri(url);
          error = null;
          break;
        } catch (e) {
          error = e;
        }
      }
      delete im.alts;
      if (error) {
        // Never leave a remote URL behind: no external requests from the mirror, ever.
        im.src = null;
        log(`  image not embedded (${error.message}); shown as a labelled placeholder`);
      } else ok++;
    }
  }));
  return { total: jobs.length, embedded: ok };
}
