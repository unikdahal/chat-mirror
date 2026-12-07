import { ensureTurn, isLoaded } from './turns.js';
const colors = ['yellow', 'green', 'blue', 'pink'];
const headingSelector = 'h1,h2,h3,.dl-title';
const initialized = new WeakSet();

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function button(text, action, className = 'cm-notes-action', label = text) {
  const node = element('button', className, text);
  node.type = 'button';
  node.setAttribute('aria-label', label);
  node.addEventListener('click', action);
  return node;
}

function indexTurn(turn) {
  const nodes = [];
  const headings = [];
  const parts = [];
  let offset = 0;
  const walker = document.createTreeWalker(turn, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (node.nodeType === Node.TEXT_NODE) {
      if (!node.length) continue;
      nodes.push({ node, start: offset });
      parts.push(node.data);
      offset += node.length;
    } else if (node.matches(headingSelector)) {
      const title = node.textContent.trim().replace(/\s+/g, ' ');
      if (title) headings.push({ offset, title });
    }
  }
  return { nodes, headings, text: parts.join('') };
}

function locate(entry, text) {
  let best = -1;
  let bestContext = -1;
  let bestDistance = Infinity;
  for (let start = text.indexOf(entry.quote); start >= 0; start = text.indexOf(entry.quote, start + 1)) {
    let before = 0;
    let after = 0;
    const end = start + entry.quote.length;
    while (before < entry.prefix.length && text[start - before - 1] === entry.prefix.at(-before - 1)) before++;
    while (after < entry.suffix.length && text[end + after] === entry.suffix[after]) after++;
    const context = before + after;
    const distance = Math.abs(start - entry.offset);
    if (context > bestContext || (context === bestContext && distance < bestDistance)) {
      best = start;
      bestContext = context;
      bestDistance = distance;
    }
  }
  return best;
}

function rangeAt(index, start, end) {
  const { nodes } = index;
  function nodeAt(offset) {
    let low = 0;
    let high = nodes.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (nodes[mid].start <= offset) low = mid + 1;
      else high = mid;
    }
    return nodes[low - 1];
  }
  const first = nodeAt(start);
  const last = nodeAt(end - 1);
  const range = document.createRange();
  range.setStart(first.node, start - first.start);
  range.setEnd(last.node, end - last.start);
  return range;
}

function sectionAt(turn, index, offset) {
  const heading = index.headings.findLast((item) => item.offset <= offset);
  return heading?.title || (turn.classList.contains('cm-user') ? 'Your message' : 'Assistant response');
}

function validEntry(entry) {
  return entry && ['id', 'turnId', 'quote', 'prefix', 'suffix', 'note'].every((key) => typeof entry[key] === 'string')
    && entry.id && entry.quote.length >= 2 && colors.includes(entry.color) && Number.isFinite(entry.offset)
    && Number.isFinite(entry.created) && Number.isFinite(entry.updated);
}

function unwrap(marks) {
  for (const mark of marks) {
    const content = mark.firstChild;
    mark.replaceWith(content);
    // Merge adjacent text only. normalize() could also touch a Preact subtree.
    const previous = content.previousSibling;
    const next = content.nextSibling;
    if (previous?.nodeType === Node.TEXT_NODE) {
      content.insertData(0, previous.data);
      previous.remove();
    }
    if (next?.nodeType === Node.TEXT_NODE) {
      content.appendData(next.data);
      next.remove();
    }
  }
}

function wrapProse(index, entries) {
  const marks = [];
  for (const { node, start } of index.nodes) {
    const end = start + node.length;
    const overlapping = entries.filter((entry) => entry.start < end && entry.end > start);
    if (!overlapping.length || node.parentElement.closest('.dl-root')) continue;
    const edges = new Set();
    for (const entry of overlapping) {
      edges.add(Math.max(entry.start, start));
      edges.add(Math.min(entry.end, end));
    }
    const sorted = [...edges].sort((a, b) => b - a);
    for (let i = 1; i < sorted.length; i++) {
      const left = sorted[i];
      const right = sorted[i - 1];
      const top = overlapping.findLast((entry) => entry.start <= left && entry.end >= right);
      if (!top) continue;
      if (right - start < node.length) node.splitText(right - start);
      const fragment = left === start ? node : node.splitText(left - start);
      const mark = element('mark', 'cm-hl-mark');
      mark.dataset.color = top.color;
      fragment.replaceWith(mark);
      mark.append(fragment);
      marks.push(mark);
    }
  }
  return marks;
}

export function setupNotes(chatId) {
  const thread = document.querySelector('main.cm-thread[data-chat]');
  const header = document.querySelector('.cm-top');
  if (!thread || !header || thread.dataset.chat !== chatId || initialized.has(thread)) return;
  initialized.add(thread);

  const storageKey = `cm-notes:${chatId}`;
  const title = thread.dataset.title || header.querySelector('h1')?.textContent || document.title;
  const turns = new Map([...thread.querySelectorAll('.cm-turn[id]')].map((turn, order) => [turn.id, { turn, order }]));
  const entries = new Map();
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    if (Array.isArray(saved)) for (const entry of saved.filter(validEntry)) entries.set(entry.id, entry);
  } catch {}

  const anchors = new Map();
  const fallbackMarks = new Map();
  const paint = new Map();
  const customHighlights = Boolean(globalThis.CSS?.highlights && globalThis.Highlight);
  if (customHighlights) {
    for (const color of colors) {
      const highlight = new Highlight();
      paint.set(color, highlight);
      CSS.highlights.set(`cm-hl-${color}`, highlight);
    }
  }

  function refreshTurn(turnId) {
    const turn = turns.get(turnId)?.turn;
    if (!turn) return;
    for (const [id, anchor] of anchors) {
      if (anchor.turnId !== turnId) continue;
      paint.get(anchor.color)?.delete(anchor.range);
      anchors.delete(id);
    }
    const oldMarks = fallbackMarks.get(turnId);
    if (oldMarks) {
      unwrap(oldMarks);
      fallbackMarks.delete(turnId);
    }
    const inTurn = [...entries.values()].filter((entry) => entry.turnId === turnId);
    if (!inTurn.length) return;
    let index = indexTurn(turn);
    const resolved = [];
    for (const entry of inTurn) {
      const start = locate(entry, index.text);
      if (start >= 0) resolved.push({ ...entry, start, end: start + entry.quote.length });
    }
    if (!customHighlights && resolved.length) {
      fallbackMarks.set(turnId, wrapProse(index, resolved));
      index = indexTurn(turn);
    }
    for (const entry of resolved) {
      const range = rangeAt(index, entry.start, entry.end);
      const section = sectionAt(turn, index, entry.start);
      anchors.set(entry.id, { range, section, start: entry.start, turnId, color: entry.color });
      paint.get(entry.color)?.add(range);
    }
  }

  const panel = element('dialog', 'cm-notes-panel');
  panel.id = 'cm-notes-panel';
  panel.setAttribute('aria-labelledby', 'cm-notes-title');
  const launcher = button('', togglePanel, 'cm-notes-launcher', 'Open notes');
  launcher.setAttribute('aria-haspopup', 'dialog');
  launcher.setAttribute('aria-controls', panel.id);
  launcher.setAttribute('aria-expanded', 'false');
  launcher.title = 'Notes (Shift+N)';
  launcher.innerHTML = '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 5h11a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H8a3 3 0 0 1-3-3V7a2 2 0 0 1 2-2h1v15m3-11h6m-6 4h4M3 9h4m-4 4h4m-4 4h4"/></svg>';
  const badge = element('span', 'cm-notes-badge');
  badge.setAttribute('aria-hidden', 'true');
  launcher.append(badge);
  header.insertBefore(launcher, header.querySelector('[data-toggle-theme]'));

  const panelHeader = element('header', 'cm-notes-header');
  const panelTitle = element('h2', '', 'Highlights & notes');
  panelTitle.id = 'cm-notes-title';
  const close = button('×', closePanel, 'cm-notes-close', 'Close notes');
  close.autofocus = true;
  panelHeader.append(panelTitle, close);
  const filters = element('div', 'cm-notes-filters');
  const search = element('input', 'cm-notes-search');
  search.type = 'search';
  search.placeholder = 'Search highlights & notes';
  search.setAttribute('aria-label', search.placeholder);
  const filter = element('select', 'cm-notes-filter');
  filter.setAttribute('aria-label', 'Filter by color');
  for (const color of ['', ...colors]) {
    const option = element('option', '', color ? color[0].toUpperCase() + color.slice(1) : 'All colors');
    option.value = color;
    filter.append(option);
  }
  filters.append(search, filter);
  const list = element('div', 'cm-notes-list');
  const footer = element('footer', 'cm-notes-footer');
  const transfer = element('div', 'cm-notes-transfer');
  const file = element('input');
  file.type = 'file';
  file.accept = 'application/json,.json';
  file.hidden = true;
  transfer.append(
    button('Import JSON', () => file.click()),
    button('Export JSON', () => download(JSON.stringify([...entries.values()], null, 2), 'json', 'application/json')),
    file,
  );
  footer.append(
    button('Export Markdown', () => download(markdown(), 'md', 'text/markdown'), 'cm-notes-action cm-notes-primary'),
    button('Copy all', () => copy(markdown())),
    transfer,
  );
  const panelStatus = element('div', 'cm-notes-status');
  panelStatus.setAttribute('role', 'status');
  footer.append(panelStatus);
  panel.append(panelHeader, filters, list, footer);

  const popup = element('div', 'cm-hl-popup');
  const toast = element('div', 'cm-notes-toast');
  toast.setAttribute('role', 'status');
  popup.hidden = toast.hidden = true;
  document.body.append(popup, toast, panel);

  let selectionTimer;
  let toastTimer;
  let flashTimer;
  let positionFrame;
  let activeSelection = null;
  let editing = null;
  let selecting = false;

  function notify(message) {
    clearTimeout(toastTimer);
    panelStatus.textContent = panel.open ? message : '';
    toast.hidden = panel.open;
    toast.textContent = panel.open ? '' : message;
    toastTimer = setTimeout(() => {
      panelStatus.textContent = '';
      toast.hidden = true;
      toast.textContent = '';
    }, 3200);
  }

  function save(changedTurns) {
    let saved = true;
    try {
      localStorage.setItem(storageKey, JSON.stringify([...entries.values()]));
    } catch {
      saved = false;
      notify('Browser storage is unavailable. Export JSON to keep your notes.');
    }
    for (const turnId of changedTurns) refreshTurn(turnId);
    updatePanel();
    return saved;
  }

  function orderedEntries() {
    return [...entries.values()].sort((a, b) => (
      (turns.get(a.turnId)?.order ?? Infinity) - (turns.get(b.turnId)?.order ?? Infinity)
      || (anchors.get(a.id)?.start ?? a.offset) - (anchors.get(b.id)?.start ?? b.offset)
      || a.created - b.created
    ));
  }

  function labelFor(entry) {
    return anchors.get(entry.id)?.section || (typeof entry.section === 'string' && entry.section) || `Turn ${entry.turnId.replace(/^t/, '')}`;
  }

  function groups(items) {
    const result = [];
    for (const entry of items) {
      const label = labelFor(entry);
      const previous = result.at(-1);
      if (previous?.turnId === entry.turnId && previous.label === label) previous.items.push(entry);
      else result.push({ turnId: entry.turnId, label, items: [entry] });
    }
    return result;
  }

  function quoteFor(entry) {
    return typeof entry.displayQuote === 'string' && entry.displayQuote ? entry.displayQuote : entry.quote;
  }

  function renderList() {
    const query = search.value.trim().toLowerCase();
    const items = orderedEntries().filter((entry) => (
      (!filter.value || entry.color === filter.value)
      && [quoteFor(entry), entry.note, labelFor(entry)].some((text) => text.toLowerCase().includes(query))
    ));
    const focused = list.contains(document.activeElement) ? document.activeElement : null;
    const nodes = [];
    for (const group of groups(items)) {
      const section = element('section', 'cm-notes-group');
      section.append(element('h3', '', group.label));
      for (const entry of group.items) {
        const anchored = anchors.has(entry.id);
        const row = element('div', 'cm-notes-entry');
        row.dataset.color = entry.color;
        const quote = quoteFor(entry);
        const label = `${anchored ? 'Go to' : 'Open unattached highlight'}: ${quote.slice(0, 100)}`;
        const jumpButton = button('', () => jumpTo(entry, !anchored), 'cm-notes-entry-main', label);
        jumpButton.append(element('span', 'cm-notes-quote', quote));
        if (entry.note) jumpButton.append(element('span', 'cm-notes-note', entry.note));
        if (!anchored) jumpButton.append(element('span', 'cm-notes-orphan', 'Text unavailable'));
        const editButton = button('Edit', () => jumpTo(entry, true), 'cm-notes-edit', `Edit highlight: ${quote.slice(0, 100)}`);
        for (const control of [jumpButton, editButton]) control.dataset.noteId = entry.id;
        row.append(jumpButton, editButton);
        section.append(row);
      }
      nodes.push(section);
    }
    if (!nodes.length) nodes.push(element('p', 'cm-notes-empty', entries.size ? 'No highlights match your filters.' : 'Select text in the chat to add a highlight or note.'));
    list.replaceChildren(...nodes);
    if (focused) {
      const replacement = [...list.querySelectorAll('button')].find((node) => node.dataset.noteId === focused.dataset.noteId && node.className === focused.className);
      (replacement || search).focus({ preventScroll: true });
    }
  }

  function updatePanel() {
    badge.hidden = entries.size === 0;
    badge.textContent = entries.size > 99 ? '99+' : String(entries.size);
    launcher.setAttribute('aria-label', entries.size ? `Open notes (${entries.size})` : 'Open notes');
    if (panel.open) renderList();
  }

  function togglePanel() {
    if (panel.open) return closePanel();
    hidePopup();
    getSelection()?.removeAllRanges();
    renderList();
    panel.showModal();
    launcher.setAttribute('aria-expanded', 'true');
    close.focus();
  }

  function closePanel() {
    if (!panel.open) return;
    panel.close();
    launcher.setAttribute('aria-expanded', 'false');
    launcher.focus({ preventScroll: true });
  }

  panel.addEventListener('cancel', (event) => {
    event.preventDefault();
    closePanel();
  });
  panel.addEventListener('click', (event) => {
    if (event.target === panel) closePanel();
  });
  search.addEventListener('input', renderList);
  filter.addEventListener('change', renderList);

  function markdown() {
    const lines = [`# ${title.replace(/\s+/g, ' ')} — Highlights & notes`];
    for (const group of groups(orderedEntries())) {
      lines.push(`## ${group.label.replace(/\s+/g, ' ')}`);
      for (const entry of group.items) {
        lines.push(quoteFor(entry).split(/\r?\n/).map((line) => line ? `> ${line}` : '>').join('\n'));
        if (entry.note.trim()) lines.push(entry.note.trim());
      }
    }
    return `${lines.join('\n\n')}\n`;
  }

  function download(content, extension, type) {
    const url = URL.createObjectURL(new Blob([content], { type: `${type};charset=utf-8` }));
    const link = element('a');
    link.download = `${title.replace(/[<>:"/\\|?*\x00-\x1f]/g, '-').trim() || 'chat'}-notes.${extension}`;
    link.href = url;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function copy(text) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Some browsers expose the older clipboard command on local pages only.
      const input = element('textarea', 'cm-notes-copy-source');
      const previous = document.activeElement;
      input.value = text;
      (panel.open ? panel : document.body).append(input);
      input.select();
      let copied = false;
      try { copied = document.execCommand('copy'); } catch {}
      input.remove();
      previous?.focus({ preventScroll: true });
      if (!copied) return notify('Clipboard is unavailable.');
    }
    notify('Copied to clipboard.');
  }

  file.addEventListener('change', async () => {
    const selected = file.files[0];
    file.value = '';
    if (!selected) return;
    try {
      const incoming = JSON.parse(await selected.text());
      if (!Array.isArray(incoming) || !incoming.every(validEntry)) throw new Error('Invalid notes');
      const changed = new Set();
      let count = 0;
      for (const entry of incoming) {
        const old = entries.get(entry.id);
        if (old && entry.updated <= old.updated) continue;
        if (old) changed.add(old.turnId);
        entries.set(entry.id, entry);
        changed.add(entry.turnId);
        count++;
      }
      if (save(changed)) notify(count ? `Imported ${count} ${count === 1 ? 'highlight' : 'highlights'}.` : 'Your notes are already up to date.');
    } catch {
      notify('Could not import this notes file.');
    }
  });

  function currentSelection() {
    const selection = getSelection();
    if (!selection?.rangeCount || selection.isCollapsed) return null;
    const range = selection.getRangeAt(0);
    const selectedTurn = (node) => (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement)?.closest('.cm-turn[id]');
    const turn = selectedTurn(range.startContainer);
    if (!turn || !thread.contains(turn) || turn !== selectedTurn(range.endContainer)) return null;
    const raw = range.toString();
    if (Array.from(raw.trim()).length < 2) return null;
    return { range: range.cloneRange(), turn, raw, displayQuote: selection.toString().trim() };
  }

  function addHighlight(selection, color, withNote = false) {
    const { range, turn, raw, displayQuote } = selection;
    const before = document.createRange();
    before.selectNodeContents(turn);
    before.setEnd(range.startContainer, range.startOffset);
    const offset = before.toString().length + raw.length - raw.trimStart().length;
    const index = indexTurn(turn);
    const quote = raw.trim();
    const now = Date.now();
    const entry = {
      id: globalThis.crypto?.randomUUID?.() || `${now}-${Math.random().toString(36).slice(2)}`,
      turnId: turn.id,
      quote,
      displayQuote,
      prefix: index.text.slice(Math.max(0, offset - 32), offset),
      suffix: index.text.slice(offset + quote.length, offset + quote.length + 32),
      offset,
      section: sectionAt(turn, index, offset),
      color,
      note: '',
      created: now,
      updated: now,
    };
    getSelection()?.removeAllRanges();
    hidePopup();
    entries.set(entry.id, entry);
    save([turn.id]);
    if (withNote) showEditor(entry.id, true);
  }

  function swatches(action, current) {
    const row = element('div', 'cm-hl-colors');
    for (const color of colors) {
      const label = current ? `Change highlight to ${color}` : `Highlight ${color}`;
      const swatch = button('', () => action(color), 'cm-hl-swatch', label);
      swatch.title = label;
      swatch.dataset.color = color;
      if (current) swatch.setAttribute('aria-pressed', String(color === current));
      row.append(swatch);
    }
    return row;
  }

  function hidePopup() {
    if (editing && popup.contains(document.activeElement)) launcher.focus({ preventScroll: true });
    activeSelection = editing = null;
    popup.hidden = true;
  }

  function showSelection() {
    if (panel.open || editing || selecting) return;
    const selection = currentSelection();
    if (!selection) return hidePopup();
    activeSelection = selection;
    popup.dataset.mode = 'selection';
    popup.setAttribute('role', 'group');
    popup.setAttribute('aria-label', 'Selected text actions');
    if (popup.hidden) {
      popup.replaceChildren(
        swatches((color) => addHighlight(activeSelection, color)),
        button('Note', () => addHighlight(activeSelection, 'yellow', true), 'cm-hl-action'),
        button('Copy', () => {
          copy(activeSelection.displayQuote || activeSelection.raw.trim());
          getSelection()?.removeAllRanges();
          hidePopup();
        }, 'cm-hl-action', 'Copy selected text'),
      );
    }
    popup.hidden = false;
    positionPopup();
  }

  function showEditor(id, focusNote = false) {
    const entry = entries.get(id);
    if (!entry) return;
    activeSelection = null;
    editing = id;
    popup.dataset.mode = 'editor';
    popup.setAttribute('role', 'dialog');
    popup.setAttribute('aria-label', 'Edit highlight');
    const heading = element('div', 'cm-hl-editor-heading');
    const palette = swatches((color) => {
      if (entry.color === color) return;
      entry.color = color;
      entry.updated = Date.now();
      save([entry.turnId]);
      for (const node of palette.children) node.setAttribute('aria-pressed', String(node.dataset.color === color));
    }, entry.color);
    heading.append(palette, button('×', hidePopup, 'cm-notes-close', 'Close highlight editor'));
    const textarea = element('textarea', 'cm-hl-note');
    textarea.value = entry.note;
    textarea.rows = 3;
    textarea.placeholder = 'Add a note…';
    textarea.setAttribute('aria-label', 'Note');
    const actions = element('div', 'cm-hl-editor-actions');
    actions.append(
      button('Copy quote', () => copy(quoteFor(entry)), 'cm-hl-action'),
      button('Delete', () => {
        entries.delete(id);
        hidePopup();
        if (save([entry.turnId])) notify('Highlight deleted.');
      }, 'cm-hl-action cm-hl-delete', 'Delete highlight'),
      button('Save', () => {
        entry.note = textarea.value;
        entry.updated = Date.now();
        hidePopup();
        if (save([])) notify('Note saved.');
      }, 'cm-hl-action cm-notes-primary', 'Save note'),
    );
    popup.replaceChildren(heading, element('blockquote', 'cm-hl-quote', quoteFor(entry)), textarea, actions);
    popup.hidden = false;
    positionPopup();
    (focusNote ? textarea : palette.querySelector('[aria-pressed="true"]')).focus({ preventScroll: true });
  }

  function positionPopup() {
    if (popup.hidden) return;
    const viewport = window.visualViewport;
    const left = viewport?.offsetLeft ?? 0;
    const top = viewport?.offsetTop ?? 0;
    const width = viewport?.width ?? document.documentElement.clientWidth;
    const height = viewport?.height ?? innerHeight;
    const right = left + width;
    const bottom = top + height;
    const range = editing ? anchors.get(editing)?.range : activeSelection?.range;
    const visibleTop = Math.max(top, header.getBoundingClientRect().bottom);
    const rects = range ? [...range.getClientRects()].filter((rect) => rect.width && rect.height && rect.bottom > visibleTop && rect.top < bottom && rect.right > left && rect.left < right) : [];
    if (!rects.length && !editing) {
      popup.style.visibility = 'hidden';
      return;
    }
    popup.style.visibility = '';
    popup.style.setProperty('--cm-hl-popup-space', `${Math.max(0, bottom - visibleTop - 16)}px`);
    const bounds = popup.getBoundingClientRect();
    const first = rects[0];
    const last = rects.at(-1);
    const touch = matchMedia('(pointer: coarse)').matches;
    const above = first ? first.top - bounds.height - 9 : Infinity;
    const below = last ? last.bottom + (touch ? 16 : 9) : Infinity;
    let y = touch || above < visibleTop + 8 ? below : above;
    if (y + bounds.height > bottom - 8) y = above;
    if (!first) y = top + (height - bounds.height) / 2;
    const reference = touch ? last : first;
    const x = reference ? reference.left + reference.width / 2 : left + width / 2;
    popup.style.left = `${Math.max(left + 8, Math.min(x - bounds.width / 2, right - bounds.width - 8))}px`;
    popup.style.top = `${Math.max(visibleTop + 8, Math.min(y, bottom - bounds.height - 8))}px`;
  }

  function queuePosition() {
    if (!popup.hidden && !positionFrame) positionFrame = requestAnimationFrame(() => {
      positionFrame = 0;
      positionPopup();
    });
  }

  function flash(range) {
    clearTimeout(flashTimer);
    if (customHighlights) {
      const highlight = new Highlight(range);
      highlight.priority = 1;
      CSS.highlights.set('cm-hl-flash', highlight);
      flashTimer = setTimeout(() => CSS.highlights.delete('cm-hl-flash'), 1100);
    } else {
      document.querySelectorAll('.cm-hl-flash-target').forEach((node) => node.classList.remove('cm-hl-flash-target'));
      const target = range.startContainer.parentElement;
      target.classList.add('cm-hl-flash-target');
      flashTimer = setTimeout(() => target.classList.remove('cm-hl-flash-target'), 1100);
    }
  }

  function jumpTo(entry, edit = false) {
    closePanel();
    const turn = turns.get(entry.turnId)?.turn;
    if (turn && !isLoaded(turn)) {
      // Highlight in an answer that has not loaded yet: load it, then jump.
      ensureTurn(turn).then(() => jumpTo(entry, edit)).catch(() => {});
      return;
    }
    if (!turn || !anchors.has(entry.id)) {
      if (edit) showEditor(entry.id, true);
      return;
    }
    const start = anchors.get(entry.id).range.startContainer.parentElement;
    for (let parent = start; parent !== turn && parent; parent = parent.parentElement) {
      if (parent.tagName === 'DETAILS') parent.open = true;
    }
    start.scrollIntoView({ block: 'center' });
    requestAnimationFrame(() => {
      const range = anchors.get(entry.id)?.range;
      if (range) {
        const rect = range.getClientRects()[0];
        if (rect) window.scrollBy(0, rect.top - innerHeight * 0.37);
        flash(range);
      }
      if (edit) showEditor(entry.id, true);
    });
  }

  function queueSelection() {
    clearTimeout(selectionTimer);
    selectionTimer = setTimeout(showSelection, 85);
  }

  thread.addEventListener('pointerdown', () => { selecting = true; });
  document.addEventListener('pointerup', () => {
    if (selecting) {
      selecting = false;
      queueSelection();
    }
  });
  document.addEventListener('pointercancel', () => {
    selecting = false;
    queueSelection();
  });
  document.addEventListener('selectionchange', queueSelection);
  popup.addEventListener('pointerdown', (event) => {
    if (activeSelection && event.target.closest('button')) event.preventDefault();
  });
  document.addEventListener('click', (event) => {
    const path = event.composedPath();
    if (panel.open || path.includes(panel) || path.includes(popup) || path.includes(launcher)) return;
    if (currentSelection()) return;
    const turn = event.target.closest('.cm-turn');
    if (event.detail && turn && !event.target.closest('a,button,input,select,textarea,label,summary')) {
      for (const [id, anchor] of [...anchors].reverse()) {
        if (anchor.turnId !== turn.id) continue;
        if ([...anchor.range.getClientRects()].some((rect) => event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom)) {
          showEditor(id);
          return;
        }
      }
    }
    hidePopup();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && (panel.open || !popup.hidden)) {
      event.preventDefault();
      if (panel.open) closePanel();
      else {
        if (activeSelection) getSelection()?.removeAllRanges();
        hidePopup();
      }
      return;
    }
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.repeat) return;
    const typing = event.target.isContentEditable || event.target.matches?.('input:not([type=range]),textarea,select');
    if (event.shiftKey && event.key.toLowerCase() === 'n' && !typing) {
      event.preventDefault();
      togglePanel();
    } else if (!typing && !panel.open && !editing && event.key === 'h') {
      const selection = currentSelection();
      if (selection) {
        event.preventDefault();
        addHighlight(selection, 'yellow');
      }
    }
  });
  window.addEventListener('scroll', queuePosition, { capture: true, passive: true });
  window.addEventListener('resize', queuePosition);
  window.visualViewport?.addEventListener('resize', queuePosition);
  window.visualViewport?.addEventListener('scroll', queuePosition);

  const dirtyTurns = new Set();
  let reanchorTimer;
  const widgetObserver = new MutationObserver((mutations) => {
    for (const { target } of mutations) {
      const node = target.nodeType === Node.ELEMENT_NODE ? target : target.parentElement;
      const turnId = node?.closest('.cm-turn')?.id;
      if (turnId && [...entries.values()].some((entry) => entry.turnId === turnId)) dirtyTurns.add(turnId);
    }
    if (dirtyTurns.size && !reanchorTimer) reanchorTimer = setTimeout(() => {
      reanchorTimer = null;
      for (const turnId of dirtyTurns) refreshTurn(turnId);
      dirtyTurns.clear();
      if (panel.open) renderList();
      queuePosition();
    }, 75);
  });
  // Widgets re-render on activation: re-anchor highlights in them (only where there are any).
  const watchWidgets = (turn) => {
    if (![...entries.values()].some((entry) => entry.turnId === turn.id)) return;
    for (const widget of turn.querySelectorAll('.dl-root')) {
      widgetObserver.observe(widget, { childList: true, characterData: true, subtree: true });
    }
  };
  thread.querySelectorAll('.cm-turn[id]').forEach(watchWidgets);
  // Answers arrive later (loaded when scrolled near): paint their highlights then.
  thread.addEventListener('cm:turn', (e) => {
    const turn = e.detail.turn;
    watchWidgets(turn);
    refreshTurn(turn.id);
    updatePanel();
  });
  for (const turnId of new Set([...entries.values()].map((entry) => entry.turnId))) refreshTurn(turnId);
  updatePanel();
}
