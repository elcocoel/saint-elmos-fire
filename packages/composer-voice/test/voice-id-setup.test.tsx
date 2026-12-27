// Voice ID's setup on the page: the countdown is what the engine has heard, the recording proves itself with one more
// sentence, and Voice settings never say On with nothing recorded.
import assert from 'node:assert/strict';
import test from 'node:test';

import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import {
  createVoiceEnrollmentController,
  type VoiceEnrollmentSessionCallbacks,
} from '@/lib/voice/voice-enrollment-controller';
import type { VoiceIdStatus } from '@/lib/voice/audio-session';
import { decodeVoiceInboundEvent } from '@/shared/voice-web/voice-protocol';
import {
  CANDIDATE_V2_STATUS_BAR_COPY,
  resolveOperatingStatusCopy,
} from '@/components/status-bar/status-bar-module-contract';
import { VoiceSettingsSectionPresenter } from '@/components/settings/VoiceSettingsSection';

const STATUS: VoiceIdStatus = { enrolled: false, active: false, encoder: true, enrolling: false };

async function setup(status: VoiceIdStatus = STATUS) {
  const calls: string[] = [];
  let say!: VoiceEnrollmentSessionCallbacks['onVoiceId'];
  let second: () => void = () => {};
  const controller = createVoiceEnrollmentController({
    createSession(callbacks) {
      say = callbacks.onVoiceId;
      const note = (name: string) => () => { calls.push(name); };
      return {
        start: async () => say(status), stop: note('stop'), attachMic: note('mic on'), detachMic: note('mic off'),
        enrollStart: note('start'), enrollFinish: note('finish'), enrollCancel: note('cancel'), enrollClear: note('clear'),
      };
    },
    clock: { setInterval: (callback) => { second = callback; return 1; }, clearInterval: () => { second = () => {}; } },
  });
  await controller.open();
  const heard = (seconds: number) => say({
    ...status, enrolling: true, setup: 'record', asked: 15, heard: seconds,
  });
  return { controller, calls, say: (more: Partial<VoiceIdStatus>) => say({ ...status, ...more }), heard, second: () => second() };
}

test('the countdown is what the engine still has to hear: it waits when nobody speaks', async () => {
  const { controller, calls, heard, second } = await setup();
  controller.beginEnrollment();
  assert.equal(controller.getState().secondsRemaining, 15);
  for (let i = 0; i < 10; i += 1) second();
  assert.equal(controller.getState().secondsRemaining, 15, 'ten silent seconds count for nothing');
  heard(4);
  assert.equal(controller.getState().secondsRemaining, 11);
  for (let i = 0; i < 19; i += 1) second();
  assert.equal(controller.getState().phase, 'recording');
  heard(15);
  assert.equal(controller.getState().phase, 'saving');
  assert.deepEqual(calls, ['start', 'mic on', 'mic off', 'finish']);
});

test('twenty seconds without a voice end the recording: the engine says how little it heard', async () => {
  const { controller, calls, say, second } = await setup();
  controller.beginEnrollment();
  for (let i = 0; i < 20; i += 1) second();
  assert.deepEqual(calls.slice(-2), ['mic off', 'finish']);
  say({ error: 'Too short' });
  assert.equal(controller.getState().phase, 'error');
  assert.equal(controller.getState().error, 'Too short');
});

test('Voice ID is on only once one more sentence passed; with an old recording too', async () => {
  for (const enrolled of [false, true]) {
    const { controller, calls, say, heard } = await setup({ ...STATUS, enrolled });
    controller.beginEnrollment();
    heard(15);
    heard(15);
    assert.equal(controller.getState().phase, 'saving', 'a late word of the recording changes nothing');
    say({ enrolling: true, setup: 'prove' });
    assert.equal(controller.getState().phase, 'proving');
    assert.equal(calls.at(-1), 'mic on');
    say({ enrolled: true, setup: 'done' });
    assert.equal(controller.getState().phase, 'success');
    assert.equal(controller.getState().outcome, 'enrolled');
    assert.equal(calls.at(-1), 'stop');
  }
});

test('refused by its own gate: said so, and recorded again on the same session', async () => {
  const { controller, calls, say, heard } = await setup();
  controller.beginEnrollment();
  heard(15);
  say({ enrolling: true, setup: 'prove' });
  say({ setup: 'refused' });
  assert.equal(controller.getState().phase, 'unrecognised');
  assert.equal(calls.at(-1), 'mic off');
  controller.beginEnrollment();
  assert.equal(controller.getState().phase, 'recording');
  assert.equal(controller.getState().secondsRemaining, 15);
});

test('what went wrong with the session is said in two or three words', async (t) => {
  t.mock.method(console, 'warn', () => {});
  for (const [said, words] of [
    ['Microphone setup failed: Permission denied', 'Allow the microphone'],
    ['Microphone setup failed: Requested device not found', 'No microphone'],
    [null, 'Connection lost'],
  ] as const) {
    const controller = createVoiceEnrollmentController({
      createSession: (callbacks) => ({
        start: async () => { if (said) callbacks.onError(said); throw new Error('WebSocket error'); },
        stop() {}, attachMic() {}, detachMic() {}, enrollStart() {}, enrollFinish() {}, enrollCancel() {}, enrollClear() {},
      }),
    });
    await controller.open();
    assert.equal(controller.getState().error, words);
  }
});

test('leaving during the last sentence cancels it', async () => {
  const { controller, calls, say, heard } = await setup();
  controller.beginEnrollment();
  heard(15);
  say({ enrolling: true, setup: 'prove' });
  controller.close();
  assert.deepEqual(calls.slice(-2), ['cancel', 'stop']);
});

test('the wire carries where the setup is, and a refusal; a frame without them reads as before', () => {
  const frame = { event: 'voice_id', enrolled: true, active: true, strategy: 'faithful_pvad', encoder: true, enrolling: false };
  const plain = decodeVoiceInboundEvent(frame) as VoiceIdStatus;
  assert.equal(plain.setup, undefined);
  assert.equal(plain.unrecognised, false);
  const recording = decodeVoiceInboundEvent({ ...frame, enrolling: true, setup: 'record', asked: 15, heard: 3 }) as VoiceIdStatus;
  assert.deepEqual([recording.setup, recording.asked, recording.heard], ['record', 15, 3]);
  assert.equal((decodeVoiceInboundEvent({ ...frame, unrecognised: true }) as VoiceIdStatus).unrecognised, true);
});

test("the status line says Unknown voice, with Turn off ID; what matters more goes first", () => {
  const input = {
    isListening: true, voiceMode: 'conversation', agentLiveState: null, micMuted: false, dictationPreview: null,
    pushToTalkPresentation: 'ready', voiceIdentityActive: true, voiceIdentityRefused: true, floorActive: false, floorTargetLabel: null,
  } as const;
  const said = (more: object) => resolveOperatingStatusCopy(CANDIDATE_V2_STATUS_BAR_COPY, { ...input, ...more });
  const line = { announcement: "Unknown voice", instruction: '', action: 'Turn off ID' };
  assert.deepEqual(said({}), line);
  assert.deepEqual(said({ voiceMode: 'dictation' }), line);
  assert.deepEqual(said({ voiceMode: 'push-to-talk', isListening: false }), line);
  assert.equal(said({ voiceMode: 'push-to-talk', pushToTalkPresentation: 'transmitting' }).instruction, 'Release to send');
  assert.equal(said({ audioInterruptible: true }).action, 'Stop audio');
  assert.equal(said({ micMuted: true }).announcement, 'Mic muted');
  assert.equal(said({ isListening: false }).announcement, '');
  assert.notEqual(said({ voiceIdentityRefused: false }).action, 'Turn off ID');
});

for (const [name, status, text, pressed] of [
  ['nothing recorded', { enrolled: false, enabled: true, active: false }, 'Set up', false],
  ['recorded and on', { enrolled: true, enabled: true, active: true }, 'Manage', true],
  ['recorded and off', { enrolled: true, enabled: false, active: false }, 'Manage', false],
] as const) {
  test(`Voice settings, ${name}: the button says ${text}, and the switch agrees`, async () => {
    const answer = async () => ({ ...STATUS, ...status, threshold: 0.4 });
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(
        <VoiceSettingsSectionPresenter
          voiceEndpoint="http://engine"
          voiceSupported
          isListening={false}
          voiceMode="conversation"
          voiceIdStatus={null}
          onPrepareEnrollment={() => {}}
          binding={{
            catalog: { pipelines: [], error: null, loading: false, retry: () => {} },
            loadVoiceIdStatus: answer, setVoiceIdEnabled: answer, setVoiceIdThreshold: answer,
          } as unknown as Parameters<typeof VoiceSettingsSectionPresenter>[0]['binding']}
        />,
      );
    });
    const toggle = renderer.root.find((n) => n.type === 'button' && n.props.className === 'se-connector-toggle');
    assert.equal(toggle.props['aria-pressed'], pressed);
    assert.equal(toggle.findByType('span').children[0], pressed ? 'On' : 'Off');
    assert.ok(JSON.stringify(renderer.toJSON()).includes(`"${text}"`));
    await act(async () => renderer.unmount());
  });
}
