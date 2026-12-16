// fire tests: the default box is v1's ears with the
// light voice, Nemotron Unified + Kitten ("kitten_unified_pvad", the voice the first launch downloads), but only where
// nobody has picked one. A pick the page has stored ("Parakeet (newest) + Chatterbox", or the old
// default someone chose) is kept as it is: Fire's voice-preferences.tsx keeps a stored id the engine still lists, and
// the engine still lists every box (engine/tests/test_v1_ears.py).
import assert from 'node:assert/strict';
import test from 'node:test';

import { createElement } from 'react';
import TestRenderer, { act } from 'react-test-renderer';

const KEY = 'switchboard:speech-pipeline';
const storage = new Map<string, string>();
const writes: string[] = [];
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
const events = new EventTarget();
(globalThis as Record<string, unknown>).window = Object.assign(globalThis, {
  addEventListener: events.addEventListener.bind(events),
  removeEventListener: events.removeEventListener.bind(events),
  localStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { writes.push(`set ${key}=${value}`); storage.set(key, value); },
    removeItem: (key: string) => { writes.push(`remove ${key}`); storage.delete(key); },
  },
});
// The engine's catalog as /api/speech-pipelines serves it (engine/fire_engine/stacks/__init__.py's order).
const SERVED = ['unified_pvad', 'kitten_unified_pvad', 'chatterbox_unified_pvad', 'whisper_pvad', 'chatterbox_whisper_pvad',
  'parakeet_unified_pvad', 'chatterbox_parakeet_pvad'];
(globalThis as Record<string, unknown>).fetch = async (url: string) => {
  assert.equal(url, '/api/speech-pipelines');
  const body = { default: 'kitten_unified_pvad', pipelines: SERVED.map((id) => ({ id, label: id, description: id, components: [] })) };
  return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
};

const { VoicePreferencesProvider, useVoicePreferences } = await import('@/lib/voice/voice-preferences.tsx');
const { DEFAULT_SPEECH_PIPELINE } = await import('@/lib/voice/speech-pipeline-catalog.ts');

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/** The box the page opens the voice on, once the stored preference and the engine's catalog are read. */
async function boxOnLoad(stored: string | null): Promise<string> {
  storage.clear();
  writes.length = 0;
  if (stored !== null) storage.set(KEY, stored);
  let seen = '';
  function Probe() {
    seen = useVoicePreferences().speechPipeline;
    return null;
  }
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(createElement(VoicePreferencesProvider, null, createElement(Probe)));
  });
  await act(async () => { await tick(); await tick(); });
  await act(async () => renderer.unmount());
  return seen;
}

test('the page’s default box is v1’s ears with the light voice, Nemotron Unified + Kitten', () => {
  assert.equal(DEFAULT_SPEECH_PIPELINE, 'kitten_unified_pvad');
});

test('where nobody has picked, the voice opens on Nemotron Unified + Kitten, and nothing is written for the user', async () => {
  assert.equal(await boxOnLoad(null), 'kitten_unified_pvad');
  assert.deepEqual(writes, []);
});

test("a stored pick, Parakeet (newest) + Chatterbox, is kept as it is", async () => {
  assert.equal(await boxOnLoad('chatterbox_parakeet_pvad'), 'chatterbox_parakeet_pvad');
  assert.deepEqual(writes, [], 'the stored pick is neither removed nor rewritten');
  assert.equal(storage.get(KEY), 'chatterbox_parakeet_pvad');
});

test('every pick from before is kept, the old defaults included', async () => {
  for (const pick of ['unified_pvad', 'parakeet_unified_pvad', 'chatterbox_parakeet_pvad', 'chatterbox_whisper_pvad']) {
    assert.equal(await boxOnLoad(pick), pick);
    assert.deepEqual(writes, [], pick);
  }
});
