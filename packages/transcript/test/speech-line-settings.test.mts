// The line is a fixed scale of time; a segment is its clip's real duration at
// that scale, and only once the segments fill the line do they all compress by one factor.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SPEECH_LINE_SETTINGS_DEFAULTS as D, SPEECH_SEGMENT_GAP, segmentWidths } from '../src/speech-line/speech-line-settings.ts';

test('the full width is a minute of audio: a segment is its duration at that scale', () => {
  assert.equal(D.secondsAcross, 60);
  assert.deepEqual(segmentWidths([6, 3], 300), [30, 15]);
});

test('while they fit, a new segment leaves the drawn ones as they were', () => {
  const before = segmentWidths([6, 4.2], 300);
  const after = segmentWidths([6, 4.2, 9], 300);
  assert.deepEqual(after.slice(0, 2), before);
});

test('past the line, all compress by one factor and fill it exactly', () => {
  const widths = segmentWidths([30, 20, 25, 15], 300);
  const total = widths.reduce((a, b) => a + b, 0) + SPEECH_SEGMENT_GAP * (widths.length - 1);
  assert.ok(Math.abs(total - 300) < 1e-9);
  const natural = [30, 20, 25, 15].map((s) => s * 5);
  const factors = widths.map((w, i) => w / natural[i]!);
  assert.ok(factors.every((f) => Math.abs(f - factors[0]!) < 1e-12));
});
