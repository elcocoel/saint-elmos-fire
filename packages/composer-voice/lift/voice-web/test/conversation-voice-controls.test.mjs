import assert from 'node:assert/strict';
import test from 'node:test';

import {
  conversationVoiceModes,
  createConversationVoiceControls,
} from '../src/conversation-voice-controls.ts';
import { transcribeWireAdapter } from '../src/destinations/transcribe-ws.ts';
import { wireCapabilities } from '../src/wire-capabilities.ts';

/**
 * THE INHERITANCE INVARIANT (ADR-0109 §4):
 *
 *   Every conversation shape runs the SAME control plane. A conversation with
 *   more than one voice in it is not a second implementation held in parity —
 *   it is this implementation, constructed with a different wire. So every
 *   behavioural case below is run against BOTH configurations from one table,
 *   and a difference is only ever allowed to come from a typed capability
 *   fact, mechanically.
 *
 * The two configurations are the two that ship: the unconstrained protocol an
 * ordinary conversation speaks, and the transcribe protocol a group
 * conversation speaks (no posture handshake, no control lane, no
 * service-paced turn, no typed turn, no speech verdict).
 */

const CONFIGURATIONS = [
  { name: 'ordinary conversation (unconstrained wire)', wire: undefined },
  { name: 'group conversation (transcribe wire)', wire: transcribeWireAdapter() },
];

/** A session recorder: the exact verbs the control plane is allowed to use. */
function fakeSession() {
  const calls = [];
  return {
    calls,
    capabilities: null,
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
    setPermissionMode: (mode) => void calls.push(`setPermissionMode:${mode}`),
  };
}

function harness(wire, overrides = {}) {
  const session = fakeSession();
  const state = {
    session,
    live: true,
    routable: true,
    opened: 0,
    ended: 0,
    modes: [],
    previews: [],
    finals: [],
    committed: [],
  };
  const controls = createConversationVoiceControls({
    wire,
    session: () => (state.live ? state.session : null),
    live: () => state.live,
    routable: () => state.routable,
    openCapture: () => {
      state.opened += 1;
      state.live = true;
      return true;
    },
    endCapture: () => {
      state.ended += 1;
      state.live = false;
    },
    onVoiceMode: (mode) => state.modes.push(mode),
    onCaptionPreview: (text) => state.previews.push(text),
    onCaptionFinal: (final) => state.finals.push(final),
    onCommit: (utterance) => state.committed.push(utterance),
    ...overrides,
  });
  return { controls, state, session };
}

for (const { name, wire } of CONFIGURATIONS) {
  test(`${name}: offers the same three postures, from the same derivation`, () => {
    const { controls } = harness(wire);
    assert.deepEqual(
      [...controls.voiceModes],
      ['conversation', 'push-to-talk', 'dictation'],
      'a conversation whose turn boundary is enforceable offers every posture; '
        + 'a shape that offered fewer would be a second control plane',
    );
  });

  test(`${name}: Push-to-Talk holds the route, commits on release`, async () => {
    const { controls, session } = harness(wire);
    controls.setVoiceMode('push-to-talk');
    session.calls.length = 0;

    assert.equal(
      controls.micAttachAllowed(),
      false,
      'nothing may attach the microphone while nobody is holding',
    );
    assert.equal(await controls.holdStart(), true);
    assert.equal(controls.isHeld(), true);
    assert.equal(controls.micAttachAllowed(), true, 'a hold opens the route gate');
    assert.deepEqual(session.calls, ['attachMic']);

    assert.equal(await controls.holdCommit(), true);
    assert.equal(controls.isHeld(), false);
    assert.deepEqual(
      session.calls,
      ['attachMic', 'detachMic'],
      'an intentional release commits the captured speech — a flush, never a discard',
    );
    assert.equal(controls.micAttachAllowed(), false, 'the gate closes again on release');
  });

  test(`${name}: a cancelled hold discards, and never commits`, async () => {
    const { controls, session } = harness(wire);
    controls.setVoiceMode('push-to-talk');
    await controls.holdStart();
    session.calls.length = 0;

    controls.holdAbort();
    assert.deepEqual(session.calls, ['abortMic']);
    assert.equal(controls.isHeld(), false);

    // Every further exit is idempotent: an unheld release invents no outcome.
    controls.holdAbort();
    assert.equal(await controls.holdCommit(), false);
    assert.deepEqual(session.calls, ['abortMic']);
  });

  test(`${name}: hold-to-open opens capture in the same gesture`, async () => {
    const { controls, state, session } = harness(wire);
    controls.setVoiceMode('push-to-talk');
    state.live = false;
    session.calls.length = 0;

    assert.equal(await controls.holdStart(), true);
    assert.equal(state.opened, 1, 'the hold itself opens capture');
    assert.equal(controls.isHeld(), true);
  });

  test(`${name}: releasing while startup is pending claims nothing was sent`, async () => {
    let settle;
    const { controls, state } = harness(wire, {
      openCapture: () => new Promise((resolve) => { settle = resolve; }),
    });
    controls.setVoiceMode('push-to-talk');
    state.live = false;

    const started = controls.holdStart();
    controls.holdAbort();
    settle(true);
    assert.equal(
      await started,
      false,
      'a hold released before the route existed must not report captured audio',
    );
  });

  test(`${name}: a posture change discards before restoring a non-hold route`, () => {
    const { controls, session } = harness(wire);
    controls.setVoiceMode('push-to-talk');
    session.calls.length = 0;

    controls.setVoiceMode('conversation');
    assert.deepEqual(
      session.calls.filter((call) => call === 'abortMic' || call === 'attachMic'),
      ['abortMic', 'attachMic'],
      'the previous posture\'s buffered speech is discarded before the route returns',
    );
  });

  test(`${name}: entering Push-to-Talk yields the route and never flushes`, () => {
    const { controls, session } = harness(wire);
    session.calls.length = 0;
    controls.setVoiceMode('push-to-talk');

    assert.ok(session.calls.includes('abortMic'));
    assert.ok(
      !session.calls.includes('attachMic'),
      'Push-to-Talk yields the microphone until the operator holds',
    );
    assert.ok(
      !session.calls.includes('detachMic'),
      'selecting a posture is not a physical release and must never commit',
    );
  });

  test(`${name}: the route does not return where ownership or focus forbids it`, () => {
    const { controls, state, session } = harness(wire);
    controls.setVoiceMode('push-to-talk');
    state.routable = false;
    session.calls.length = 0;

    controls.setVoiceMode('conversation');
    assert.deepEqual(
      session.calls,
      ['abortMic'],
      'a conversation that does not own the route may not take it back on a posture change',
    );
  });

  test(`${name}: dictation captions instead of turning speech into a turn`, () => {
    const { controls, state } = harness(wire);

    controls.setVoiceMode('dictation');
    controls.observeSpeech('half a sen', false);
    controls.observeSpeech('half a sentence', true);
    controls.observeSpeech('and another', true);
    assert.deepEqual(state.previews, [null, 'half a sen', null, null]);
    assert.deepEqual(state.finals, [
      { id: 1, text: 'half a sentence' },
      { id: 2, text: 'and another' },
    ]);
    assert.deepEqual(state.committed, [], 'captioned speech is never a turn');

    // Leaving dictation restores the ordinary boundary: recognized speech
    // becomes a committed utterance again, through the same one path.
    controls.setVoiceMode('conversation');
    controls.observeSpeech('spoken aloud', true);
    assert.deepEqual(state.committed.map((u) => u.text), ['spoken aloud']);
  });

  test(`${name}: every warm session runs the displayed posture`, () => {
    const { controls } = harness(wire);
    const warm = fakeSession();
    const unbind = controls.registerSession(warm);
    assert.deepEqual(warm.calls, ['setVoiceMode:conversation'], 'binding asserts the posture');

    controls.setVoiceMode('dictation');
    assert.deepEqual(warm.calls, ['setVoiceMode:conversation', 'setVoiceMode:dictation']);

    unbind();
    controls.setVoiceMode('conversation');
    assert.equal(warm.calls.length, 2, 'an unbound session is left alone');
  });

  test(`${name}: control values are asserted only where the wire carries them`, () => {
    const { controls } = harness(wire);
    const target = fakeSession();
    // No `modelIntent` / `effortIntent` exists on the control plane any more
    // (2026-09-02): the Agent's one inference choice is not socket state.
    controls.applyControls(target, { permissionMode: 'plan' });

    if (controls.capabilities.controlFrames) {
      assert.deepEqual(target.calls, ['setPermissionMode:plan']);
    } else {
      assert.deepEqual(
        target.calls,
        [],
        'a wire with no control lane must not be told something it cannot carry — '
          + 'asserting it anyway is how a door comes to believe a posture is in force',
      );
    }
  });

  test(`${name}: enrollment requires a single owner of the one microphone`, () => {
    const { controls, state } = harness(wire);
    controls.prepareForEnrollment();
    assert.equal(state.ended, 1);
  });

  test(`${name}: ending capture drops the hold and the caption, keeping the posture`, async () => {
    const { controls, state } = harness(wire);
    controls.setVoiceMode('dictation');
    controls.observeSpeech('mid-thought', false);
    controls.setVoiceMode('push-to-talk');
    await controls.holdStart();

    controls.reset();
    assert.equal(controls.isHeld(), false);
    assert.equal(state.previews.at(-1), null);
    assert.equal(controls.voiceMode(), 'push-to-talk', 'the posture is sticky across sessions');
  });
}

test('a posture nobody can enforce is never offered', () => {
  // The honest degradation: a wire that pairs a service-paced turn with no
  // control lane can be told nothing and stops for nothing, so the withholding
  // postures would be buttons that lie. The one derivation refuses to name
  // them — there is no second list to keep in agreement.
  const mute = wireCapabilities({ controlFrames: false, enginePacedTurns: true });
  assert.deepEqual([...conversationVoiceModes(mute)], ['conversation']);

  const controls = createConversationVoiceControls({
    wire: { controlFrames: false, enginePacedTurns: true },
    session: () => null,
    live: () => false,
  });
  controls.setVoiceMode('push-to-talk');
  assert.equal(
    controls.voiceMode(),
    'conversation',
    'an unofferable posture is refused in the one place, not half-applied by a caller',
  );
  assert.equal(controls.holdStart(), false);
});

test('the transcribe wire states what it cannot express, and nothing else', () => {
  // ONE backend voice-intake implementation serves every voice socket
  // (ADR-0109), so this wire's posture handshake, control lane and speech
  // verdict are the ordinary ones — and with a conversation admitted at
  // socket open, the service dispatches a committed utterance ITSELF
  // (ADR-0109 §7). What remains genuinely absent is a typed-turn lane: no
  // reasoner is bound to the socket itself.
  assert.deepEqual(wireCapabilities(transcribeWireAdapter()), {
    speechVerdict: true,
    acknowledgesDispatch: true,
    controlFrames: true,
    enginePacedTurns: true,
    typedTurns: false,
  });
  // Absence of an adapter is the unconstrained protocol, not a degraded one.
  assert.deepEqual(wireCapabilities(undefined), {
    speechVerdict: true,
    acknowledgesDispatch: true,
    controlFrames: true,
    enginePacedTurns: true,
    typedTurns: true,
  });
});
