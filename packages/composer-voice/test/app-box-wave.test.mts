// What the iPhone's own message box is told about the voice is what the dock's wave is drawn with (native-box/wave.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readWave } from '../src/native-box/wave.ts';
import { buildVoiceFlowOpacity, buildVoiceFlowPoints } from '../lift/src/shared/control-dock-widgets/VoiceSignalIndicator.tsx';

const dock = (own: Record<string, string>, verdict?: string) => {
  const read = verdict === undefined ? null : { dataset: { voiceIdVerdict: verdict } };
  const node = { matches: () => true, querySelector: () => read, style: { getPropertyValue: (name: string) => own[name] ?? '' } };
  return node as unknown as HTMLElement;
};
const trail = Array.from({ length: 24 }, (_, i) => (i % 5) / 5);

test('every sample of the trail, and how much of the line is seen', () => {
  const now = readWave(dock({}), trail);
  assert.equal(now.wave.length, 24);
  buildVoiceFlowPoints(trail).forEach(({ y }, i) => assert.ok(Math.abs(now.wave[i] - y) <= 0.005));
  assert.equal(now.part, buildVoiceFlowOpacity(trail));
  assert.deepEqual([now.long, now.shade, now.ink], [1, 1, null]);
  assert.equal(readWave(dock({}), new Array(24).fill(0)).part, 0);
});

test('a pause that runs out shortens the line, down to its last two pixels', () => {
  const at = (length: string) => readWave(dock({ '--fm-quiet-length': length, '--fm-quiet-end': '2', '--fm-quiet-opacity': '0.8' }), trail);
  assert.deepEqual([at('0.5000').long, at('0.5000').shade], [0.5, 0.8]);
  assert.equal(at('0.0000').long, 0.013);
  assert.equal(at('1.0000').long, 1);
});

test('the colour is Voice ID’s only once it has judged', () => {
  const before = globalThis.getComputedStyle;
  globalThis.getComputedStyle = (() => ({ color: 'rgb(1, 2, 3)' })) as unknown as typeof getComputedStyle;
  try {
    assert.equal(readWave(dock({}, 'protected'), trail).ink, null);
    assert.equal(readWave(dock({}, 'accepted'), trail).ink, 'rgb(1, 2, 3)');
    assert.equal(readWave(dock({}, 'rejecting'), trail).ink, 'rgb(1, 2, 3)');
  } finally { globalThis.getComputedStyle = before; }
});
