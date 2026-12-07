// Bookmarklet source. Run on a chatgpt.com conversation page (your own, logged in)
// or on a /share/ page. Downloads the raw conversation JSON, which
// `chat-mirror add <file>.json` turns into an archive — no share link needed.
// Build the bookmarklet URL with:  node tools/make-bookmarklet.mjs
(async () => {
  const m = location.pathname.match(/\/(c|share)\/(?:e\/)?([0-9a-f-]{36})/i);
  if (!m) return alert('Open a conversation (or a /share/ link) first.');
  const [, kind, id] = m;
  let url = `/backend-api/share/${id}`;
  const headers = { Accept: 'application/json' };
  if (kind === 'c') {
    const s = await fetch('/api/auth/session', { credentials: 'include' }).then((r) => r.json());
    if (!s.accessToken) return alert('Not logged in.');
    headers.Authorization = `Bearer ${s.accessToken}`;
    url = `/backend-api/conversation/${id}`;
  }
  const r = await fetch(url, { credentials: 'include', headers });
  if (!r.ok) return alert(`Export failed: HTTP ${r.status}`);
  const blob = await r.blob();
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `chat-${id}.json`;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
    a.remove();
  }, 1000);
})();
