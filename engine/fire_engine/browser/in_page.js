// Asked of a page in a world of Fire's own: the page can't see or change it. `fireTell` is the way back (pages.py).
(() => {
  if (globalThis.__fire) return;
  const words = (text, most) => (text || '').replace(/\s+/g, ' ').trim().slice(0, most);

  let picked = null, orca = null, suggests = null, suggested = false;

  const tell = (what) => { try { globalThis.fireTell(JSON.stringify(what)); } catch { /* the pane is gone */ } };

  globalThis.__fire = {
    /** Orca's picker (orca_pick.js), which comes once the person points at something here. */
    point(picker) { orca = picker; },
    /** What the person points at, and its box in this window. */
    at(x, y) {
      if (!orca) return 'no picker';
      picked = orca.hit(x, y);
      const box = picked && orca.rect(picked);
      return box && { x: box.x, y: box.y, w: box.width, h: box.height, tag: picked.localName };
    },
    /** All that Orca says of it, and `note`, its words for the agent. */
    about: () => orca.extract(picked),
    note: (about) => orca.note(about),
    /** Where the frame it is draws its own page, which has this size: another site's, so only the engine looks into it. */
    within: (width, height) => orca.frame(picked, width, height),
    /** The size of the page in the frame it is. The frame knows: what the page itself says has the pane's zoom in it or not,
     *  by how Chromium films it. */
    size: () => {
      const style = getComputedStyle(picked);
      const less = (...names) => names.reduce((sum, name) => sum + parseFloat(style[name]), 0);
      return { w: picked.clientWidth - less('paddingLeft', 'paddingRight'), h: picked.clientHeight - less('paddingTop', 'paddingBottom') };
    },
    picked: () => picked,
    /** A part of a picture of this window (a PNG), its box in the window's own points. */
    async crop(image, box) {
      const whole = await createImageBitmap(new Blob([Uint8Array.from(atob(image), (one) => one.charCodeAt(0))]));
      const wide = whole.width / box.across, high = whole.height / box.down;
      const width = Math.max(1, Math.round(box.w * wide)), height = Math.max(1, Math.round(box.h * high));
      const part = new OffscreenCanvas(width, height);
      part.getContext('2d').drawImage(whole, -Math.round(box.x * wide), -Math.round(box.y * high));
      const bytes = new Uint8Array(await (await part.convertToBlob()).arrayBuffer());
      let said = '';
      for (let i = 0; i < bytes.length; i += 32768) said += String.fromCharCode(...bytes.subarray(i, i + 32768));
      return btoa(said);
    },
    /** Where the caret stands, for the list of an input method (Japanese, Chinese). */
    caret() {
      let doc = document, dx = 0, dy = 0, el = doc.activeElement;
      for (;;) {
        if (el?.shadowRoot?.activeElement) { el = el.shadowRoot.activeElement; continue; }
        let inner = null;
        try { inner = el?.contentDocument; } catch { /* another site's */ }
        if (!inner) break;
        const box = el.getBoundingClientRect(); dx += box.left; dy += box.top; doc = inner; el = inner.activeElement;
      }
      if (!el) return null;
      const range = el.isContentEditable && doc.getSelection()?.rangeCount ? doc.getSelection().getRangeAt(0).getClientRects()[0] : null;
      const box = range || el.getBoundingClientRect();
      return { x: box.left + dx, y: box.top + dy, h: box.height };
    },
    /** What Copy or Cut takes here: the page's own answer when it gives one, else the selection. */
    copy(cut) {
      own = performance.now();
      let taken = null;
      const hear = (event) => {
        const own = event.clipboardData;
        if (event.defaultPrevented && own) taken = { text: own.getData('text/plain'), html: own.getData('text/html') };
      };
      window.addEventListener('copy', hear); window.addEventListener('cut', hear);
      const el = document.activeElement, chosen = getSelection();
      let text = '', html = '';
      if (el && typeof el.selectionStart === 'number' && el.type !== 'password') text = el.value.slice(el.selectionStart, el.selectionEnd);
      else if (chosen && !chosen.isCollapsed) {
        text = chosen.toString();
        const box = document.createElement('div');
        for (let i = 0; i < chosen.rangeCount; i++) box.append(chosen.getRangeAt(i).cloneContents());
        html = box.innerHTML;
      }
      document.execCommand(cut ? 'cut' : 'copy');
      window.removeEventListener('copy', hear); window.removeEventListener('cut', hear);
      return taken?.text || taken?.html ? taken : { text, html };
    },
    /** Undo, Redo and Select All, as the menu asks them. */
    edit: (what) => document.execCommand(what),
    /** The picture the menu is of, as it is drawn: for one only the page itself has. Null for another site's. */
    drawn() {
      if (!drawing?.isConnected) return null;
      const board = document.createElement('canvas');
      board.width = drawing.naturalWidth; board.height = drawing.naturalHeight;
      board.getContext('2d').drawImage(drawing, 0, 0);
      try { return board.toDataURL('image/png'); } catch { return null; }
    },
    /** The person's clipboard, put where this browser's own Paste finds it. */
    hold(text, html) {
      own = performance.now();
      const put = (event) => {
        event.preventDefault(); event.stopImmediatePropagation();
        event.clipboardData.setData('text/plain', text);
        if (html) event.clipboardData.setData('text/html', html);
      };
      window.addEventListener('copy', put, true);
      const done = document.execCommand('copy');
      window.removeEventListener('copy', put, true);
      return done;
    },
    /** A copied picture: the page gets it as a paste of a file. */
    pasteFile(name, type, data) {
      const bytes = Uint8Array.from(atob(data), (letter) => letter.charCodeAt(0));
      const held = new DataTransfer();
      held.items.add(new File([bytes], name, { type }));
      let el = document.activeElement || document.body;
      while (el.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
      return el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: held, bubbles: true, cancelable: true, composed: true }));
    },
    /** What the person picked for the day, time or colour the page asked for. */
    fill(value) {
      if (!asked || !asked.isConnected) return false;
      asked.focus();
      if (asked.value !== value) {
        asked.value = value;
        asked.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
        asked.dispatchEvent(new Event('change', { bubbles: true }));
      }
      return true;
    },
    /** What the page tells whoever looks at it: its messages, and what it finds wrong with a field. A list of controls has neither. */
    said() {
      const seen = (el) => el.checkVisibility({ visibilityProperty: true, opacityProperty: true });
      const messages = [...document.querySelectorAll('[role=alert],[role=status],[aria-live=polite],[aria-live=assertive]')].filter(seen).map((el) => words(el.innerText, 300));
      const wrong = [...document.querySelectorAll(':user-invalid')].filter((el) => el.validationMessage && seen(el))
        .map((el) => words(`${el.labels?.[0]?.innerText || el.getAttribute('aria-label') || el.placeholder || el.name || el.localName}: ${el.validationMessage}`, 300));
      // A field that suggests as one types: what it offers, often there only for a person's eyes, and what it holds once one was taken.
      if (document.activeElement?.matches('input[role=combobox], input[aria-autocomplete], input[aria-haspopup=listbox]') && document.activeElement !== suggests) { suggests = document.activeElement; suggested = false; }
      const offers = suggests?.isConnected && suggests.value
        ? [...document.querySelectorAll('[role=option]')].filter((el) => seen(el) && !el.closest('select')).slice(0, 10).map((el) => words(el.innerText, 80)) : null;
      const holds = offers && !offers.length && suggested ? words(suggests.value, 80) : null;
      if (holds) suggests = null;
      else if (offers?.length) suggested = true;
      return { words: [...new Set([...messages, ...wrong])].filter(Boolean).slice(0, 5), offers: offers?.length || (!holds && suggests === document.activeElement) ? offers : null, holds };
    },
    /** What the page reads: all of it when it is short, else how long it is. */
    reads(most) {
      const text = (document.body?.innerText ?? '').replace(/\n\s*\n+/g, '\n').trim();
      return { at: location.href.replace(/#(?!\/).*/, ''), size: text.length, text: text.length > most ? null : text };
    },
    /** Find: the next place these words stand, chosen and in view; which one it is, and of how many. */
    find(text, by) {
      if (!text.trim()) { hits = []; getSelection().removeAllRanges(); return { now: 0, total: 0 }; }
      if (!by || !hits.length || hits.some((range) => !range.startContainer.isConnected)) {
        hits = look(text);
        const seen = hits.findIndex((range) => range.getBoundingClientRect().bottom > 0);
        hit = by ? Math.min(hit, hits.length - 1) : Math.max(0, seen);
      } else hit = (hit + by + hits.length) % hits.length;
      const range = hits[hit];
      if (!range) { getSelection().removeAllRanges(); return { now: 0, total: 0 }; }
      getSelection().setBaseAndExtent(range.startContainer, range.startOffset, range.endContainer, range.endOffset);
      const inView = () => { const box = range.getBoundingClientRect(); return box.top >= 0 && box.bottom <= innerHeight && box.left >= 0 && box.right <= innerWidth; };
      if (!inView()) range.startContainer.parentElement?.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
      if (!inView()) scrollBy({ top: range.getBoundingClientRect().top - innerHeight / 2, behavior: 'instant' });
      return { now: hit + 1, total: hits.length };
    },
    choose(index) {
      if (!asked || !asked.isConnected) return false;
      if (asked.tagName === 'INPUT') return this.fill(offered(asked)[index]?.value ?? asked.value);
      asked.focus();
      if (asked.selectedIndex !== index) {
        asked.selectedIndex = index;
        asked.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
        asked.dispatchEvent(new Event('change', { bubbles: true }));
      }
      return true;
    },
  };

  // What a field with words to offer (a datalist) offers now.
  const offered = (field) => {
    const typed = field.value.toLowerCase(), rows = [...field.list.options].filter((row) => !row.disabled);
    const near = rows.filter((row) => `${row.value} ${row.label}`.toLowerCase().includes(typed));
    return (near.length ? near : rows).slice(0, 500);
  };

  // The words of the page as drawn, for Find: a run of text per block, each letter's place known.
  let hits = [], hit = 0, own = -Infinity;
  function look(text) {
    const wanted = new RegExp(text.trim().replace(/[.*+?^${}()|[\]\\/]/g, '\\$&').replace(/\s+/g, '\\s+'), 'giu');
    const parts = [], starts = [], blocks = new Map();
    let all = '', block = null;
    const blockOf = (el) => {
      if (!el) return null;
      if (!blocks.has(el)) blocks.set(el, getComputedStyle(el).display.startsWith('inline') ? blockOf(el.parentElement || el.getRootNode().host) : el);
      return blocks.get(el);
    };
    const walk = (node) => {
      for (let at = node.firstChild; at; at = at.nextSibling) {
        if (at.nodeType === 3 && at.data.trim()) {
          const now = blockOf(at.parentElement || at.getRootNode().host);
          if (now !== block) { all += '\n\u0000'; block = now; }
          parts.push(at); starts.push(all.length); all += at.data;
        } else if (at.nodeType === 1 && !/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|TEXTAREA|SELECT)$/i.test(at.tagName)) {
          if (at.checkVisibility && !at.checkVisibility({ visibilityProperty: true }) && getComputedStyle(at).display !== 'contents') continue;
          if (at.shadowRoot) walk(at.shadowRoot);
          walk(at);
        }
      }
    };
    walk(document.body || document.documentElement);
    const place = (index) => {
      let low = 0, high = starts.length - 1;
      while (low < high) { const mid = (low + high + 1) >> 1; if (starts[mid] <= index) low = mid; else high = mid - 1; }
      return [parts[low], Math.min(index - starts[low], parts[low].length)];
    };
    return [...all.matchAll(wanted)].slice(0, 9999).map((one) => {
      const range = document.createRange(), [from, at] = place(one.index), [to, end] = place(one.index + one[0].length - 1);
      try { range.setStart(from, at); range.setEnd(to, end + 1); } catch { /* across a shadow root: its first part */ }
      return range;
    });
  }

  // The page copied something itself (its own Copy button): the pane passes it on.
  navigator.clipboard?.addEventListener?.('clipboardchange', () => { if (performance.now() - own > 1000) tell({ t: 'clip' }); });

  // A day, a time or a colour to pick opens outside the page's own picture too, and so does a field's list of words.
  const DAYS = ['date', 'time', 'month', 'week', 'datetime-local'];
  const pick = (event) => {
    const el = event.composedPath()[0];
    if (!event.isTrusted || el?.tagName !== 'INPUT' || el.disabled || el.readOnly) return;
    const box = el.getBoundingClientRect(), style = getComputedStyle(el), day = DAYS.includes(el.type);
    const atEnd = Math.abs(event.clientX - (style.direction === 'rtl' ? box.left : box.right)) < parseFloat(style.fontSize) * 1.5 + parseFloat(style.paddingInlineEnd);
    const key = event.type === 'keydown';
    if (key ? !(event.key === 'ArrowDown' && (event.altKey ? day || el.list : !day && el.list)) : !(el.type === 'color' || ((day || el.list) && atEnd))) return;
    if (!day && el.type !== 'color' && !offered(el).length) return;
    event.preventDefault();
    asked = el;
    const place = { x: box.left, y: box.top, w: box.width, h: box.height };
    if (day || el.type === 'color') tell({ t: 'day', kind: el.type, now: el.value, least: el.min, most: el.max, step: el.step, ...place });
    else tell({ t: 'list', now: -1, rows: offered(el).map((row) => ({ label: words(row.label || row.value, 120), off: false })), ...place });
  };
  window.addEventListener('click', pick, true);
  window.addEventListener('keydown', pick, true);

  // A list to choose from opens outside the page's own picture, so the pane draws it.
  let asked = null;
  const list = (event) => {
    const el = event.composedPath()[0];
    const select = el?.closest?.('select');
    if (!event.isTrusted || !select || select.multiple || select.size > 1 || select.disabled) return;
    if (event.type === 'keydown' && !([' ', 'Enter'].includes(event.key) || (event.altKey && event.key === 'ArrowDown'))) return;
    event.preventDefault();
    select.focus();
    asked = select;
    const box = select.getBoundingClientRect();
    tell({ t: 'list', x: box.left, y: box.top, w: box.width, h: box.height, now: select.selectedIndex,
      rows: [...select.options].slice(0, 500).map((row) => ({ label: words(row.label, 120), off: row.disabled || !!row.closest('optgroup')?.disabled })) });
  };
  window.addEventListener('mousedown', list, true);
  window.addEventListener('keydown', list, true);

  // The middle button pastes on Linux. The person's own words come from the pane; this browser's own would come on top.
  window.addEventListener('mouseup', (event) => { if (event.button === 1 && event.isTrusted) event.preventDefault(); });

  // A right press the page has no answer to: the pane draws Fire's menu. Asked after the page, which may say no anywhere.
  let drawing = null;
  window.addEventListener('contextmenu', (event) => {
    if (!event.isTrusted) return;
    const path = event.composedPath().filter((el) => el.nodeType === 1), el = path[0];
    setTimeout(() => {
      if (event.defaultPrevented || !el) return;
      const typing = el.isContentEditable || (/^(input|textarea)$/i.test(el.tagName) && typeof el.selectionStart === 'number');
      const chosen = typing && !el.isContentEditable ? (el.type === 'password' ? '' : el.value.slice(el.selectionStart, el.selectionEnd)) : String(getSelection());
      drawing = el.tagName === 'IMG' && el.naturalWidth ? el : null;
      const image = drawing ? drawing.currentSrc || drawing.src : '';
      tell({ t: 'menu', typing: typing && !el.readOnly && !el.disabled, chosen: chosen.trim().slice(0, 2000), link: path.find((one) => one.localName === 'a' && one.href)?.href || '',
        image: image.startsWith('data:') ? 'data:' : image });
    });
  }, true);

  let shape = 'default';
  window.addEventListener('mousemove', (event) => {
    const el = event.composedPath()[0];
    if (!el || el.nodeType !== 1) return;
    let now = getComputedStyle(el).cursor;
    if (now === 'auto') now = el.matches?.('input:not([type=button],[type=submit],[type=checkbox],[type=radio],[type=range],[type=file]), textarea, [contenteditable]') ? 'text' : 'default';
    if (now !== shape) { shape = now; tell({ t: 'cursor', shape }); }
  }, { capture: true, passive: true });

  // A page that changes its own name once it is there (new mail, a build that ended): Chromium says nothing of it.
  if (window === window.top) document.addEventListener('DOMContentLoaded', () => {
    let name = document.title, soon = 0;
    if (document.head) new MutationObserver(() => {
      if (!soon && document.title !== name) soon = setTimeout(() => { soon = 0; name = document.title; tell({ t: 'title' }); }, 250);
    }).observe(document.head, { childList: true, subtree: true, characterData: true });
  });
})();
