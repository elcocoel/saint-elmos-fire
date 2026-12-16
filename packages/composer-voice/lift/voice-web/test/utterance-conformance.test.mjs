import assert from 'node:assert/strict';
import test from 'node:test';

import { createConversationVoiceControls } from '../src/conversation-voice-controls.ts';
import { transcribeWireAdapter } from '../src/destinations/transcribe-ws.ts';

/**
 * THE UTTERANCE CONTRACT, CROSS-WIRE (ADR-0109).
 *
 *   A displayed mode means ONE thing, because ONE backend voice-intake
 *   implementation serves every voice socket. The engine holds the dispatch
 *   posture, accumulates across natural pauses, commits only on release while
 *   the operator holds, discards on abort, and receipts the flush.
 *
 * This side's remaining half is therefore small and must STAY small: send the
 * release/abort verbs, report recognized speech, route it by posture, and name
 * the engine's committed utterance exactly once. The withholding semantics
 * themselves are proven where they execute — `backend/engine/tests/
 * test_voice_intake_convergence.py` runs the natural-pause, multi-segment,
 * exactly-once, abort and receipt cases against both destinations of the one
 * core.
 *
 * What must NOT come back is this side reconstructing any of that for one
 * wire. Both configurations run the identical code below; a case that passes
 * for one and not the other is the drift this suite exists to catch.
 */

const CONFIGURATIONS = [
  {
    name: 'ordinary conversation (unconstrained wire)',
    wire: undefined,
    // The service runs the turn itself; this side's commit attests it.
    mechanic: 'remote',
  },
  {
    name: 'group conversation (transcribe wire)',
    wire: transcribeWireAdapter(),
    // Same intake core — and with the conversation admitted at socket open,
    // the service dispatches the committed utterance itself (ADR-0109 §7).
    mechanic: 'remote',
  },
];

function fakeSession() {
  const calls = [];
  return {
    calls,
    attachMic: () => {
      calls.push('attachMic');
      return Promise.resolve(true);
    },
    detachMic: () => {
      calls.push('detachMic');
      return Promise.resolve(true);
    },
    abortMic: () => void calls.push('abortMic'),
    setVoiceMode: (mode) => void calls.push(`setVoiceMode:${mode}`),
    setPermissionMode: () => {},
  };
}

function harness(wire) {
  const session = fakeSession();
  const state = { live: true, committed: [], segments: [], captions: [], finals: [] };
  const controls = createConversationVoiceControls({
    wire,
    session: () => session,
    live: () => state.live,
    openCapture: () => true,
    onSegment: (segment) => state.segments.push(segment),
    onCommit: (utterance) => state.committed.push(utterance),
    onCaptionPreview: (text) => state.captions.push(text),
    onCaptionFinal: (final) => state.finals.push(final),
  });
  return { controls, state, session };
}

const texts = (utterances) => utterances.map((u) => u.text);

for (const { name, wire, mechanic } of CONFIGURATIONS) {
  const held = async (controls) => {
    controls.setVoiceMode('push-to-talk');
    await controls.holdStart();
  };

  test(`${name}: recognized-but-not-final speech never commits`, async () => {
    const { controls, state } = harness(wire);
    await held(controls);

    controls.observeSpeech('half a thou', false);
    assert.deepEqual(state.committed, [], 'a partial is display, never a turn');
    assert.deepEqual(state.segments, [{ text: 'half a thou', final: false }]);
  });

  test(`${name}: release flushes, and the engine's committed utterance lands once`, async () => {
    const { controls, state, session } = harness(wire);
    await held(controls);
    controls.observeSpeech('half a thou', false);
    session.calls.length = 0;

    assert.equal(await controls.holdCommit(), true);
    assert.deepEqual(
      session.calls,
      ['detachMic'],
      'the release is the flush — the one verb that asks the engine to commit',
    );
    assert.deepEqual(
      state.committed,
      [],
      'and nothing is claimed committed until the engine says so',
    );

    // The engine finalizes the whole held utterance and sends it once.
    controls.observeSpeech('half a thought and the rest', true);
    assert.deepEqual(
      texts(state.committed),
      ['half a thought and the rest'],
      'ONE utterance for the hold — the engine accumulated across the pause, so '
        + 'this side never had to and never sees the pieces',
    );
  });

  test(`${name}: a cancelled hold discards, and commits nothing`, async () => {
    const { controls, state, session } = harness(wire);
    await held(controls);
    controls.observeSpeech('never meant to send this', false);
    session.calls.length = 0;

    controls.holdAbort();
    controls.holdAbort();
    assert.deepEqual(session.calls, ['abortMic'], 'the engine is told to discard');
    assert.deepEqual(state.committed, []);

    // The next hold starts clean; nothing leaks across the boundary.
    await controls.holdStart();
    controls.observeSpeech('a fresh thought', true);
    assert.deepEqual(texts(state.committed), ['a fresh thought']);
  });

  test(`${name}: repeated release is idempotent`, async () => {
    const { controls, state, session } = harness(wire);
    await held(controls);
    await controls.holdCommit();
    session.calls.length = 0;

    assert.equal(await controls.holdCommit(), false);
    assert.equal(await controls.holdCommit(), false);
    assert.deepEqual(session.calls, [], 'one gesture, one flush');
    assert.deepEqual(state.committed, []);
  });

  test(`${name}: the commit names who realizes the turn`, async () => {
    const { controls, state } = harness(wire);
    await held(controls);
    await controls.holdCommit();
    controls.observeSpeech('who dispatches this', true);

    assert.equal(state.committed[0]?.mechanic, mechanic);
    assert.equal(state.committed[0]?.id, 1, 'ids are monotonic: one utterance, one id');
  });

  test(`${name}: conversation mode commits each finalized utterance`, () => {
    const { controls, state } = harness(wire);
    controls.observeSpeech('first utterance', true);
    controls.observeSpeech('second utterance', true);

    assert.deepEqual(texts(state.committed), ['first utterance', 'second utterance']);
    assert.deepEqual(state.committed.map((u) => u.id), [1, 2]);
  });

  test(`${name}: dictation captions and commits nothing`, () => {
    const { controls, state } = harness(wire);
    controls.setVoiceMode('dictation');
    controls.observeSpeech('minutes for the', false);
    controls.observeSpeech('minutes for the file', true);

    assert.deepEqual(state.committed, [], 'dictation never turns speech into a turn');
    assert.deepEqual(state.segments, [], 'captioned speech is not transcript display either');
    assert.deepEqual(texts(state.finals), ['minutes for the file']);
    assert.equal(state.captions.at(-1), null, 'the caption clears when it finalizes');
  });

  test(`${name}: silence commits nothing`, async () => {
    const { controls, state } = harness(wire);
    await held(controls);
    await controls.holdCommit();
    // The engine commits no empty utterance, and neither does this.
    controls.observeSpeech('   ', true);
    assert.deepEqual(state.committed, []);
  });

  test(`${name}: ending capture closes a hold in progress`, async () => {
    const { controls, state } = harness(wire);
    await held(controls);
    controls.observeSpeech('mid-hold when the socket died', false);

    controls.reset();
    assert.deepEqual(state.committed, []);
    assert.equal(controls.isHeld(), false);
  });
}

test('this side reconstructs no release semantics of its own', async () => {
  // The compensation that is gone: staging finalized segments through a hold,
  // watching a speech window to guess whether one more was in flight, and
  // settling stranded transactions at the next gesture. All of it existed
  // because one socket had no posture; the socket has one now.
  const { readFileSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const src = fileURLToPath(new URL('../src/', import.meta.url));
  for (const file of ['utterance-transaction.ts', 'conversation-voice-controls.ts']) {
    const source = readFileSync(src + file, 'utf8');
    for (const gone of [/staged/i, /speechOpen/i, /settle\(/, /withheld/i]) {
      assert.doesNotMatch(
        source,
        gone,
        `${file} must not rebuild backend release semantics (${gone})`,
      );
    }
  }
});
