// The lit phrase's band, drawn from the text's own geometry instead of a CSS highlight. The two engines
// paint a highlight background differently: Chromium makes it as tall as each run's own font (body, heading and inline
// code got 20/16/14 px), WebKit (the Mac app's web view) fills the whole line height, so a sentence's lines merged into
// one block; and WebKit ignores a highlight's underline offset (a raised underline falls below each line). Here
// every line of the phrase gets one band of one height (the reply's body text, 1.25em), centred on that line's text,
// behind the words, inside the reply, so it scrolls with it; it is redrawn when the reply resizes, reflows or its fonts
// load. Nothing in the reply moves: the bands are absolutely placed in a layer under the text.

const LAYER = 'fm-speech-band-layer';

type Line = { top: number; bottom: number; left: number; right: number; centre: number; height: number };

/** One rectangle per text line of `range`: its text runs' boxes (never an element's padding box), grouped by line. */
export function bandLines(range: Range): Line[] {
  const doc = range.startContainer.ownerDocument!;
  const rects: DOMRect[] = [];
  const walker = doc.createTreeWalker(range.commonAncestorContainer, NodeFilter.SHOW_TEXT);
  let node = range.commonAncestorContainer.nodeType === Node.TEXT_NODE ? (range.commonAncestorContainer as Text) : (walker.nextNode() as Text | null);
  for (; node; node = walker.nextNode() as Text | null) {
    if (!range.intersectsNode(node)) continue;
    const piece = doc.createRange();
    piece.selectNodeContents(node);
    if (node === range.startContainer) piece.setStart(node, range.startOffset);
    if (node === range.endContainer) piece.setEnd(node, range.endOffset);
    for (const rect of piece.getClientRects()) if (rect.width > 0.5 && rect.height > 0) rects.push(rect);
  }
  rects.sort((a, b) => a.top - b.top || a.left - b.left);
  const lines: Line[] = [];
  for (const rect of rects) {
    const centre = (rect.top + rect.bottom) / 2;
    const line = lines.find((l) => centre > l.top && centre < l.bottom);
    if (!line) {
      lines.push({ top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right, centre, height: rect.height });
      continue;
    }
    line.left = Math.min(line.left, rect.left);
    line.right = Math.max(line.right, rect.right);
    // The line's text centre is its tallest run's (the body's, not a smaller inline code's).
    if (rect.height > line.height) Object.assign(line, { centre, height: rect.height });
    line.top = Math.min(line.top, rect.top);
    line.bottom = Math.max(line.bottom, rect.bottom);
  }
  return lines;
}

type Drawn = { root: HTMLElement; range: Range; layer: HTMLElement; chips: Set<HTMLElement>; stop: () => void };

const opaque = (colour: string) => colour !== 'transparent' && !/^rgba\(.*,\s*0\)$/.test(colour) && !/\/\s*0\)$/.test(colour);

/** The lit elements that paint their own background (inline code's chip): the layer is under them, so each also gets the
 *  band as a background image, over its colour and under its text, at the same height and centre as its line's. */
function chipBands(current: Drawn, lines: Line[], height: number): void {
  const { root, range, chips } = current;
  const now = new Set<HTMLElement>();
  const ancestor = range.commonAncestorContainer;
  const walker = root.ownerDocument.createTreeWalker(ancestor.nodeType === Node.ELEMENT_NODE ? ancestor : ancestor.parentNode!, NodeFilter.SHOW_ELEMENT);
  for (let el = walker.nextNode() as HTMLElement | null; el; el = walker.nextNode() as HTMLElement | null) {
    if (el === current.layer || !range.intersectsNode(el)) continue;
    const style = getComputedStyle(el);
    if (!style.display.startsWith('inline') || !opaque(style.backgroundColor)) continue;
    const box = el.getBoundingClientRect();
    const line = lines.find((l) => (box.top + box.bottom) / 2 > l.top - 1 && (box.top + box.bottom) / 2 < l.bottom + 1);
    if (!line) continue;
    now.add(el);
    el.style.backgroundImage = 'linear-gradient(var(--accent-subtle), var(--accent-subtle))';
    el.style.backgroundRepeat = 'no-repeat';
    el.style.backgroundSize = `100% ${height}px`;
    el.style.backgroundPosition = `0 ${Math.round(line.centre - box.top - height / 2)}px`;
  }
  for (const el of chips) if (!now.has(el)) clearChip(el);
  current.chips = now;
}
function clearChip(el: HTMLElement): void {
  for (const property of ['background-image', 'background-repeat', 'background-size', 'background-position']) el.style.removeProperty(property);
}
let drawn: Drawn | null = null;

function draw(current: Drawn): void {
  const { root, range, layer } = current;
  const box = root.getBoundingClientRect();
  const size = parseFloat(getComputedStyle(root).fontSize) || 16;
  const lines = range.collapsed ? [] : bandLines(range);
  while (layer.childElementCount > lines.length) layer.lastElementChild!.remove();
  while (layer.childElementCount < lines.length) layer.appendChild(root.ownerDocument.createElement('span')).className = 'fm-speech-band';
  const height = Math.round(size * 1.25);
  chipBands(current, lines, height);
  lines.forEach((line, index) => {
    const band = layer.children[index] as HTMLElement;
    const top = Math.round(line.centre - box.top + root.scrollTop - height / 2);
    band.style.cssText = `top:${top}px;left:${line.left - box.left + root.scrollLeft}px;width:${line.right - line.left}px;height:${height}px`;
  });
}

/** Light `range` inside `root` (one phrase on the page at a time), or nothing with null. */
export function drawSentenceBand(root: HTMLElement | null, range: Range | null): void {
  drawn?.stop();
  drawn = null;
  if (!root || !range || typeof document === 'undefined') return;
  const doc = root.ownerDocument;
  const view = doc.defaultView!;
  const layer = doc.createElement('div');
  layer.className = LAYER;
  layer.setAttribute('aria-hidden', 'true');
  root.dataset.speechLit = '';
  root.appendChild(layer);
  const current: Drawn = { root, range, layer, chips: new Set(), stop: () => {} };
  // Redrawn straight away: a resize is seen after layout and before paint, so the band never lags a frame (and a frame
  // callback never runs in a hidden window).
  const redraw = () => draw(current);
  const resized = new ResizeObserver(redraw);
  resized.observe(root);
  const changed = new MutationObserver((records) => { if (records.some((r) => !layer.contains(r.target))) redraw(); });
  // (Style changes are attributes, not observed: the chips' own band images don't redraw the band.)
  changed.observe(root, { subtree: true, childList: true, characterData: true });
  view.addEventListener('resize', redraw);
  doc.fonts?.addEventListener?.('loadingdone', redraw);
  current.stop = () => {
    resized.disconnect();
    changed.disconnect();
    view.removeEventListener('resize', redraw);
    doc.fonts?.removeEventListener?.('loadingdone', redraw);
    layer.remove();
    for (const el of current.chips) clearChip(el);
    delete root.dataset.speechLit;
  };
  drawn = current;
  draw(current);
}
