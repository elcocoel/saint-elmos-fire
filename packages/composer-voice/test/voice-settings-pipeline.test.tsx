// fire tests: Voice settings shows Fire's "Speech pipeline" card again, as before the voice
// picker. The "Advanced" fold the picker had put it under was too hard to find, so no voice box could be chosen.
// Then the voice boxes list (VoiceBoxes.tsx) took the card's place, open as well.
import assert from 'node:assert/strict';
import test from 'node:test';

import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import { VoiceSettingsSectionPresenter } from '@/components/settings/VoiceSettingsSection';

const BOXES = [
  { id: 'nemotron_pvad_candidate', label: 'Nemotron + Faithful pVAD', description: 'Nemotron with pVAD' },
  { id: 'parakeet_unified_pvad', label: 'Parakeet (newest) + pVAD', description: 'Parakeet Unified EN 0.6B' },
  { id: 'chatterbox_parakeet_pvad', label: 'Parakeet (newest) + Chatterbox', description: 'Chatterbox voice' },
];

function texts(node: TestRenderer.ReactTestInstance): string {
  return node.findAll((n) => typeof n.type === 'string').map((n) => n.children.filter((c) => typeof c === 'string').join(''))
    .join(' ').replace(/\s+/g, ' ').trim();
}

test("Voice settings draws Fire's Speech pipeline card: every box, the chosen one pressed, a click chooses", async () => {
  const chosen: string[] = [];
  const binding = {
    catalog: { pipelines: BOXES, error: null, loading: false, retry: () => {} },
    loadVoiceIdStatus: async () => ({ active: false, enabled: false, threshold: 0.4 }),
    setVoiceIdEnabled: async () => ({ active: false, enabled: false, threshold: 0.4 }),
    setVoiceIdThreshold: async () => ({ active: false, enabled: false, threshold: 0.4 }),
  } as unknown as Parameters<typeof VoiceSettingsSectionPresenter>[0]['binding'];
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(
      <VoiceSettingsSectionPresenter
        voiceEndpoint={null}
        voiceSupported
        isListening={false}
        voiceMode="conversation"
        speechPipeline="chatterbox_parakeet_pvad"
        onSpeechPipelineChange={(id) => chosen.push(id)}
        voiceIdStatus={null}
        onPrepareEnrollment={() => {}}
        binding={binding}
      />,
    );
  });
  const card = renderer.root.find((n) => typeof n.type === 'string' && String(n.props.className ?? '').includes('settings-card')
    && texts(n).startsWith('Speech pipeline'));
  const boxes = card.findAll((n) => n.type === 'button' && n.props['aria-pressed'] !== undefined);
  assert.deepEqual(boxes.map((b) => [texts(b).split(' ').slice(0, 3).join(' '), b.props['aria-pressed']]), [
    ['Nemotron + Faithful', false],
    ['Parakeet (newest) +', false],
    ['Parakeet (newest) +', true],
  ]);
  act(() => boxes[1]!.props.onClick());
  assert.deepEqual(chosen, ['parakeet_unified_pvad']);
  await act(async () => renderer.unmount());
});

