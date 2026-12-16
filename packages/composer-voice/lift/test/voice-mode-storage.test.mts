import assert from 'node:assert/strict';
import test from 'node:test';

import {
  VOICE_MODE_STORAGE_KEY,
  loadVoiceModePreference,
} from '../src/lib/voice/voice-mode-storage.ts';

test('legacy Walkie preference migrates in place to Push to Talk', () => {
  const writes: Array<[string, string]> = [];
  const storage = {
    getItem: (key: string) => key === VOICE_MODE_STORAGE_KEY ? 'walkie' : null,
    setItem: (key: string, value: string) => writes.push([key, value]),
  };

  assert.equal(loadVoiceModePreference(storage), 'push-to-talk');
  assert.deepEqual(writes, [[VOICE_MODE_STORAGE_KEY, 'push-to-talk']]);
});

test('current Push-to-Talk preference is read without a rewrite', () => {
  const writes: Array<[string, string]> = [];
  const storage = {
    getItem: () => 'push-to-talk',
    setItem: (key: string, value: string) => writes.push([key, value]),
  };

  assert.equal(loadVoiceModePreference(storage), 'push-to-talk');
  assert.deepEqual(writes, []);
});

test('unknown stored modes fail closed to Conversation', () => {
  const storage = {
    getItem: () => 'radio',
    setItem: () => { throw new Error('invalid modes must not be rewritten'); },
  };

  assert.equal(loadVoiceModePreference(storage), 'conversation');
});
