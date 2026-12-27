// The read of what a chat has said: asked again while its app starts, one plain line after that, gone once it gets through.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { copyOf, failureLine } from '../src/failure-details.ts';
import { createMissedSpeechReader, MISSED_SPEECH } from '../src/missed-speech.ts';

globalThis.fetch = (async () => ({ json: async () => ({ about: 'Fire 1, win 11' }) })) as never;
const late = () => Object.assign(new Error('signal timed out'), { name: 'TimeoutError' });
const settled = (ms = 25) => new Promise((done) => setTimeout(done, ms));
const reader = () => createMissedSpeechReader((error) => `${(error as Error).name}: ${(error as Error).message}`, [1, 1]);

test('an app that is still starting costs a wait, never a line', async () => {
  const shown: (string | null)[] = [];
  let asked = 0;
  reader().read('a', async () => { asked += 1; if (asked < 3) throw late(); }, (line) => shown.push(line));
  await settled();
  assert.equal(asked, 3);
  assert.deepEqual(shown, [null]);
});

test('a read that keeps failing says one plain line, and the first that gets through takes it back', async () => {
  const shown: (string | null)[] = [];
  let starting = true;
  reader().read('a', async () => { if (starting) throw late(); }, (line) => shown.push(line));
  await settled();
  assert.deepEqual(shown, [MISSED_SPEECH]); // once, however often it is asked
  assert.equal(copyOf(MISSED_SPEECH), `${MISSED_SPEECH}\n\nTimeoutError: signal timed out\nFire 1, win 11`);
  starting = false;
  await settled();
  assert.deepEqual(shown, [MISSED_SPEECH, null]);
});

test('a chat that was left is not asked for again and says nothing', async () => {
  const shown: (string | null)[] = [];
  let asked = 0;
  const speech = reader();
  speech.read('a', async () => { asked += 1; throw late(); }, (line) => shown.push(line));
  speech.stop('a');
  await settled();
  assert.equal(asked, 1);
  assert.deepEqual(shown, []);
});

test('a failure shows the sentence it carries, never the browser’s name for it', () => {
  assert.equal(failureLine(late(), 'Not sent'), 'Not sent');
  assert.equal(failureLine(new TypeError('Failed to fetch'), 'Not sent'), 'Not sent');
  assert.equal(failureLine(new Error('Pi is asking you something first.'), 'x'), 'Pi is asking you something first.');
  assert.equal(failureLine(null, 'Not sent'), 'Not sent');
});

test('the window reads speech through it, and shows no described error', async () => {
  const vm = await readFile(new URL('../lift/src/viewmodels/useSwitchBoardVM.ts', import.meta.url), 'utf8');
  assert.equal(vm.match(/\brecoverConversationSpeech\(/g)?.length, 1);
  assert.doesNotMatch(vm, /setSessionError\([^;]*describeError/);
});
