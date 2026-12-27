'use client';

import { useLayoutEffect, useRef } from 'react';
import { onComposerValueWritten } from './composer-value';
import { reducedMotionQuery } from '@elmo/ui/reduced-motion';
import { fieldThumb } from './field-thumb';
import { keepFirstTap } from './first-tap';

/** Full → Trimmed → Compact → Folded, always as one row. `from` and `knownFit` narrow the trials when only the width
 * changed since the last ladder: a narrower dock never fits a rung that did not fit when it was wider (`from` = the old
 * rung), and a wider one always fits the rung it had (`knownFit`), so trials stop there. Trimmed is still tried, as its
 * trial sets the labels' trim width for the new width. */
export function squeezeLevel(fits: (level: number) => boolean, from = 0, knownFit = 3): number {
  for (let level = from; level < 3; level++) {
    if (level === knownFit && level !== 1) return level;
    if (fits(level)) return level;
  }
  return 3;
}

/** The trials a width-only change needs, from the last ladder's width and rung: wider starts at Full and stops at the
 * old rung, narrower starts at the old rung. Null when there is no ladder to start from (measure all of it). */
export function ladderFrom(last: { width: number; level: number } | null, width: number): { from: number; knownFit: number } | null {
  if (!last) return null;
  return width >= last.width ? { from: 0, knownFit: last.level } : { from: last.level, knownFit: 3 };
}

export function foldAfterDrag({ folded, startHeight, min, dy }: {
  folded: boolean; startHeight: number; min: number; dy: number;
}): boolean {
  return folded ? dy > -20 : startHeight - dy <= min - 20;
}

const FOLD_KEY = 'fire:composerFolded:v1';

/** While a window sash or a pane divider is held (data-sizing on an ancestor: the shell, side-pane's panel-width.ts; the
 * split, TabGroupSplitNodeTree.tsx) the dock's width
 * changes every frame. Null when none is held; otherwise `then` runs once, when the sash is let go (a microtask after
 * the release, before its frame paints), and the result stops waiting. */
export function afterSashRelease(node: Element, then: () => void,
  Observer: typeof MutationObserver = MutationObserver): (() => void) | null {
  const held = node.closest('[data-sizing]');
  if (!held) return null;
  const watch = new Observer(() => {
    if (held.hasAttribute('data-sizing')) return;
    watch.disconnect();
    then();
  });
  watch.observe(held, { attributes: true, attributeFilter: ['data-sizing'] });
  return () => watch.disconnect();
}

/** A trimmed label's box and words: never wider than its own words, so a short name leaves no room inside its piece (the
 * row's equal gaps take it); a name that fits shows whole, a longer one keeps at least four letters and an ellipsis. */
export function trimmedLabel(letters: readonly string[], own: number, shared: number, measure: (text: string) => number): { width: number; text: string | null } {
  if (own <= shared) return { width: own, text: null };
  const prefix = letters.slice(0, Math.max(4, letters.length - 1));
  while (prefix.length > 4 && measure(prefix.join('') + '…') > shared) prefix.pop();
  return { width: shared, text: prefix.join('') + (prefix.length < letters.length ? '…' : '') };
}

/** The width the labels share, out of the room they have together: a name that is shorter takes only its own, and what it
 * leaves goes to the longer ones, so no name is cut while there is room for it. Whole for all: the longest name's. */
export function sharedWidth(own: readonly number[], room: number): number {
  const shortest = [...own].sort((a, b) => a - b);
  for (let i = 0; i < shortest.length; i++) {
    const share = Math.floor(room / (shortest.length - i));
    if (shortest[i]! > share) return share;
    room -= shortest[i]!;
  }
  return Math.ceil(shortest.at(-1) ?? 0);
}

function trimLabels(row: HTMLElement, selector: string): boolean {
  const canvas = document.createElement('canvas').getContext('2d');
  const labels = [...row.querySelectorAll<HTMLElement>(selector)];
  if (!canvas || !labels.length) return false;
  for (const label of labels) {
    delete label.dataset.fmTrim;
    label.style.removeProperty('--fm-trim-width');
  }
  row.style.setProperty('--fm-trim-width', 'max-content');
  const own = labels.map(label => label.getBoundingClientRect().width);
  const measure = (label: HTMLElement) => {
    const css = getComputedStyle(label);
    canvas.font = css.font || `${css.fontSize} ${css.fontFamily}`;
    canvas.letterSpacing = css.letterSpacing === 'normal' ? '0px' : css.letterSpacing;
    return [...(label.textContent || '')];
  };
  const floor = Math.ceil(Math.max(...labels.map(label => {
    const letters = measure(label);
    return canvas.measureText(letters.slice(0, 4).join('') + '…').width;
  })));
  row.style.setProperty('--fm-trim-width', `${floor}px`);
  const groups = [...row.querySelectorAll<HTMLElement>(
    '.se-composer-attach,.fm-permission-trigger,.fm-plan-chip,.fm-composer-pickers-centre,.fm-voice-chip,.se-composer-send',
  )].filter(el => el.offsetWidth);
  const gaps = parseFloat(getComputedStyle(row).columnGap) * (groups.length - 1);
  const available = row.getBoundingClientRect().width - gaps -
    groups.reduce((sum, group) => sum + group.getBoundingClientRect().width, 0);
  if (available < -.5) return false;
  const width = Math.max(floor, sharedWidth(own, floor * labels.length + Math.max(0, available)));
  row.style.setProperty('--fm-trim-width', `${width}px`);
  labels.forEach((label, i) => {
    const letters = measure(label);
    // Measured as it is drawn: a model's name is in capitals.
    const capitals = getComputedStyle(label).textTransform === 'uppercase';
    const { width: box, text } = trimmedLabel(letters, own[i]!, width,
      words => canvas.measureText(capitals ? words.toUpperCase() : words).width);
    label.style.setProperty('--fm-trim-width', `${box}px`);
    if (text !== null) label.dataset.fmTrim = text;
  });
  return true;
}

/** Host adaptation: the lifted dock keeps its own controls, resizing and handlers. */
export function ComposerFit() {
  const anchor = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const dock = anchor.current?.parentElement?.querySelector<HTMLElement>('.se-control-dock');
    const form = dock?.querySelector<HTMLElement>('.se-text-composer-widget');
    const handle = dock?.querySelector<HTMLElement>('.se-control-dock-resize-handle');
    const row = form?.querySelector<HTMLElement>('.se-composer-control-row');
    if (!dock || !form || !handle || !row) return;
    let manualFold = false;
    try { manualFold = localStorage.getItem(FOLD_KEY) === 'true'; } catch { /* storage can be unavailable */ }
    let revealed = false;
    let width = -1;
    let frame = 0;
    const textarea = form.querySelector('textarea')!;
    const editor = form.querySelector<HTMLElement>('.se-composer-editor')!;
    const send = form.querySelector<HTMLElement>('.se-composer-send')!;
    const voice = dock.querySelector<HTMLElement>('.se-voice-controls-widget');
    const orb = voice?.querySelector<HTMLElement>('.se-voice-orb');
    const status = dock.querySelector<HTMLElement>('.se-status-bar-widget');
    if (!textarea || !send || !editor) return;
    // The instruction words follow the voice controls' column (the orb). Everything else in the strip is centred on the
    // whole pane in CSS (50cqw), so nothing here depends on the card.
    const alignStatus = () => {
      if (!orb) return;
      const box = orb.getBoundingClientRect();
      const centre = `${box.left - dock.getBoundingClientRect().left + box.width / 2}px`;
      if (dock.style.getPropertyValue('--fm-status-orb-centre') !== centre) dock.style.setProperty('--fm-status-orb-centre', centre);
    };
    const reduced = reducedMotionQuery();
    const words = '.fm-permission-trigger .fm-picker-trigger-label,.fm-model-label-full,.fm-voice-chip .fm-picker-trigger-label';
    const sizeKey = 'fire:composerDragHeight:v1';
    let userHeight = 0;
    try { userHeight = Number(localStorage.getItem(sizeKey)) || 0; } catch { /* optional */ }
    const setUserHeight = (height: number) => {
      userHeight = height;
      if (height > 0) form.style.setProperty('--fm-user-height', `${height}px`);
      else form.style.removeProperty('--fm-user-height');
    };
    setUserHeight(userHeight);
    type Layout = { gap: number; pt: number; w: number; h: number; top: number; bottom: number; it: number; ib: number; tl: number; tr: number; sb: number;
      rb: number; rl: number; rr: number; rh: number; dockBottom: number };
    let drag: { id: number; y: number; height: number; baseHeight: number; delta: number; folded: boolean;
      startH: number; startBottom: number; startTop: number; overhang: number; ends: { F: Layout; E: Layout } | null;
      restore: { folded?: string; revealed?: string; squeeze?: string }; squash: boolean } | null = null;
    let dragFrame = 0;
    const animations: Animation[] = [];
    // While an edge is dragged, the card's contents lay out continuously with its height. The folded and the
    // expanded card are measured once, and between them (below the expanded minimum) every slot is interpolated
    // from the card's height. At the expanded minimum the interpolation equals the expanded card, so the
    // switch to the normal grid (and the one back) is invisible.
    const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
    const readLayout = (): Layout => {
      const card = form.getBoundingClientRect(), host = form.parentElement!.getBoundingClientRect();
      const field = textarea.getBoundingClientRect(), submit = send.getBoundingClientRect();
      const controls = row.getBoundingClientRect();
      return { gap: card.top - (status?.getBoundingClientRect().bottom ?? host.top), pt: parseFloat(getComputedStyle(form).paddingTop) || 0, w: card.width, h: card.height, top: parseFloat(getComputedStyle(form).marginTop) || 0, bottom: parseFloat(getComputedStyle(form).marginBottom) || 0,
        it: field.top - card.top, ib: card.bottom - field.bottom, tl: field.left - card.left, tr: card.right - field.right,
        sb: card.bottom - submit.bottom, rb: controls.height ? card.bottom - controls.bottom : card.bottom - submit.bottom,
        rl: controls.height ? controls.left - card.left : 0, rr: controls.height ? card.right - controls.right : card.right - submit.right,
        rh: controls.height || submit.height, dockBottom: dock.getBoundingClientRect().bottom - card.bottom };
    };
    const setRungState = (folded: boolean) => {
      dock.dataset.fmFolded = String(folded);
      dock.dataset.fmRevealed = String(expandedLevel === 3);
      dock.dataset.fmSqueeze = String(Math.min(expandedLevel, 2));
    };
    const clearSquash = () => {
      delete form.dataset.fmSquash;
      for (const name of ['h', 'w', 'pt', 'mt', 'mb', 'it', 'th', 'tl', 'tr', 'rb', 'rl', 'rr', 'rh', 'chips', 'chips-visibility', 'tab', 'tab-visibility']) form.style.removeProperty(`--fm-sq-${name}`);
    };
    const measureRaw = () => {
      const keep = { folded: dock.dataset.fmFolded, revealed: dock.dataset.fmRevealed, squeeze: dock.dataset.fmSqueeze };
      const dragging = dock.dataset.fmDragging, squash = form.dataset.fmSquash, glide = form.dataset.fmGlide;
      const userSaved = form.style.getPropertyValue('--fm-user-height');
      delete dock.dataset.fmDragging; delete form.dataset.fmGlide; clearSquash();
      form.dataset.fmMeasuring = 'true';
      setRungState(true);
      dock.dataset.fmRevealed = 'false'; dock.dataset.fmSqueeze = '3';
      const F = readLayout();
      setRungState(false);
      form.style.setProperty('--fm-user-height', '0px');
      const E = readLayout();
      if (userSaved) form.style.setProperty('--fm-user-height', userSaved); else form.style.removeProperty('--fm-user-height');
      delete form.dataset.fmMeasuring;
      dock.dataset.fmFolded = keep.folded!; dock.dataset.fmRevealed = keep.revealed!; dock.dataset.fmSqueeze = keep.squeeze!;
      if (dragging) dock.dataset.fmDragging = dragging;
      if (squash) form.dataset.fmSquash = squash;
      if (glide) form.dataset.fmGlide = glide;
      return { F, E };
    };
    const measureEnds = () => {
      if (!drag) return;
      drag.ends = measureRaw();
      // Read by the e2e: the two resting heights the held card interpolates between.
      dock.dataset.fmDragFolded = String(drag.ends.F.h); dock.dataset.fmDragExpanded = String(drag.ends.E.h);
      dock.dataset.fmDragTopShift = String(drag.ends.F.gap - drag.ends.E.gap);
      dock.dataset.fmDragBottomShift = String(drag.ends.F.dockBottom - drag.ends.E.dockBottom);
    };
    let layoutSquash: boolean | null = null;
    // Lay the card out as a card of this height: the expanded grid from the expanded minimum up, and below it the
    // folded card with every slot placed on the line between the folded and the expanded card.
    const layoutAt = ({ F, E }: { F: Layout; E: Layout }, height: number) => {
      const squash = height < E.h - .01;
      const t = squash ? Math.min(1, Math.max(0, (height - F.h) / (E.h - F.h || 1))) : 1;
      if (squash !== layoutSquash || dock.dataset.fmFolded !== String(squash)) {
        layoutSquash = squash;
        setRungState(squash);
        if (!squash) clearSquash();
      }
      form.style.setProperty('--fm-sq-h', `${height}px`);
      if (!squash) return;
      const px = (name: string, value: number) => form.style.setProperty(`--fm-sq-${name}`, `${value}px`);
      const top = lerp(F.it, E.it, t), bottom = lerp(F.ib, E.ib, t);
      px('pt', lerp(F.pt, E.pt, t)); px('w', lerp(F.w, E.w, t)); // The card's gaps above and below run from the folded value to the expanded one, however the rows around it differ.
      px('mt', F.top + (E.gap - F.gap) * t); px('mb', F.bottom + (E.dockBottom - F.dockBottom) * t);
      px('it', top); px('th', height - top - bottom);
      px('tl', lerp(F.tl, E.tl, t)); px('tr', lerp(F.tr, E.tr, t));
      px('rb', lerp(F.sb, E.rb, t)); px('rl', E.rl); px('rr', E.rr); px('rh', E.rh);
      // The chips (one line: from a third of the way up; two lines: from the first frame) fade in as the meter fades
      // out. They are never on screen together: the meter goes before the first chip appears.
      const start = expandedLevel === 3 ? 0 : .3;
      const chips = Math.min(1, Math.max(0, (t - start) / (1 - start)));
      form.style.setProperty('--fm-sq-chips', String(chips));
      form.style.setProperty('--fm-sq-chips-visibility', t > start ? 'visible' : 'hidden');
      form.style.setProperty('--fm-sq-tab', String(Math.max(0, 1 - 3 * t)));
      form.style.setProperty('--fm-sq-tab-visibility', t > start || t > .33 ? 'hidden' : 'visible');
      form.dataset.fmSquash = 'true';
    };
    const applyDrag = () => {
      if (!drag?.ends) return;
      const { F, E } = drag.ends;
      // The card top follows the pointer: top gap (height + the card's distance to the dock bottom) is what moves.
      // The edge (the top of the visual block: the card, the thumbnails' buttons above it and its gap to the strip)
      // follows the pointer.
      const gap = drag.startH + drag.startTop + drag.startBottom + drag.delta;
      const below = (layout: Layout) => layout.dockBottom + layout.gap;
      const slope = (below(E) - below(F)) / (E.h - F.h || 1);
      const height = Math.max(F.h, (gap - below(F) + slope * F.h) / (1 + slope));
      layoutAt(drag.ends, height);
      drag.squash = !!layoutSquash;
      form.style.setProperty('--fm-drag-delta', `${drag.delta}px`);
    };
    // Every other change of the card's height (the tab, the arrow keys, a release, a new width) is the same layout
    // driven by one 160ms ease-out, so the contents follow the card at every frame.
    let glide: { frame: number; animation: Animation; finish: () => void } | null = null;
    const stopGlide = () => {
      if (!glide) return;
      cancelAnimationFrame(glide.frame);
      glide.animation.cancel();
      glide = null;
      clearSquash();
      form.style.removeProperty('--fm-sq-h');
      delete form.dataset.fmGlide;
    };
    const startGlide = (ends: { F: Layout; E: Layout }, from: number, to: number, final: { folded: string; revealed: string; squeeze: string }) => {
      stopGlide();
      form.dataset.fmGlide = 'true';
      layoutSquash = null;
      layoutAt(ends, from);
      const animation = form.animate([{ '--fm-glide': 0 }, { '--fm-glide': 1 }], { duration: 160, easing: 'ease-out', fill: 'forwards' });
      animations.push(animation);
      const finish = () => {
        // Finished too, the animation is let go: WebKit on macOS 15.4 keeps drawing a card with a held one as it stood in
        // the glide, the row with Send cut off, until the card is laid out again.
        stopGlide();
        dock.dataset.fmFolded = final.folded; dock.dataset.fmRevealed = final.revealed; dock.dataset.fmSqueeze = final.squeeze;
      };
      const tick = () => {
        if (!glide) return;
        const progress = parseFloat(getComputedStyle(form).getPropertyValue('--fm-glide')) || 0;
        if (animation.playState === 'finished' || progress >= 1) { finish(); return; }
        layoutAt(ends, lerp(from, to, progress));
        glide!.frame = requestAnimationFrame(tick);
      };
      glide = { frame: requestAnimationFrame(tick), animation, finish };
      return finish;
    };
    const geometry = () => {
      const card = form.getBoundingClientRect(), footer = dock.getBoundingClientRect();
      const submit = send.getBoundingClientRect();
      return { height: card.height, bottom: footer.bottom - card.bottom, dockHeight: footer.height,
        editorInset: editor.getBoundingClientRect().top - card.top,
        sendBottom: footer.bottom - submit.top - submit.height/2, voiceTop: orb?.getBoundingClientRect().top ?? 0,
        statusTop: status?.getBoundingClientRect().top ?? 0 };
    };
    let previous: ReturnType<typeof geometry> | null = null;
    const stopMotion = () => {
      stopGlide();
      animations.splice(0).forEach(animation => animation.cancel());
    };
    const animate = (node: HTMLElement, keys: Keyframe[]) => {
      const animation = node.animate(keys, { duration: reduced.matches ? 0 : 160, easing: 'ease-out' });
      animations.push(animation);
      return animation;
    };
    let measuredText = '';
    const measureText = () => {
      measuredText = textarea.value;
      const minimum = parseFloat(getComputedStyle(textarea).minHeight) || 0;
      let content = 0;
      let scroll = 0;
      // Empty drafts only need the minimum height. Measure wrapped text independently
      // of the current editor height when there is text to wrap.
      if (measuredText) {
        scroll = textarea.scrollTop;
        const old = textarea.style.cssText;
        textarea.style.cssText += ';height:0!important;min-height:0!important';
        content = textarea.scrollHeight;
        textarea.style.cssText = old;
      }
      const height = `${Math.max(minimum, Math.min(content, 420))}px`;
      if (form.style.getPropertyValue('--fm-text-height') !== height) form.style.setProperty('--fm-text-height', height);
      if (scroll) textarea.scrollTop = scroll;
    };

    const tab = document.createElement('button');
    tab.type = 'button';
    tab.className = 'fm-composer-tab';
    form.append(tab);
    let wheel: HTMLElement | null = null;
    const syncMeter = () => {
      const indicator = wheel?.querySelector<HTMLElement>('.se-context-window');
      const label = wheel?.getAttribute('aria-label') || 'Expand composer controls';
      tab.setAttribute('aria-label', label);
      tab.title = indicator?.title || label;
      tab.style.setProperty('--fm-context-offset',
        indicator?.style.getPropertyValue('--context-window-progress-offset') || '1');
    };
    const meterObserver = new MutationObserver(syncMeter);
    const bindMeter = () => {
      const next = form.querySelector<HTMLElement>('.fm-context-wheel');
      if (next === wheel) return;
      meterObserver.disconnect();
      wheel = next;
      if (wheel) meterObserver.observe(wheel, {
        subtree: true, childList: true, attributes: true, attributeFilter: ['aria-label', 'title', 'style'],
      });
      syncMeter();
    };
    syncMeter();
    let expandedLevel = 0;
    // The last ladder (the dock's width and the rung it found), for a change of width alone; any other change to the
    // composer measures every rung again.
    let ladder: { width: number; level: number } | null = null;
    const persist = () => { try { localStorage.setItem(FOLD_KEY, String(manualFold)); } catch { /* optional */ } };
    const fit = (releaseFrom?: ReturnType<typeof geometry>, useExpandedLevel = false, widthOnly = false) => {
      const needsMeasurement = !useExpandedLevel || !!frame;
      // a scheduled fit (a change in the composer) folds into this one, which then measures in full
      if (frame) widthOnly = false;
      cancelAnimationFrame(frame);
      frame = 0;
      if (drag) {
        // The held card lays itself out continuously (applyDrag); a change under it (wrapping, an attachment,
        // a new width) only refreshes what it interpolates between.
        measureText();
        if (dock.getBoundingClientRect().width !== width) width = dock.getBoundingClientRect().width;
        measureEnds(); applyDrag();
        return;
      }
      const oldRung = dock.dataset.fmSqueeze;
      const oldReveal = dock.dataset.fmRevealed;
      const before = releaseFrom ?? (animations.some(a => a.playState === 'running') ? geometry() : previous);
      const currentWidth = dock.getBoundingClientRect().width;
      const resized = currentWidth !== width;
      if (resized) { width = currentWidth; revealed = false; }
      bindMeter();
      if (needsMeasurement || resized) {
        // Measure the real controls synchronously at each rung; only the final state paints.
        dock.dataset.fmFolded = 'false';
        dock.dataset.fmRevealed = 'false';
        const stop=form.querySelector<HTMLElement>('.se-composer-turn-stop');
        if(stop) form.style.setProperty('--fm-stop-clearance', `${stop.getBoundingClientRect().width + parseFloat(getComputedStyle(row).columnGap)}px`);
        else form.style.removeProperty('--fm-stop-clearance');
        const trials = widthOnly ? ladderFrom(ladder, currentWidth) : null;
        expandedLevel = squeezeLevel(candidate => {
          dock.dataset.fmSqueeze = String(candidate);
          const bounds = row.getBoundingClientRect();
          if (candidate === 1 && !trimLabels(row, words)) return false;
          if (candidate === 0 && [...row.querySelectorAll<HTMLElement>(words)].some(label =>
            label.scrollWidth > label.clientWidth + 1)) return false;
          const visible = [...row.querySelectorAll<HTMLElement>('button')]
            .filter(el => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden');
          if (visible.some(el => {
            const r=el.getBoundingClientRect();
            return r.left < bounds.left-.5 || r.right > bounds.right+.5 || el.scrollWidth > el.clientWidth+1
              || [...el.children].some(child => {
                if (!child.getClientRects().length) return false;
                const content=child.getBoundingClientRect();
                return content.left < r.left-.5 || content.right > r.right+.5;
              });
          })) return false;
          // Grid cells do not overlap even when their contents do. Test the actual chip buttons too.
          const rectangles=visible.map(el => el.getBoundingClientRect());
          if (rectangles.some((a,i) => rectangles.slice(i+1).some(b =>
            Math.min(a.right,b.right)-Math.max(a.left,b.left) > .5
            && Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top) > .5))) return false;

          const label = form.querySelector<HTMLElement>(candidate === 2 ? '.fm-model-label-short' : '.fm-model-label-full');
          if (label && (candidate === 0 ? label.scrollWidth > label.clientWidth+1 : label.clientWidth < Math.min(label.scrollWidth, parseFloat(getComputedStyle(row).columnGap)))) return false;
          return true;
        }, trials?.from, trials?.knownFit);
        ladder = { width: currentWidth, level: expandedLevel };
      }
      const level = expandedLevel;
      const folded=manualFold || (level===3 && !revealed);
      dock.dataset.fmSqueeze = String(folded ? 3 : Math.min(level,2));
      dock.dataset.fmFolded = String(folded);
      dock.dataset.fmRevealed = String(level===3 && revealed && !manualFold);
      const changed = oldRung !== dock.dataset.fmSqueeze || oldReveal !== dock.dataset.fmRevealed;
      if (changed || releaseFrom) form.dataset.fmMeasuring = 'true';
      measureText();
      if (changed || releaseFrom) {
        stopMotion();
        const after = geometry();
        delete form.dataset.fmMeasuring;
        if (before && !drag && !reduced.matches) {
          if (Math.abs(before.height - after.height) > .5 || Math.abs(before.bottom - after.bottom) > .5 ||
              Math.abs(before.dockHeight - after.dockHeight) > .5) {
            const final = { folded: dock.dataset.fmFolded!, revealed: dock.dataset.fmRevealed!, squeeze: dock.dataset.fmSqueeze! };
            startGlide(measureRaw(), before.height, after.height, final);
          }
          if (changed) for (const label of form.querySelectorAll<HTMLElement>(words + ',.fm-model-label-short,.fm-voice-chip-icon,.fm-composer-tab')) {
            if (label.getClientRects().length) animate(label, [
              { opacity: 0, clipPath: 'inset(0 75% 0 0)' }, { opacity: 1, clipPath: 'inset(0)' },
            ]);
          }
        }
        previous = after;
      } else if (!animations.some(a => a.playState === 'running')) {
        previous = geometry();
      }
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(() => fit()); };
    const fold = (value: boolean) => { const start = geometry(); manualFold=value; revealed=!value; persist(); fit(start, true); };
    tab.addEventListener('click', () => fold(false));
    const effectiveHeight = () => userHeight || Math.max(104, (parseFloat(dock.style.getPropertyValue('--control-dock-composer-height')) || 128) - 24);
    const insideNow = () => (dock.querySelector('.fm-attach-strip-host .fm-chip-thumb')?.getBoundingClientRect().height || 0) / 2;
    const down = (event: PointerEvent) => {
      if (event.button !== 0 || drag) return;
      event.preventDefault();
      event.stopPropagation();
      handle.focus({ preventScroll: true });
      glide?.finish();
      const start = geometry();
      stopMotion();
      const overhang = parseFloat(getComputedStyle(form.parentElement!).paddingTop) || 0;
      // A new gesture takes ownership even in the middle of an attachment or
      // rung transition. Finish pending chip exits as well as their animations.
      for (const animation of dock.getAnimations({ subtree: true })) {
        if (animation.effect?.getTiming().iterations !== Infinity) animation.finish();
      }
      drag = {
        id: event.pointerId, y: event.clientY, height: Math.max(128, effectiveHeight() + 24),
        baseHeight: effectiveHeight(), delta: 0, folded: dock.dataset.fmFolded === 'true',
        startH: start.height, startBottom: start.bottom, startTop: form.getBoundingClientRect().top - (status?.getBoundingClientRect().bottom ?? form.parentElement!.getBoundingClientRect().top), overhang, ends: null, squash: false,
        restore: { folded: dock.dataset.fmFolded, revealed: dock.dataset.fmRevealed, squeeze: dock.dataset.fmSqueeze },
      };
      measureEnds();
      layoutSquash = null;
      // Past the expanded minimum the normal grid follows the pointer; the card's bottom edge differs between the
      // two rungs, so the starting height is corrected to keep the top edge under the pointer.
      const { E } = drag.ends!;
      form.style.setProperty('--fm-drag-card', `${start.height + (start.bottom - E.dockBottom) + (drag.startTop - E.gap) + overhang}px`);
      dock.dataset.fmDragging = 'true';
      applyDrag();
      handle.setPointerCapture(event.pointerId);
    };
    const move = (event: PointerEvent) => {
      if (!drag || drag.id !== event.pointerId) return;
      event.stopPropagation();
      drag.delta = drag.y - event.clientY;
      if (!dragFrame) dragFrame = requestAnimationFrame(() => {
        dragFrame = 0;
        applyDrag();
      });
    };
    const end = (event: PointerEvent) => {
      if (!drag || drag.id !== event.pointerId) return;
      const dy = event.type === 'pointercancel' ? 0 : event.clientY - drag.y;
      const next = foldAfterDrag({ folded: drag.folded, startHeight: drag.height, min: 128, dy });
      const before = geometry();
      cancelAnimationFrame(dragFrame);
      dragFrame = 0;
      if (!next) setUserHeight(Math.max(104, Math.min(396, before.height - insideNow())));
      else if (!drag.folded) setUserHeight(Math.max(104, Math.min(396, drag.baseHeight - dy)));
      if (next !== drag.folded) { manualFold = next; revealed = !next; persist(); }
      const { restore } = drag;
      drag = null;
      clearSquash();
      form.style.removeProperty('--fm-drag-delta');
      form.style.removeProperty('--fm-drag-card');
      delete dock.dataset.fmDragging; delete dock.dataset.fmDragFolded; delete dock.dataset.fmDragExpanded; delete dock.dataset.fmDragTopShift; delete dock.dataset.fmDragBottomShift;
      // The rung is decided from scratch by fit(); give it the state it saw before the gesture.
      dock.dataset.fmFolded = restore.folded!; dock.dataset.fmRevealed = restore.revealed!; dock.dataset.fmSqueeze = restore.squeeze!;
      fit(before, true);
      try { localStorage.setItem(sizeKey, String(userHeight)); } catch { /* optional */ }
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'ArrowDown' && effectiveHeight() <= 104) fold(true);
      else if (event.key === 'ArrowUp' && dock.dataset.fmFolded === 'true') fold(false);
      else {
        const start = geometry();
        setUserHeight(Math.max(104, Math.min(396, effectiveHeight() + (event.key === 'ArrowUp' ? 20 : -20))));
        fit(start, true);
      }
      try { localStorage.setItem(sizeKey, String(userHeight)); } catch { /* optional */ }
    };
    const motionPreference = () => { if (reduced.matches) stopMotion(); };
    reduced.addEventListener('change', motionPreference);
    const onInput = () => { measureText(); if (drag) { measureEnds(); applyDrag(); } };
    textarea.addEventListener('input', onInput);
    handle.addEventListener('pointerdown', down, true);
    handle.addEventListener('pointermove', move, true);
    handle.addEventListener('pointerup', end, true);
    handle.addEventListener('pointercancel', end, true);
    handle.addEventListener('keydown', key, true);
    // ResizeObserver runs before paint: apply the ladder now, without one frame of overflowing labels. The dock's width
    // comes from the observer's own entry (its border box), not a fresh layout read.
    // Every change of width re-fits, a held window sash or pane divider included, so no frame shows the old rung.
    const resize = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1];
      const box = entry?.borderBoxSize?.[0];
      const observed = box ? box.inlineSize : dock.getBoundingClientRect().width;
      if (observed !== width) fit(undefined, false, true);
      else if (!drag && !animations.some(a => a.playState === 'running')) previous = geometry();
    });
    resize.observe(dock);
    const statusResize = new ResizeObserver(alignStatus);
    statusResize.observe(dock);
    if (voice) statusResize.observe(voice);
    if (orb) statusResize.observe(orb);
    alignStatus();
    const viewportChanged = () => { if (dock.getBoundingClientRect().width !== width) fit(undefined, false, true); };
    window.addEventListener('resize', viewportChanged);
    // Input measures typing. A draft changed in code (Send clearing it, a restored draft, dictation) is written
    // through composer-value.ts, which says so here before paint, so clearing a draft on Send cannot leave the dock
    // growing towards the old height. The textarea's own text is not a change of the control row; only the rest of
    // the form re-runs the ladder.
    const offWritten = onComposerValueWritten(textarea, () => { if (textarea.value !== measuredText) onInput(); });
    const ownText = (record: MutationRecord) => record.target === textarea || record.target.parentNode === textarea;
    const mutation = new MutationObserver(records => {
      if (!records.every(record => ownText(record) || (record.target as Element).closest?.('.fm-composer-tab, .fm-composer-tail'))) { if (drag) fit(); else schedule(); }
    });
    mutation.observe(form, { childList:true, subtree:true, characterData:true, attributes:true, attributeFilter:['data-mode','data-critical'] });
    document.fonts?.ready.then(schedule);
    fit();
    // Windows and Linux: the Mac's scroll thumb on the field, in place of the system's bar (field-thumb.ts).
    const offThumb = fieldThumb(textarea, form);
    const offTap = keepFirstTap(form, textarea);
    return () => {
      offTap();
      offThumb?.();
      reduced.removeEventListener('change', motionPreference);
      window.removeEventListener('resize', viewportChanged);
      stopMotion(); textarea.removeEventListener('input', onInput);
      meterObserver.disconnect(); statusResize.disconnect(); resize.disconnect(); mutation.disconnect(); offWritten(); cancelAnimationFrame(frame); cancelAnimationFrame(dragFrame);
      handle.removeEventListener('pointerdown', down, true); handle.removeEventListener('pointermove', move, true);
      handle.removeEventListener('pointerup', end, true); handle.removeEventListener('pointercancel', end, true);
      handle.removeEventListener('keydown', key, true);
      tab.remove(); form.style.removeProperty('--fm-stop-clearance'); delete dock.dataset.fmSqueeze; delete dock.dataset.fmFolded; delete dock.dataset.fmRevealed;
    };
  }, []);
  return <span ref={anchor} hidden />;
}
