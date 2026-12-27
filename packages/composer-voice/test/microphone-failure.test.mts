// What the line over the composer says when the microphone can't be used (src/microphone-failure.ts).
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { describeError } from '../lift/src/shared/voice-web/errors.ts';
import { copyOf } from '../src/failure-details.ts';
import { microphoneFailure, MICROPHONE } from '../src/microphone-failure.ts';

globalThis.fetch = (async () => ({ json: async () => ({ about: 'Fire 1, mac 27, arm64' }) })) as never;
const failed = (name: string, message: string) => `Microphone setup failed: ${describeError(Object.assign(new Error(message), { name }))}`;

test('a microphone that is refused, missing or in use says so, in every browser’s words for it', () => {
  const cases: [string, string, string][] = [
    ['NotAllowedError', 'Permission denied by system', MICROPHONE.refused],
    ['NotAllowedError', 'The request is not allowed by the user agent or the platform in the current context.', MICROPHONE.refused],
    ['NotFoundError', 'Requested device not found', MICROPHONE.missing],
    ['OverconstrainedError', 'Invalid constraint', MICROPHONE.missing], // Safari on a Mac with no microphone at all
    ['OverconstrainedError', '', MICROPHONE.missing],
    ['NotReadableError', 'Could not start audio source', MICROPHONE.silent],
    ['EncodingError', 'odd', MICROPHONE.unknown],
  ];
  for (const [name, message, line] of cases) assert.equal(microphoneFailure(failed(name, message)), line, name);
});

test('anything else the voice says is left as it is', () => {
  for (const words of ['Voice audio arrived but could not be played.', 'NotFoundError: something', ''])
    assert.equal(microphoneFailure(words), null);
});

test('Copy takes the line, the browser’s own words and which Fire it is', async () => {
  const line = microphoneFailure(failed('NotFoundError', 'Requested device not found'))!;
  await new Promise((done) => setTimeout(done, 0));
  assert.equal(copyOf(line), `${line}\n\nMicrophone setup failed: NotFoundError: Requested device not found\nFire 1, mac 27, arm64`);
  assert.equal(copyOf('Not sent'), 'Not sent');
});

test('the window shows it: the session’s words go through here, and the start’s own error doesn’t replace them', async () => {
  const vm = await readFile(new URL('../lift/src/viewmodels/useSwitchBoardVM.ts', import.meta.url), 'utf8');
  assert.match(vm, /const microphone = microphoneFailure\(msg\);/);
  assert.match(vm, /microphoneSaidRef\.current\.get\(session\) \?\? failureLine\(err, /);
  const session = await readFile(new URL('../lift/src/shared/voice-web/conversation-session.ts', import.meta.url), 'utf8');
  assert.match(session, /`Microphone setup failed: \$\{describeError\(/);
});
