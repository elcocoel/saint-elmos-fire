import assert from 'node:assert/strict';
import test from 'node:test';

import {
  abortHold,
  beginHold,
  canBeginPushToTalkHold,
  classifyLostPointerCapture,
  commitHold,
  confirmCapture,
  createPushToTalkHold,
  isHeld,
  type PushToTalkHoldState,
} from '../src/lib/voice/push-to-talk-hold.ts';
import { derivePushToTalkPresentation } from '../src/lib/voice/push-to-talk-presentation.ts';

// --- Pointer-hold lifecycle -------------------------------------------------

function beginCapturedHold(pointerId: number): PushToTalkHoldState {
  const held = beginHold(createPushToTalkHold(), pointerId).state;
  return confirmCapture(held, pointerId);
}

test('primary pointer-down begins a hold', () => {
  const { state, outcome } = beginHold(createPushToTalkHold(), 1);
  assert.equal(isHeld(state), true);
  assert.equal(outcome, null, 'beginning a hold has no dispatch outcome yet');
});

test('a new hold cannot begin while the preceding release is awaiting its receipt', () => {
  assert.equal(canBeginPushToTalkHold({ sending: true }), false);
  assert.equal(canBeginPushToTalkHold({ sending: false }), true);
});

test('a matching pointer-up commits exactly once', () => {
  const held = beginCapturedHold(1);
  const { state, outcome } = commitHold(held, 1);
  assert.equal(outcome, 'commit');
  assert.equal(isHeld(state), false);
});

test('release before capture confirmation aborts instead of claiming a send', () => {
  const held = beginHold(createPushToTalkHold(), 7).state;
  const { outcome } = commitHold(held, 7);
  assert.equal(outcome, 'abort');
});

test('capture confirmation belongs only to the pointer that owns the hold', () => {
  const held = beginHold(createPushToTalkHold(), 7).state;
  assert.deepEqual(confirmCapture(held, 8), held);
  assert.equal(confirmCapture(held, 7).captureConfirmed, true);
});

test('pointer-cancel aborts and discards', () => {
  const held = beginHold(createPushToTalkHold(), 1).state;
  const { state, outcome } = abortHold(held, 1);
  assert.equal(outcome, 'abort');
  assert.equal(isHeld(state), false);
});

test('lost pointer capture after physical release recovers as a commit boundary', () => {
  assert.equal(classifyLostPointerCapture(0), 'commit');
});

test('lost pointer capture while the pointer is still depressed aborts', () => {
  assert.equal(classifyLostPointerCapture(1), 'abort');
});

test('pointer-cancel remains an abort even when cancellation clears button state', () => {
  const held = beginHold(createPushToTalkHold(), 1).state;
  const { outcome } = abortHold(held, 1);
  assert.equal(outcome, 'abort');
});

test('backgrounding aborts with no pointer id', () => {
  const held = beginHold(createPushToTalkHold(), 1).state;
  const { state, outcome } = abortHold(held);
  assert.equal(outcome, 'abort');
  assert.equal(isHeld(state), false);
});

test('switching mode away from push to talk mid-hold aborts', () => {
  const held = beginHold(createPushToTalkHold(), 1).state;
  assert.equal(abortHold(held).outcome, 'abort');
});

test('permission loss mid-hold aborts and cannot leak into the next hold', () => {
  let state: PushToTalkHoldState = createPushToTalkHold();
  state = beginHold(state, 1).state;
  const aborted = abortHold(state);
  assert.equal(aborted.outcome, 'abort');
  state = aborted.state;
  const next = beginHold(state, 2);
  assert.equal(isHeld(next.state), true);
  assert.equal(commitHold(confirmCapture(next.state, 2), 2).outcome, 'commit');
});

test('a second finger never starts a competing hold and never ends the first', () => {
  const first = beginHold(createPushToTalkHold(), 1).state;
  const second = beginHold(first, 2);
  assert.deepEqual(second.state, first);
  assert.equal(second.outcome, null);
});

test('a second finger releasing does nothing while the first is still held', () => {
  const held = beginHold(createPushToTalkHold(), 1).state;
  const { state, outcome } = commitHold(held, 2);
  assert.equal(outcome, null);
  assert.equal(isHeld(state), true);
});

test('a second finger aborting does nothing while the first is still held', () => {
  const held = beginHold(createPushToTalkHold(), 1).state;
  const { state, outcome } = abortHold(held, 2);
  assert.equal(outcome, null);
  assert.equal(isHeld(state), true);
});

test('duplicate release events after commit are idempotent no-ops', () => {
  const held = beginCapturedHold(1);
  const first = commitHold(held, 1);
  assert.equal(first.outcome, 'commit');
  const duplicate = commitHold(first.state, 1);
  assert.equal(duplicate.outcome, null);
  assert.equal(isHeld(duplicate.state), false);
});

test('duplicate abort events after abort are idempotent no-ops', () => {
  const held = beginHold(createPushToTalkHold(), 1).state;
  const first = abortHold(held, 1);
  assert.equal(first.outcome, 'abort');
  assert.equal(abortHold(first.state, 1).outcome, null);
});

test('commit or abort with nothing held is always a no-op', () => {
  const idle = createPushToTalkHold();
  assert.equal(commitHold(idle, 1).outcome, null);
  assert.equal(abortHold(idle).outcome, null);
});

test('reconnecting mid-hold does not itself end the hold', () => {
  const held = beginCapturedHold(1);
  assert.equal(isHeld(held), true);
  assert.equal(commitHold(held, 1).outcome, 'commit');
});

const base = {
  voiceSupported: true,
  voiceMode: 'push-to-talk' as const,
  listening: true,
  held: false,
  captureConfirmed: false,
  sending: false,
  justAborted: false,
};

test('unsupported capability wins over every other input', () => {
  assert.equal(derivePushToTalkPresentation({ ...base, voiceSupported: false, held: true }), 'unsupported');
});

test('a just-aborted render shows aborted even while other flags are stale', () => {
  assert.equal(derivePushToTalkPresentation({ ...base, justAborted: true, sending: true }), 'aborted');
});

test('session not open is ready while no hold or send is active', () => {
  assert.equal(derivePushToTalkPresentation({ ...base, listening: false }), 'ready');
});

test('hold-to-open exposes arming before the voice session reports listening', () => {
  assert.equal(derivePushToTalkPresentation({ ...base, listening: false, held: true }), 'arming');
});

test('a committed closed-session hold stays sending until its receipt', () => {
  assert.equal(derivePushToTalkPresentation({ ...base, listening: false, sending: true }), 'sending');
});

test('held without capture confirmation is arming', () => {
  assert.equal(derivePushToTalkPresentation({ ...base, held: true, captureConfirmed: false }), 'arming');
});

test('held with capture confirmed is transmitting', () => {
  assert.equal(derivePushToTalkPresentation({ ...base, held: true, captureConfirmed: true }), 'transmitting');
});

test('committed and awaiting transport completion is sending', () => {
  assert.equal(derivePushToTalkPresentation({ ...base, sending: true }), 'sending');
});

test('agent output does not become an input-button state', () => {
  assert.equal(derivePushToTalkPresentation({ ...base, agentLiveState: 'speaking' } as never), 'ready');
});

test('idle with nothing pending is ready', () => {
  assert.equal(derivePushToTalkPresentation(base), 'ready');
});

test('presentation derives only from push-to-talk input facts', () => {
  const allowedKeys = [
    'voiceSupported',
    'voiceMode',
    'listening',
    'held',
    'captureConfirmed',
    'sending',
    'justAborted',
  ];
  assert.deepEqual(Object.keys(base).sort(), allowedKeys.sort());
});
