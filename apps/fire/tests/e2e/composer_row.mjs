// The message box's control row as it is drawn: what composer_block_e2e.mjs and message_box_row_e2e.mjs both read.

// What the row looks like right now: overlaps, readability, the rung and whether its chips are mixed, the meter and Send,
// and whether text runs under STOP.
export const audit = (page) => page.evaluate(() => {
  const dock = document.querySelector('.se-control-dock');
  const form = dock.querySelector('.se-text-composer-widget');
  const visible = el => el && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden';
  const intersects = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > .5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > .5;
  const issues = [];
  const items = ['.fm-permission-trigger', '.fm-context-wheel', '.fm-model-trigger', '.fm-voice-chip', '.se-composer-send', '.se-composer-turn-stop', '.fm-composer-tab']
    .map(selector => [selector, form.querySelector(selector)]).filter(([, el]) => visible(el));
  for (let i = 0; i < items.length; i++) {
    const [name, el] = items[i];
    for (const [other, node] of items.slice(i + 1)) if (intersects(el.getBoundingClientRect(), node.getBoundingClientRect())) issues.push(`${name} overlaps ${other}`);
  }
  const text = form.querySelector('.se-composer-textarea'), tr = text.getBoundingClientRect(), style = getComputedStyle(text);
  if (tr.height - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom) < parseFloat(style.lineHeight) - .5) issues.push('less than one readable text line');
  const level = Number(dock.dataset.fmSqueeze), folded = dock.dataset.fmFolded === 'true';
  if (![0, 1, 2, 3].includes(level) || folded !== (level === 3)) issues.push('not exactly Full, Trimmed, Compact or Folded');
  if (!folded) {
    const words = [form.querySelector('.fm-permission-trigger .fm-picker-trigger-label'), form.querySelector('.fm-voice-chip-code'),
      form.querySelector('.fm-model-label-full'), form.querySelector('.fm-model-trigger small')].filter(Boolean); // what an app doesn't have isn't there
    const short = form.querySelector('.fm-model-label-short');
    if (level <= 1 && (!words.every(visible) || visible(short))) issues.push('Full is mixed with Compact');
    if (level === 2 && (words.some(visible) || !visible(short))) issues.push('Compact is mixed with Full');
  }
  const tab = form.querySelector('.fm-composer-tab'), send = form.querySelector('.se-composer-send');
  if (visible(tab) && visible(send) && tab.getBoundingClientRect().right > send.getBoundingClientRect().left + .01) issues.push('the folded meter runs under Send');
  const stop = form.querySelector('.se-composer-turn-stop');
  if (!folded && visible(stop)) {
    const gap = parseFloat(getComputedStyle(form.querySelector('.se-composer-control-row')).columnGap) || 0;
    if (tr.right - parseFloat(style.paddingRight) > stop.getBoundingClientRect().left - gap + .5) issues.push('text runs under STOP');
  }
  const voice = dock.querySelector('.se-voice-controls-widget');
  const stacked = visible(voice) && voice.getBoundingClientRect().top >= form.getBoundingClientRect().bottom - .5;
  return { issues, level, folded, stacked };
});

/** The row against its written form (engine/tests/message_box_row.json, given as `rule`): where each piece is, which places
 *  have something in them, and how each label's box fits its words. */
export const readRow = (page, rule) => page.evaluate((rule) => {
  const dock = [...document.querySelectorAll('.se-control-dock')].find((one) => one.getClientRects().length);
  const row = dock.querySelector('.se-composer-control-row');
  const shown = (el) => el && el.getClientRects().length && el.getBoundingClientRect().width > 0 && getComputedStyle(el).visibility !== 'hidden';
  const at = (selector) => { const el = row.querySelector(selector); return shown(el) ? el.getBoundingClientRect() : null; };
  const canvas = document.createElement('canvas').getContext('2d');
  const drawn = (el, text) => {
    const css = getComputedStyle(el);
    canvas.font = css.font || `${css.fontSize} ${css.fontFamily}`;
    canvas.letterSpacing = css.letterSpacing === 'normal' ? '0px' : css.letterSpacing;
    return canvas.measureText(css.textTransform === 'uppercase' ? text.toUpperCase() : text).width;
  };
  const trimmed = rule.steps[Number(dock.dataset.fmSqueeze)] === 'Trimmed'; // the only step that cuts a name
  const labels = [...row.querySelectorAll('.fm-permission-trigger .fm-picker-trigger-label,.fm-model-label-full,.fm-voice-chip .fm-picker-trigger-label')]
    .filter(shown).map((el) => {
      const cut = trimmed ? el.dataset.fmTrim : undefined;
      return { text: el.textContent, cut: cut ?? null, box: el.getBoundingClientRect().width, whole: drawn(el, el.textContent), words: drawn(el, cut ?? el.textContent) };
    });
  const centre = row.querySelector('.fm-composer-pickers-centre'), trigger = row.querySelector('.fm-model-trigger');
  const gap = (el) => parseFloat(getComputedStyle(el).columnGap) || 0;
  const [ring, model, name, effort] = ['.fm-context-wheel', '.fm-model-trigger', '.fm-model-label-full', '.fm-model-trigger small'].map(at);
  return {
    step: rule.steps[Number(dock.dataset.fmSqueeze)], revealed: dock.dataset.fmRevealed === 'true',
    pieces: rule.pieces.map((piece) => ({ name: piece.name, box: at(piece.at) })).filter((piece) => piece.box)
      .map(({ name: piece, box }) => ({ name: piece, left: box.left, right: box.right })),
    row: { left: row.getBoundingClientRect().left, right: row.getBoundingClientRect().right },
    places: Object.fromEntries(Object.entries(rule.places).map(([place, { at: selector }]) => [place, !!at(selector)])),
    labels,
    // inside the one piece: the ring to the model, and the model's name to its effort, each with that part's own gap
    inside: [...(ring && model ? [{ of: 'ring and model', is: model.left - ring.right, own: gap(centre) }] : []),
      ...(name && effort ? [{ of: 'name and effort', is: effort.left - name.right, own: gap(trigger) }] : [])],
  };
}, rule);

/** What is wrong with a row that was read: the order, the equal spaces, the model's piece, the labels. */
export function faults(seen, rule) {
  const out = [];
  // Behind the tab the row is on two lines (COMPOSER-DECISIONS.md, 3): the settings above, attach and send at the edges below.
  const edges = [rule.pieces[0].name, rule.pieces.at(-1).name];
  const pieces = seen.revealed ? seen.pieces.filter((piece) => !edges.includes(piece.name)) : seen.pieces;
  if (seen.revealed) {
    const [attach, send] = edges.map((name) => seen.pieces.find((piece) => piece.name === name));
    if (!attach || !send || attach.left - seen.row.left > 1 || seen.row.right - send.right > 1) out.push('attach and send are not at the edges');
  }
  const order = [...pieces].sort((a, b) => a.left - b.left).map((piece) => piece.name);
  const wanted = rule.pieces.map((piece) => piece.name).filter((name) => order.includes(name));
  if (order.join() !== wanted.join()) out.push(`the order is ${order}, not ${wanted}`);
  if (!seen.revealed && order[0] !== rule.pieces[0].name) out.push(`${rule.pieces[0].name} isn't at the far left`);
  if (!seen.revealed && order.at(-1) !== rule.pieces.at(-1).name) out.push(`${rule.pieces.at(-1).name} isn't at the far right`);
  const spaces = pieces.slice(1).map((piece, i) => piece.left - pieces[i].right);
  if (spaces.length && Math.max(...spaces) - Math.min(...spaces) > 1) out.push(`the spaces are unequal: ${spaces.map((space) => space.toFixed(1))}`);
  for (const { of, is, own } of seen.inside) if (Math.abs(is - own) > 1) out.push(`${of} are ${is.toFixed(1)} apart, not ${own}`);
  for (const { text, cut, box, whole, words } of seen.labels) {
    const letter = whole / Math.max(1, text.length); // a cut name ends at a whole letter: that much may be left over
    if (cut === null ? box - whole > 1 : box - words > 2 * letter + 1) out.push(`the box of "${text}" is ${(box - words).toFixed(1)} wider than its words`);
    if (cut !== null && whole <= box) out.push(`"${text}" fits and is shown as "${cut}"`);
  }
  const cuts = seen.labels.filter((label) => label.cut !== null).map((label) => label.box);
  if (cuts.length && Math.max(...cuts) - Math.min(...cuts) > 1) out.push(`the cut labels don't share one width: ${cuts.map((box) => box.toFixed(1))}`);
  return out;
}
