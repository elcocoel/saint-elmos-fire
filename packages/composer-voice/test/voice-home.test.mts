// Companion tests: the dock shows the voice only in the pane it belongs to (packages/composer-voice/src/voice-home.ts).
import assert from 'node:assert/strict';
import test from 'node:test';

import { voiceIsElsewhere, withVoiceHome } from '../src/voice-home.ts';
import { INACTIVE_VOICE_ID_GATE_PORT, INACTIVE_VOICE_SIGNAL_PORT } from '../lift/src/lib/voice/voice-signal.ts';

const A = 'http://127.0.0.1/runtime-doors/chat-a';
const B = 'http://127.0.0.1/runtime-doors/chat-b';
const signal = { getSnapshot: () => ({ level: 0.8 }), subscribe: () => () => {} };
const gate = { getSnapshot: () => ({ active: true }), subscribe: () => () => {} };

function vm(over: Partial<{ isListening: boolean; speakTarget: string | null; selectedEndpoint: string }> = {}) {
  return {
    isListening: true,
    speakTarget: A,
    selectedEndpoint: A,
    voiceSignal: signal,
    voiceIdGate: gate,
    agentLiveState: 'speaking' as string | null,
    dictationPreview: 'the moon and' as string | null,
    micMuted: false,
    outputMuted: false,
    voiceMode: 'conversation',
    stopListening: () => {},
    ...over,
  };
}

test('voice here: the pane whose chat has the voice gets the view model as it is', () => {
  const here = vm();
  assert.equal(voiceIsElsewhere(here), false);
  assert.equal(withVoiceHome(here), here, 'the same object: nothing re-renders for it');
});

test('voice off: nothing to hide, the view model as it is', () => {
  const off = vm({ isListening: false, speakTarget: null, selectedEndpoint: B });
  assert.equal(voiceIsElsewhere(off), false);
  assert.equal(withVoiceHome(off), off);
});

test('voice still on the pane it began in: the clicked pane\'s dock shows no voice at all', () => {
  const clicked = vm({ selectedEndpoint: B });
  assert.equal(voiceIsElsewhere(clicked), true);
  const dock = withVoiceHome(clicked);
  assert.equal(dock.isListening, false, 'the orb is idle');
  assert.equal(dock.voiceSignal, INACTIVE_VOICE_SIGNAL_PORT, 'no wave follows the words said to the other pane');
  assert.equal(dock.voiceIdGate, INACTIVE_VOICE_ID_GATE_PORT);
  assert.equal(dock.agentLiveState, null, 'no "speaking" line, no quiet countdown');
  assert.equal(dock.dictationPreview, null);
  // Everything else is the window's, untouched: the mutes, the mode, the controls.
  assert.equal(dock.micMuted, clicked.micMuted);
  assert.equal(dock.voiceMode, 'conversation');
  assert.equal(dock.stopListening, clicked.stopListening);
  assert.equal(dock.speakTarget, A);
  assert.equal(clicked.isListening, true, 'the window\'s own view model is not changed');
});

test('the sentence lands and the voice moves: the clicked pane reacts as always', () => {
  // The switch: the old session ends (voice off for a moment), then the voice opens on the chat in front.
  const between = vm({ isListening: false, speakTarget: null, selectedEndpoint: B });
  assert.equal(withVoiceHome(between), between);
  const moved = vm({ speakTarget: B, selectedEndpoint: B });
  assert.equal(voiceIsElsewhere(moved), false);
  const dock = withVoiceHome(moved);
  assert.equal(dock.isListening, true);
  assert.equal(dock.voiceSignal, signal, 'the wave follows the voice again');
});
