// Pane dividers, Orca 1.4.301's drag (TabGroupSplitNodeTree.tsx, dragRatio): the line moves by the pointer's travel
// from where it was grabbed, over the split's size less the handle's, clamped to 15–85% without snapping.
import test from 'node:test';
import assert from 'node:assert/strict';
import { dragRatio, MAX_RATIO, MIN_RATIO, startingRatio } from '../src/orca/components/tab-group/TabGroupSplitNodeTree.tsx';

const at = (startRatio: number, travel: number, more: Partial<Parameters<typeof dragRatio>[0]> = {}) =>
  dragRatio({ startRatio, startPos: 500, pos: 500 + travel, startContainerPos: 0, containerPos: 0, startAvailablePx: 1000, availablePx: 1000, ...more });

test('the line moves by the pointer\'s travel from where it was grabbed, not to where the pointer is', () => {
  assert.equal(at(0.5, 0), 0.5, 'a grab a few pixels off the line does not jump it');
  assert.equal(at(0.5, 100), 0.6);
  assert.equal(at(0.3, -50), 0.25);
});

test('the clamp is Orca\'s 15–85%', () => {
  assert.equal(MIN_RATIO, 0.15);
  assert.equal(MAX_RATIO, 0.85);
  assert.equal(at(0.5, -2000), 0.15);
  assert.equal(at(0.5, 2000), 0.85);
});

test('a split already outside 15–85% does not snap on grab; it can only come back toward the range', () => {
  assert.equal(at(0.05, 0), 0.05);
  assert.equal(at(0.05, -100), 0.05, 'never smaller than where it began');
  assert.equal(at(0.05, 50), 0.1);
  assert.equal(at(0.95, 0), 0.95);
  assert.equal(at(0.95, 100), 0.95);
});

test('when the split itself moves or resizes during the drag, the first side keeps the pointer\'s travel in pixels', () => {
  // The split grew by 200px and moved 100px left: the first side was 500px, the pointer travelled 50px.
  const ratio = at(0.5, 50, { containerPos: -100, availablePx: 1200 });
  assert.ok(ratio !== null && Math.abs(ratio * 1200 - (500 + 50 + 100)) < 1e-9, String(ratio));
});

test('a side held at its minimum starts the drag from where the line is, not from the share it was given', () => {
  // A window of 914px shared half and half, the second side held at 540px: the line stands at 374px.
  assert.equal(startingRatio(0.5, 374 / 914, 914), 374 / 914);
  assert.equal(startingRatio(0.5, 500.4 / 1000, 1000), 0.5, 'a rounded pixel is no difference');
  assert.equal(startingRatio(null, 0.4, 1000), 0.4);
});

test('no room, no answer', () => {
  assert.equal(at(0.5, 10, { availablePx: 0 }), null);
});

test('a held pane divider marks its split as sizing until it is let go, so the composers under it fit once (waste audit)', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/orca/components/tab-group/TabGroupSplitNodeTree.tsx', import.meta.url), 'utf8');
  const down = src.slice(src.indexOf('const onPointerDown'), src.indexOf('const follow'));
  const cleanup = src.slice(src.indexOf('const cleanup'), src.indexOf('onRatioChange(draggedRatio)'));
  assert.match(down, /container\.setAttribute\('data-sizing', 'pane'\)/);
  assert.match(cleanup, /container\.removeAttribute\('data-sizing'\)/);
  // ComposerFit waits for any held ancestor marked data-sizing (afterSashRelease, tested in composer-voice)
  const fit = readFileSync(new URL('../../composer-voice/src/ComposerFit.tsx', import.meta.url), 'utf8');
  assert.match(fit, /node\.closest\('\[data-sizing\]'\)/);
});
