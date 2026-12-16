// A terminal agent's floating voice (terminal-voice.tsx): its place is a share of the free room around it, so it stays
// inside the terminal as the pane changes size, and this device keeps it.
import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_VOICE_PLACE, VOICE_PLACE_KEY, keepVoicePlace, placeAt, placeIn, readVoicePlace } from '../src/terminal-voice-place.ts';

const room = { left: 100, top: 50, width: 800, height: 600 };
const piece = { width: 200, height: 130 };

test('it starts at the terminal’s top right', () => {
  assert.deepEqual(DEFAULT_VOICE_PLACE, { x: 1, y: 0 });
  assert.deepEqual(placeIn(room, piece, DEFAULT_VOICE_PLACE), { left: 700, top: 50 });
});

test('a drag’s top left becomes a share of the room, kept inside it', () => {
  assert.deepEqual(placeAt(room, piece, 400, 285), { x: 0.5, y: 0.5 });
  assert.deepEqual(placeAt(room, piece, -500, 9000), { x: 0, y: 1 });
  assert.deepEqual(placeIn(room, piece, placeAt(room, piece, 400, 285)), { left: 400, top: 285 });
});

test('the same place in a smaller pane is still inside it; a pane smaller than the piece pins it to the top left', () => {
  const small = { left: 0, top: 0, width: 400, height: 300 };
  assert.deepEqual(placeIn(small, piece, { x: 1, y: 1 }), { left: 200, top: 170 });
  assert.deepEqual(placeIn({ left: 10, top: 20, width: 100, height: 100 }, piece, { x: 1, y: 1 }), { left: 10, top: 20 });
  assert.deepEqual(placeAt({ left: 10, top: 20, width: 100, height: 100 }, piece, 50, 50), { x: 0, y: 0 });
});

test('this device keeps the place; anything else reads as the default', () => {
  const kept = new Map<string, string>();
  const storage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); } };
  assert.deepEqual(readVoicePlace(storage), DEFAULT_VOICE_PLACE);
  keepVoicePlace({ x: 0.25, y: 0.75 }, storage);
  assert.equal(kept.get(VOICE_PLACE_KEY), '{"x":0.25,"y":0.75}');
  assert.deepEqual(readVoicePlace(storage), { x: 0.25, y: 0.75 });
  kept.set(VOICE_PLACE_KEY, '{"x":2,"y":-1}');
  assert.deepEqual(readVoicePlace(storage), { x: 1, y: 0 });
  for (const bad of ['nope', '{"x":"a","y":0}', '[]']) {
    kept.set(VOICE_PLACE_KEY, bad);
    assert.deepEqual(readVoicePlace(storage), DEFAULT_VOICE_PLACE);
  }
});
