// The squeeze detector: on a page as drawn, every text that has no room. A comment (a note, a reason, a warning, a
// progress or failure line) has a length nobody knows when the layout is made, so the layout must hold for any.
//
//   import { findSqueezes, stretch } from 'tools/squeeze.mjs';
//   await page.evaluate(findSqueezes, NUMBERS)     what is squeezed now
//   await page.evaluate(stretch, { mode: 'twice' }) the same screen with every sentence at twice its length; run
//                                                  findSqueezes again, then `await page.evaluate(unstretch)`
//
// Both functions run inside the page (page.evaluate sends their source), so neither reads anything of this module. They
// change nothing in the product: `stretch` writes the page's text nodes and keeps what they said.
// tools/check-squeeze.mjs is the check; tools/squeeze-watch.mjs looks at an e2e suite's screens.

/** What counts as squeezed. Each number was set on the known case (the memory note inside "Better", Voice settings on an
 *  8 GB machine: 9 to 11 characters wide, 9 to 11 lines) and on Fire's good screens, which stay quiet. */
export const NUMBERS = Object.freeze({
  narrow: 12,        // a box narrower than this many characters of its own font …
  narrowLines: 3,    // … is squeezed once its text takes this many lines
  tower: 20,         // a box narrower than this many characters …
  towerLines: 6,     // … is squeezed once its text takes this many lines (the same column, a little wider)
  word: 20,          // a word up to this long must stay whole; a longer one (a path, a model id) may break
  slack: 2,          // pixels a glyph or a rounding may stick out
  part: 0.2,         // the part of a line's height that must be hidden, or covered, before it counts
  tall: 12,          // a box taller than this many lines is a frame, not a row whose height was set for one
  readable: 6,       // an ellipsis that leaves fewer characters than this leaves nothing to read
});

/** Every squeezed text on the page: { kind, text, at, width, chars, lines, box }.
 *  kinds: squeezed, broken-word, cut, overflow, over-neighbour, nothing-left. */
export function findSqueezes(numbers) {
  const { narrow, narrowLines, tower, towerLines, word: WORD, slack, part, readable, tall } = numbers;
  const found = [];
  const canvas = document.createElement('canvas').getContext('2d');
  const styles = new Map();
  const css = (el) => { let s = styles.get(el); if (!s) styles.set(el, s = getComputedStyle(el)); return s; };
  // Code, terminals, editors and pictures lay their own text out: they scroll, or are as wide as what they show.
  const OWN_LAYOUT = 'script, style, noscript, svg, canvas, textarea, select, option, pre, .xterm, .monaco-editor, .katex, .fm-text-viewport, [data-squeeze-skip]';
  const parentOf = (el) => el.assignedSlot ?? el.parentElement ?? el.getRootNode()?.host ?? null;
  const name = (el) => {
    const cls = [...el.classList].filter((c) => !/\d{3,}|^css-|[[\]:!]/.test(c)).slice(0, 2).join('.');
    return cls ? `.${cls}` : el.getAttribute('role') ? `${el.localName}[role=${el.getAttribute('role')}]` : el.localName;
  };
  /** Where a text is: its own box and up to two named boxes around it, the same on every run. */
  const place = (el) => {
    const chain = [name(el)];
    for (let up = parentOf(el); up && chain.length < 3; up = parentOf(up)) if (up.classList.length && up !== document.body) chain.unshift(name(up));
    return chain.join(' ');
  };
  const inline = (el) => /^(inline|contents|ruby)$/.test(css(el).display);
  const blockOf = (el) => { let at = el; while (at && inline(at) && parentOf(at)) at = parentOf(at); return at; };
  const seen = (el) => el.checkVisibility?.({ visibilityProperty: true, opacityProperty: true, contentVisibilityAuto: true }) !== false;
  const charOf = (el) => { const s = css(el); canvas.font = `${s.fontStyle} ${s.fontWeight} ${s.fontSize} ${s.fontFamily}`;
    return canvas.measureText('the quick brown fox jumps over a lazy dog').width / 41 + (parseFloat(s.letterSpacing) || 0); };

  // Every text on screen, by the block that lays it out.
  const blocks = new Map();
  const collect = (root) => {
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, { acceptNode: (node) => {
      if (node.nodeType === 1) {
        if (node.shadowRoot) collect(node.shadowRoot);
        return node.matches(OWN_LAYOUT) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP;
      }
      return /[^\s\u200b\ufeff]/.test(node.nodeValue) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
    } });
    for (let node = walk.nextNode(); node; node = walk.nextNode()) {
      const holder = node.parentElement;
      if (!holder || !seen(holder)) continue;
      const block = blockOf(holder);
      if (!blocks.has(block)) blocks.set(block, []);
      blocks.get(block).push(node);
    }
  };
  collect(document.body);

  /** What of a box can be seen: every clipping box around it, one that scrolls on an axis left out on that axis. */
  const view = (from) => {
    let left = -Infinity, top = -Infinity, right = Infinity, bottom = Infinity;
    let scrollX = false, scrollY = false, fixed = false;
    for (let at = from; at && at !== document.documentElement; at = parentOf(at)) {
      const s = css(at);
      const box = at.getBoundingClientRect();
      const x = /hidden|clip|auto|scroll/.test(s.overflowX), y = /hidden|clip|auto|scroll/.test(s.overflowY);
      const moves = (axis) => /auto|scroll/.test(axis);
      if (moves(s.overflowX) && at.scrollWidth > at.clientWidth) scrollX = true;
      if (moves(s.overflowY) && at.scrollHeight > at.clientHeight) scrollY = true;
      if (x && !scrollX) { left = Math.max(left, box.left); right = Math.min(right, box.right); }
      if (y && !scrollY) { top = Math.max(top, box.top); bottom = Math.min(bottom, box.bottom); }
      if (s.position === 'fixed') { fixed = true; break; }
    }
    const page = document.scrollingElement;
    if (fixed || page.scrollWidth <= innerWidth || /hidden|clip/.test(css(document.body).overflowX + css(document.documentElement).overflowX)) {
      if (!scrollX) { left = Math.max(left, 0); right = Math.min(right, innerWidth); } }
    if (fixed || page.scrollHeight <= innerHeight) { if (!scrollY) { top = Math.max(top, 0); bottom = Math.min(bottom, innerHeight); } }
    return { left, top, right, bottom };
  };
  /** What an element shows behind itself: a surface that hides what lies under it. */
  const covers = (el) => { const s = css(el); const c = s.backgroundColor.match(/[\d.]+/g) ?? [];
    return s.backgroundImage !== 'none' || (s.backgroundColor !== 'transparent' && !/^rgba/.test(s.backgroundColor) && c.length > 0) || (c.length === 4 && Number(c[3]) > 0.8); };

  const texts = [];
  for (const [block, nodes] of blocks) {
    const s = css(block);
    const box = block.getBoundingClientRect();
    // Words only a screen reader gets are drawn in a box of a pixel out of the flow, or clipped away.
    if (box.height <= 1 || /inset\(50%|rect\(0/.test(s.clipPath + s.clip) || (box.width <= 1 && /absolute|fixed/.test(s.position))) continue;
    if (box.width <= 1 && /hidden|clip/.test(s.overflowX)) {
      // Its row has room, and its neighbours took all of it: a name that is simply gone.
      const row = parentOf(block);
      if (row && /flex|grid/.test(css(row).display) && row.getBoundingClientRect().width > 1 && box.left >= 0 && box.left < innerWidth && box.top >= 0 && box.top < innerHeight) {
        const text = nodes.map((node) => node.nodeValue).join('').trim();
        found.push({ kind: 'nothing-left', text: text.slice(0, 160), at: place(block), width: 0, chars: 0, lines: 1, box: [box.left, box.top, box.width, box.height].map(Math.round) });
      }
      continue;
    }
    const range = document.createRange();
    // A space at a line's end hangs out of its box and is not seen.
    const hangs = nodes.some((node) => /pre-wrap|break-spaces/.test(css(node.parentElement).whiteSpace)) ? charOf(nodes[0].parentElement) : 0;
    const rects = nodes.flatMap((node) => { range.selectNodeContents(node); return [...range.getClientRects()].filter((r) => r.width > 0.5 && r.height > 0.5); });
    if (!rects.length) continue;
    const lines = [];
    for (const r of [...rects].sort((a, b) => a.top - b.top)) {
      const line = lines.find((l) => r.top < l.bottom - r.height / 2 && r.bottom > l.top + r.height / 2);
      if (line) { line.left = Math.min(line.left, r.left); line.right = Math.max(line.right, r.right); line.top = Math.min(line.top, r.top); line.bottom = Math.max(line.bottom, r.bottom); }
      else lines.push({ left: r.left, right: r.right, top: r.top, bottom: r.bottom });
    }
    const seenBox = view(block);
    // Nothing of it is on screen: scrolled away, or folded shut.
    if (!lines.some((l) => Math.min(l.right, seenBox.right) - Math.max(l.left, seenBox.left) > 1 && Math.min(l.bottom, seenBox.bottom) - Math.max(l.top, seenBox.top) > 1)) continue;
    const holder = nodes[0].parentElement;
    const char = charOf(holder);
    const inner = box.width - ['paddingLeft', 'paddingRight', 'borderLeftWidth', 'borderRightWidth'].reduce((sum, key) => sum + (parseFloat(s[key]) || 0), 0);
    const text = nodes.map((node) => node.nodeValue).join('').replace(/\s+/g, ' ').trim();
    const chars = Math.round(inner / char * 10) / 10;
    const entry = { block, nodes, lines, seenBox, text, holder };
    texts.push(entry);
    const add = (kind, more = {}) => found.push({ kind, text: text.slice(0, 160), at: place(block), width: Math.round(inner), chars, lines: lines.length,
      box: [box.left, box.top, box.width, box.height].map(Math.round), ...more });

    if (!/vertical|sideways/.test(s.writingMode)) {
      // Lines the author broke (a list of keys, a preformatted note) are no wrap.
      const written = /pre/.test(s.whiteSpace) ? text.split('\n').length : 1 + nodes.reduce((sum, node) => sum + (node.previousSibling?.localName === 'br' ? 1 : 0), 0);
      const wrapped = lines.length - written + 1;
      if ((inner < narrow * char && wrapped >= narrowLines) || (inner < tower * char && wrapped >= towerLines)) add('squeezed');
      // A word up to WORD letters on two lines. Longer ones may break; so may scripts written without spaces.
      let broken = null;
      for (const node of nodes) {
        if (broken) break;
        for (const m of node.nodeValue.matchAll(/[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Devanagari}\p{Nd}\p{M}’']+/gu)) {
          if (m[0].length < 2 || m[0].length > WORD) continue;
          // Part of a longer thing without spaces (a path, a model id, an address) may break anywhere in it.
          const before = node.nodeValue.slice(0, m.index).match(/\S*$/)[0].length, after = node.nodeValue.slice(m.index + m[0].length).match(/^\S*/)[0].length;
          if (before + m[0].length + after > WORD) continue;
          range.setStart(node, m.index); range.setEnd(node, m.index + m[0].length);
          const tops = [...range.getClientRects()].filter((r) => r.width > 0.5);
          if (tops.length > 1 && tops.some((r) => r.top > tops[0].bottom - 1) && !m[0].includes('\u00ad')) { broken = m[0]; break; }
        }
      }
      if (broken) add('broken-word', { word: broken });
    }

    // An ellipsis or a line clamp is a cut the layout means: it counts only when nothing readable is left.
    const cutter = [block, holder].find((el) => (css(el).textOverflow === 'ellipsis' && /hidden|clip/.test(css(el).overflowX)) || /^\d/.test(css(el).webkitLineClamp));
    if (cutter) {
      const clamp = /^\d/.test(css(cutter).webkitLineClamp);
      if (!clamp && cutter.scrollWidth > cutter.clientWidth + 1 && cutter.clientWidth < readable * char && text.length > readable) add('nothing-left');
    } else {
      const off = lines.map((l) => {
        const height = l.bottom - l.top;
        const down = Math.max(l.bottom - seenBox.bottom, seenBox.top - l.top) / height;
        return Math.max(l.right - seenBox.right - hangs, seenBox.left - l.left) > slack ? 'side' : down > part ? 'height' : null;
      }).find(Boolean);
      if (off) add('cut', { side: off });
      else {
        // Out of its own box, or of the nearest box around it with an edge or a fill of its own.
        let painted = block;
        while (painted && painted !== document.body && !(covers(painted) || parseFloat(css(painted).borderRightWidth) || css(painted).boxShadow !== 'none')) {
          if (/auto|scroll/.test(css(painted).overflowX)) { painted = null; break; }
          painted = /fixed|absolute/.test(css(painted).position) ? null : parentOf(painted);
        }
        const out = (el, by) => { const b = el.getBoundingClientRect(); return b.width > 1 && lines.some((l) => l.right > b.right + by + hangs || l.left < b.left - by); };
        if (!/auto|scroll/.test(s.overflowX) && (out(block, slack) || (painted && painted !== document.body && out(painted, slack)))) add('overflow');
        else {
          // Above or below its row: the row's height was set for one line less.
          let row = block;
          while (row && row !== document.body && !(covers(row) || parseFloat(css(row).borderTopWidth) || parseFloat(css(row).borderBottomWidth))) {
            row = /fixed|absolute/.test(css(row).position) || /auto|scroll/.test(css(row).overflowY) ? null : parentOf(row);
          }
          // What scrolls, or is taller than a row, is a page's frame.
          const b = row && row !== document.body && !inline(row) && !/auto|scroll/.test(css(row).overflowY) && row.clientHeight < tall * (lines[0].bottom - lines[0].top) ? row.getBoundingClientRect() : null;
          if (b && b.height > 1 && lines.some((l) => Math.max(b.top - l.top, l.bottom - b.bottom) > part * (l.bottom - l.top))) add('overflow', { side: 'height' });
        }
      }
    }
  }

  // Over a neighbour: two texts, or a text and a control that isn't its own, drawn on the same place with nothing between.
  const covered = (a, b, x, y) => {
    const stack = document.elementsFromPoint(x, y);
    // Text drawn outside its own box isn't in the stack at that place: the nearest box around it stands for it, unless the
    // place is outside a box that scrolls or clips it.
    const inside = (el) => { const r = el.getBoundingClientRect(); return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom; };
    const at = (one) => {
      const own = stack.findIndex((el) => el === one || one.contains(el));
      if (own >= 0 || inside(one) || css(one).pointerEvents === 'none') return own;
      for (let up = parentOf(one); up && up !== document.body; up = parentOf(up)) if (css(up).overflowX !== 'visible' && !inside(up)) return -1;
      return stack.findIndex((el) => el.contains(one));
    };
    const [ia, ib] = [at(a), at(b)];
    if (ia < 0 || ib < 0) return true; // one of them takes no presses, so nothing says which lies on top
    const [from, to] = ia < ib ? [ia, ib] : [ib, ia];
    const under = ia < ib ? b : a;
    return stack.slice(from, to).some((el) => !el.contains(under) && covers(el));
  };
  const lineOf = texts.flatMap((t) => t.lines.map((l) => ({ t, l: { left: Math.max(l.left, t.seenBox.left), right: Math.min(l.right, t.seenBox.right), top: Math.max(l.top, t.seenBox.top), bottom: Math.min(l.bottom, t.seenBox.bottom) } })))
    .filter(({ l }) => l.right - l.left > slack && l.bottom - l.top > slack).sort((a, b) => a.l.top - b.l.top);
  const controls = [...document.querySelectorAll('button, a[href], input, select, textarea, [role=switch], [role=button]')].filter(seen)
    .map((el) => ({ el, r: el.getBoundingClientRect(), v: view(el) })).filter(({ r }) => r.width > 4 && r.height > 4);
  const told = new Set();
  const over = (a, block, l, other, text) => {
    const x = (Math.max(a.l.left, l.left) + Math.min(a.l.right, l.right)) / 2, y = (Math.max(a.l.top, l.top) + Math.min(a.l.bottom, l.bottom)) / 2;
    if (x < 0 || y < 0 || x > innerWidth || y > innerHeight || told.has(a.t.block) || covered(a.t.block, block, x, y)) return;
    told.add(a.t.block);
    const b = a.t.block.getBoundingClientRect();
    found.push({ kind: 'over-neighbour', text: a.t.text.slice(0, 160), at: place(a.t.block), over: place(block), overText: text.slice(0, 80), lines: a.t.lines.length,
      width: Math.round(b.width), chars: null, box: [b.left, b.top, b.width, b.height].map(Math.round) });
  };
  const cross = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 2 * slack
    && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > part * Math.min(a.bottom - a.top, b.bottom - b.top) + slack;
  for (let i = 0; i < lineOf.length; i++) {
    const a = lineOf[i];
    for (let j = i + 1; j < lineOf.length && lineOf[j].l.top < a.l.bottom; j++) {
      const b = lineOf[j];
      if (a.t !== b.t && !a.t.block.contains(b.t.block) && !b.t.block.contains(a.t.block) && cross(a.l, b.l)) over(a, b.t.block, b.l, b, b.t.text);
    }
    for (const { el, r, v } of controls) {
      if (el.contains(a.t.block) || a.t.block.contains(el)) continue;
      // A card's press area, laid under all of its words, holds them as a button round them would.
      if (!el.textContent.trim() && r.left <= a.l.left && r.right >= a.l.right && r.top <= a.l.top && r.bottom >= a.l.bottom) continue;
      const shown = { left: Math.max(r.left, v.left), right: Math.min(r.right, v.right), top: Math.max(r.top, v.top), bottom: Math.min(r.bottom, v.bottom) };
      if (cross(a.l, shown)) over(a, el, shown, null, el.getAttribute('aria-label') ?? el.textContent ?? '');
    }
  }
  return found;
}

/** Long things a person really has, for the third way of the stress pass. */
export const LONG = Object.freeze({
  word: 'Donaudampfschifffahrtselektrizitätenhauptbetriebswerkbauunterbeamtengesellschaft',
  name: 'anthropic/claude-opus-5-6-20261120-thinking-high (Amazon Bedrock, eu-central-1)',
  path: '/work/Library/Application Support/Company Projects/2026/customer-onboarding-platform/packages/shared-components',
});

/** The stress pass (developers say pseudo-localization), in the page: the text it shows, longer. `mode`:
 *    twice   every sentence (three words of two letters or more: "Download · 744 MB" is a label) said twice
 *    word    every sentence with one very long word in its middle
 *    real    every sentence ends in a long folder path; every name in `names` (text that is data: a server, a model, a
 *            chat) becomes a long model name
 *  A sentence in `fixed` is Fire's own, whole in the source: no long word or path can be in it, so only `twice` grows it.
 *  Answers how many texts it changed. `unstretch` puts the page back. */
export function stretch({ mode, long, names = [], fixed = [] }) {
  const kept = window.__squeezeKept ??= new Map();
  const data = new Set(names), own = new Set(fixed);
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let changed = 0;
  for (let node = walk.nextNode(); node; node = walk.nextNode()) {
    const parent = node.parentElement, text = node.nodeValue;
    // The words of a chat, a file or a terminal are the person's own and scroll; a doubled `<style>` is no text.
    if (!text.trim() || !parent || parent.closest('script, style, svg, textarea, select, pre, code, .xterm, .monaco-editor, .fm-text-viewport, [data-squeeze-skip]')) continue;
    // A button's one label, written with the button, is not a comment: it stays. A choice that carries a sentence is a
    // button with more than one text in it, and its sentence grows like any other.
    if (parent.closest('button, [role=button], [role=tab]')?.textContent.trim() === text.trim()) continue;
    const words = text.trim().split(/\s+/);
    let next = null;
    if (mode !== 'twice' && own.has(text.trim())) continue;
    if (words.filter((word) => /\p{L}{2}/u.test(word)).length >= 3) {
      const half = Math.ceil(words.length / 2);
      next = mode === 'twice' ? `${text.trimEnd()} ${text.trimStart()}`
        : mode === 'word' ? [...words.slice(0, half), long.word, ...words.slice(half)].join(' ') : `${text.trimEnd()} ${long.path}`;
    } else if (mode === 'real' && data.has(text.trim())) next = long.name;
    if (next === null) continue;
    kept.set(node, [text, next]);
    node.nodeValue = next;
    changed++;
  }
  return changed;
}

/** The page's own words again. A text the page changed meanwhile stays as the page has it. */
export function unstretch() {
  for (const [node, [was, longer]] of window.__squeezeKept ?? []) if (node.nodeValue === longer) node.nodeValue = was;
  window.__squeezeKept?.clear();
}

/** Every text on the page, for `names` and `fixed`. */
export function textsOf() {
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const all = new Set();
  for (let node = walk.nextNode(); node; node = walk.nextNode()) if (node.nodeValue.trim()) all.add(node.nodeValue.trim());
  return [...all];
}
