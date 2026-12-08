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
| **Office (no chatgpt.com)** | Open your library site → paste one or more share links into **Add chats** → submit the pre-filled GitHub issue. The library then shows *Publishing…* and reloads by itself when the chat is live. The workflow fetches the chat from GitHub's servers, archives it, rebuilds, opens the new chat in a headless browser (every answer, widget and image), and closes the issue with a link. The site goes live as soon as it is built; the browser check runs alongside the deploy, not before it. If that check finds a broken widget, the chat is still published but the issue stays open with a ⚠️ report (`node tools/smoke.mjs <site> <slug>` runs the same check locally). |
| Office, alternative | GitHub → Actions → **Publish chats** → Run workflow → paste link(s). |
| Phone (Android) | Install the library (browser menu → *Install app*), then ChatGPT app → Share → **Chats**: the library opens with the link filled in; tap **Add**. |
| Phone (any) | ChatGPT app → Share → Copy link → paste into the library's **Add chats** box. |
| **A chat you continued** | Nothing to do here: in ChatGPT press Share → *Update link*. Every day the workflow re-fetches each archived share link and republishes the chats that changed (keeping their library name and position). Run it now: Actions → **Publish chats** → *Re-fetch every archived chat*. Locally: `node bin/chat-mirror.mjs refresh`. |
| Home machine | `npm run add -- <share link>` then `git push`. |
| A chat you don't want to share publicly | At home, run the bookmarklet (`node tools/make-bookmarklet.mjs`) on the conversation page; it downloads the JSON using your session. Then `npm run add -- chat-<id>.json` and push. |

> If GitHub's runners ever get blocked by chatgpt.com's bot protection, the workflow comment
> will say so; use the home-machine route for that chat.

## Studying

- **Search every chat** from the library: type in the search box (or press `/`). Matches
  come grouped by chat, with the section they are in; a click opens the chat at that passage
  and highlights it. Works on locked sites once the library is unlocked, and offline for
  chats you have opened.
- **Review deck**: every highlight you make (select text → pick a color) becomes a review
  card. The library shows how many are due; press `r` or **Review** to go through them:
  the highlighted words are hidden, your note and the section are the prompt, `Space`
  reveals, `1`–`4` rates (Again / Hard / Good / Easy). Spaced repetition schedules the next
  review (10 min … days … months); 20 new cards a day. **Open in chat** jumps to the passage.
  The schedule is part of Settings → Export / Import, like notes.
- **Flashcards from your chats** join the deck automatically: every flashcard deck
  ChatGPT made in a chat (deduped) — your highlights come first among new cards; a
  checkbox leaves them out. The strip shows reviews today and your day streak.
- **One chat at a time**: a chip per chat with cards due, or Settings → *Review this
  chat's cards* on any chat page.
- **Search all chats from inside a chat**: the last entry of the in-chat search (`/`).

## Reading features

- Contents sidebar with your session headings + reading time; ✓ marks for finished parts
- **Resume where you left off** (per chat, per device), library shows **Continue reading** + % read
- **Search** the whole chat: `/` or `Ctrl/⌘ K`
- **Highlights & notes**: select text → color / note; `Shift N` opens the notes panel; export Markdown
- **Bookmarks** on any section heading (`b`), deep links to sections (`#`)
- Widget state (quiz answers, sliders, checklists) is remembered; **Reset activities** per answer
- Copy any answer as Markdown, download the whole chat as `.md`, print / save as PDF
- Text size, serif/sans, wide layout, focus mode (`[`), dark mode (`t`)
- **Works offline** after one visit (service worker) — installable as an app. Saved chats
  stay saved when the site is updated: only a chat that itself changed is fetched again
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
npm test                                       # unit tests + browser checks (synthetic chats, no setup)
npm run test:unit                              # unit tests only
npm run test:locked                            # password-locked build checks
node test/run.mjs --only study,offline         # some browser suites
node bin/chat-mirror.mjs refresh               # re-fetch archived share links, keep what changed
node bin/chat-mirror.mjs list | remove <slug> | rekey
```

Tests run on any clone: `test/fixtures/synthetic-share.mjs` generates study chats with
every kind of widget (your own `fixtures/sample-share.json` is used too when present).
GitHub runs them on every pull request and code push (`.github/workflows/test.yml`).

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
src/client/study.js      library-wide search, review deck (spaced repetition), jump-to-passage
.github/workflows/publish.yml
```
