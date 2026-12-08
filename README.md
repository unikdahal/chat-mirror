# chat-mirror

Mirror shared ChatGPT conversations — **including the interactive widgets** (quizzes, sliders,
steppers, calculators, SVG diagrams) — to a fast static site you can host on GitHub Pages and
read from networks where chatgpt.com is blocked.

## How it works

1. **Fetch.** A share link `chatgpt.com/share/<id>` is backed by a public JSON endpoint
   (`/backend-api/share/<id>`). We download that once (20 MB for a big study chat).
2. **Normalize.** Keep only what is visible: prompts, answers, "worked for…" activity, citations.
   Drop tool output, system prompts, search dumps, memory contents → `chats/<slug>.json.gz`.
3. **Replay widgets.** ChatGPT's rich answers are shipped as compiled UI programs
   (`__dil.jsx("card", …)`, `DIL.useState`). We run those exact programs against our own
   re-implementation of the ~45 UI primitives (Preact), first on the server (so the page is
   fully readable instantly, even without JS), then lazily in your browser when a widget
   scrolls into view (so it becomes interactive).
4. **Publish.** Static HTML + one small JS bundle; KaTeX, fonts, everything self-hosted.
   Nothing on the page talks to any OpenAI domain.

Result for the sample chat: 20 MB JSON → 0.67 MB gzipped page, first paint ≈ 0.3 s.

## Adding a chat — pick whichever is reachable

| Where you are | Do this |
|---|---|
| **Office (no chatgpt.com)** | Open your library site → paste the share link into **Add a chat** → submit the pre-filled GitHub issue. The workflow fetches the chat from GitHub's servers, archives it, rebuilds, opens the new chat in a headless browser (every answer, widget and image), and closes the issue with a link. If that check finds a broken widget, the chat is still published but the issue stays open with a ⚠️ report (`node tools/smoke.mjs <site> <slug>` runs the same check locally). |
| Office, alternative | GitHub → Actions → **Publish chats** → Run workflow → paste link(s). |
| Phone | ChatGPT app → Share → Copy link → paste into the library's **Add a chat** box. |
| Home machine | `npm run add -- <share link>` then `git push`. |
| A chat you don't want to share publicly | At home, run the bookmarklet (`node tools/make-bookmarklet.mjs`) on the conversation page; it downloads the JSON using your session. Then `npm run add -- chat-<id>.json` and push. |

> If GitHub's runners ever get blocked by chatgpt.com's bot protection, the workflow comment
> will say so; use the home-machine route for that chat.

## Reading features

- Contents sidebar with your session headings + reading time; ✓ marks for finished parts
- **Resume where you left off** (per chat, per device), library shows **Continue reading** + % read
- **Search** the whole chat: `/` or `Ctrl/⌘ K`
- **Highlights & notes**: select text → color / note; `Shift N` opens the notes panel; export Markdown
- **Bookmarks** on any section heading (`b`), deep links to sections (`#`)
- Widget state (quiz answers, sliders, checklists) is remembered; **Reset activities** per answer
- Copy any answer as Markdown, download the whole chat as `.md`, print / save as PDF
- Text size, serif/sans, wide layout, focus mode (`[`), dark mode (`t`)
- **Works offline** after one visit (service worker) — installable as an app
- Move progress + notes between devices: Settings → Export / Import
- Keyboard: `j/k` sections, `n/p` prompts, `g` top, `?` help

## Privacy

GitHub Pages on a free account requires a **public** repo, so everything published is encrypted
with the repository secret `CHAT_MIRROR_PASSWORD` (AES-256-GCM, PBKDF2-SHA256 600k):

- chat pages — the HTML holds only ciphertext until a reader enters the password
  (optionally remembered per device); titles are hidden from URLs and the library
- archives in `chats/*.json.enc`
- links submitted through the library's **Add a chat** box (sealed before they go into a
  public issue); links are masked in workflow logs

Pages are `noindex`. Encryption is only as strong as the password: use a long passphrase.
Change it with:

```sh
OLD_PASSWORD='old' CHAT_MIRROR_PASSWORD='new long passphrase' node bin/chat-mirror.mjs rekey
gh secret set CHAT_MIRROR_PASSWORD      # paste the new one
git commit -am "Rekey archives" && git push
```

## Commands

```sh
npm ci
npm run add -- https://chatgpt.com/share/<id>   # or a downloaded .json
npm run build                                  # → site/   (CHAT_MIRROR_PASSWORD=… to lock)
npm run serve                                  # http://localhost:4173
npm test                                       # unit + offline end-to-end checks
npm run test:locked                            # password-locked build checks
node bin/chat-mirror.mjs list | remove <slug> | rekey
```

## Layout

```
bin/chat-mirror.mjs      CLI
src/fetch.mjs            share-link → JSON (HTTP, browser fallback)
src/normalize.mjs        raw JSON → archive format
src/dil/host.js          runs ChatGPT widget programs on Preact
src/dil/primitives.js    card, grid, slider, radio-group, svg, math, … (+ theme.css)
src/render/markdown.mjs  markdown + KaTeX + highlight.js + citations
src/build.mjs            static site generator
src/client/*             browser runtime: lazy widgets, search, notes, resume, offline
.github/workflows/publish.yml
```
