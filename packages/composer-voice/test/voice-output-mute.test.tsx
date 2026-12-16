// Companion tests: the button for Fire's own output mute (packages/composer-voice/src/VoiceOutputMute.tsx).
import assert from 'node:assert/strict';
import test from 'node:test';

import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import { VoiceOutputMuteButton, voiceOutputMuteCopy } from '../src/VoiceOutputMute.tsx';

function render(props: { outputMuted: boolean; listening: boolean; onToggle: () => void }) {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(<VoiceOutputMuteButton {...props} />);
  });
  return renderer.root.findByType('button');
}

test('mute: Fire ID control shape; a tap calls Fire toggleOutputMuted and nothing else', () => {
  let toggles = 0;
  const button = render({ outputMuted: false, listening: true, onToggle: () => toggles++ });
  assert.match(String(button.props.className), /se-voice-id-dock-toggle/);
  assert.equal(button.props['aria-pressed'], false);
  assert.equal(button.props.disabled, false);
  act(() => button.props.onClick());
  assert.equal(toggles, 1);
});

test('mute: muted reads as pressed with the slashed speaker; off while voice is off', () => {
  const muted = render({ outputMuted: true, listening: true, onToggle: () => {} });
  assert.equal(muted.props['aria-pressed'], true);
  assert.equal(muted.props['aria-label'], 'Unmute the spoken reply');
  const idle = render({ outputMuted: true, listening: false, onToggle: () => {} });
  assert.equal(idle.props.disabled, true);
  assert.equal(idle.props['aria-pressed'], false, 'Fire resets the mute when listening stops');
  assert.match(voiceOutputMuteCopy(false, true).title, /Listening carries on/);
});
