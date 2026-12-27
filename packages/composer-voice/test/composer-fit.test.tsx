import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import * as fit from '../src/ComposerFit';

test('the coherent ladder measures Full, Trimmed, then Compact, then folds', async () => {
  const visits: number[] = [];
  assert.equal(fit.squeezeLevel((level: number) => { visits.push(level); return level === 2; }), 2);
  assert.deepEqual(visits, [0, 1, 2]);
  assert.equal(fit.squeezeLevel(() => false), 3);
  assert.equal(fit.squeezeLevel(() => true), 0);
});

test('a drag folds one grid step past minimum and unfolds one step upward', async () => {
  assert.equal(fit.foldAfterDrag({ folded: false, startHeight: 128, min: 128, dy: 19 }), false);
  assert.equal(fit.foldAfterDrag({ folded: false, startHeight: 168, min: 128, dy: 60 }), true);
  assert.equal(fit.foldAfterDrag({ folded: true, startHeight: 128, min: 128, dy: -20 }), false);
  assert.equal(fit.foldAfterDrag({ folded: true, startHeight: 128, min: 128, dy: -19 }), true);
});

test('composer fit CSS consumes existing tokens or local sums', () => {
  let css = '';
  try { css = readFileSync('packages/composer-voice/src/composer-fit.css', 'utf8'); } catch { assert.fail('composer-fit.css is not implemented'); }
  const sources = [
    'packages/tokens/src/tokens.generated.css',
    'packages/composer-voice/lift/src/shared/control-dock-widgets/control-dock.css',
  ].map(p => readFileSync(p, 'utf8')).join('\n');
  const defined = new Set([...sources.matchAll(/(--[\w-]+)\s*:/g)].map(m => m[1]));
  for (const [, name] of css.matchAll(/var\((--[\w-]+)/g)) {
    assert.ok(name.startsWith('--fm-') || defined.has(name), `undefined token ${name}`);
  }
});

test('while a window sash is held the ladder waits, and runs once when it is let go', () => {
  const attrs = new Set(['data-sizing']);
  const shell = { hasAttribute: (name: string) => attrs.has(name) };
  const inside = { closest: (selector: string) => selector === '[data-sizing]' && attrs.has('data-sizing') ? shell : null };
  const watchers: { run: () => void; target: unknown; options: MutationObserverInit; live: boolean }[] = [];
  class Watch {
    entry: { run: () => void; target: unknown; options: MutationObserverInit; live: boolean };
    constructor(run: () => void) { this.entry = { run, target: null, options: {}, live: false }; watchers.push(this.entry); }
    observe(target: unknown, options: MutationObserverInit) { Object.assign(this.entry, { target, options, live: true }); }
    disconnect() { this.entry.live = false; }
  }
  const Observer = Watch as unknown as typeof MutationObserver;
  let runs = 0;
  const stop = fit.afterSashRelease(inside as unknown as Element, () => runs++, Observer);
  assert.ok(stop, 'a held sash defers the ladder');
  assert.deepEqual(watchers[0]!.options, { attributes: true, attributeFilter: ['data-sizing'] });
  assert.equal(watchers[0]!.target, shell);
  watchers[0]!.run();
  assert.equal(runs, 0, 'still held');
  attrs.delete('data-sizing');
  watchers[0]!.run();
  assert.equal(runs, 1, 'let go: measured once');
  assert.equal(watchers[0]!.live, false);
  assert.equal(fit.afterSashRelease(inside as unknown as Element, () => runs++, Observer), null, 'no sash held: measure now');
  attrs.add('data-sizing');
  const cancel = fit.afterSashRelease(inside as unknown as Element, () => runs++, Observer)!;
  cancel();
  assert.equal(watchers.at(-1)!.live, false, 'an unmounted composer stops waiting');
});

test('a change of width alone starts the ladder where the last one ended, with the same rung as a full ladder', () => {
  // the rung a dock fits at each width: wider fits a lower rung (Full 0 from 600, Trimmed 1 from 420, Compact 2 from 300)
  const fitsAt = (width: number) => (level: number) => width >= [600, 420, 300][level]!;
  const widths = [1000, 700, 600, 599, 500, 420, 419, 350, 300, 299, 200, 250, 310, 430, 650, 900];
  for (const start of widths) for (const width of widths) {
    const last = { width: start, level: fit.squeezeLevel(fitsAt(start)) };
    const trials = fit.ladderFrom(last, width)!;
    const tried: number[] = [];
    const level = fit.squeezeLevel((l) => { tried.push(l); return fitsAt(width)(l); }, trials.from, trials.knownFit);
    assert.equal(level, fit.squeezeLevel(fitsAt(width)), `from ${start} to ${width}`);
    // never more trials than the full ladder; a narrower dock never tries a rung below the old one
    assert.ok(tried.length <= Math.min(3, fit.squeezeLevel(fitsAt(width)) + 1), `from ${start} to ${width}: ${tried}`);
    if (width < start) assert.ok(tried.every((l) => l >= last.level));
    // Trimmed is always tried when it is the answer: its trial sets the labels' trim width for this width
    if (level === 1) assert.ok(tried.includes(1));
  }
  assert.equal(fit.ladderFrom(null, 500), null, 'no ladder yet: measure all of it');
});

test('a wider dock at Full tries nothing; a narrower one at Full tries Full alone', () => {
  let tried = 0;
  const t1 = fit.ladderFrom({ width: 800, level: 0 }, 900)!;
  assert.equal(fit.squeezeLevel(() => { tried++; return true; }, t1.from, t1.knownFit), 0);
  assert.equal(tried, 0);
  const t2 = fit.ladderFrom({ width: 900, level: 0 }, 880)!;
  assert.equal(fit.squeezeLevel(() => { tried++; return true; }, t2.from, t2.knownFit), 0);
  assert.equal(tried, 1);
});

test("a trimmed label's box is never wider than its words, a name that fits is whole, and only a longer one is cut", () => {
  const ten = (text: string) => [...text].length * 10; // every letter ten wide
  assert.deepEqual(fit.trimmedLabel([...'Auto'], 40, 120, ten), { width: 40, text: null }, 'its own width, not the shared one');
  assert.deepEqual(fit.trimmedLabel([...'fake-1'], 60, 60, ten), { width: 60, text: null }, 'no last letter lost');
  assert.deepEqual(fit.trimmedLabel([...'Custom endpoint'], 150, 80, ten), { width: 80, text: 'Custom …' });
  assert.deepEqual(fit.trimmedLabel([...'Sonnet'], 60, 50, ten), { width: 50, text: 'Sonn…' }, 'four letters stay');
});

test('what a short name leaves goes to the longer ones: none is cut while the row has room for all', () => {
  assert.equal(fit.sharedWidth([40, 240, 60], 340), 240, 'all whole');
  assert.equal(fit.sharedWidth([40, 240, 60], 300), 200, 'only the longest is cut, and only by what is missing');
  assert.equal(fit.sharedWidth([200, 240, 60], 300), 120, 'two long ones are cut together, at one width');
  assert.equal(fit.sharedWidth([200, 240, 220], 300), 100);
});
