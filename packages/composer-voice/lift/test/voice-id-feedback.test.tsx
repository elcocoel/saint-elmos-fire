import assert from 'node:assert/strict';
import test from 'node:test';

import React from 'react';
import TestRenderer from 'react-test-renderer';

import { VoiceSignalIndicator } from '../src/shared/control-dock-widgets/VoiceSignalIndicator.tsx';

const BASE_SIGNAL = {
  active: true,
  speaking: true,
  level: 0.5,
  body: 0.4,
  presence: 0.3,
  transient: 0.2,
  trail: [0, 0.2, 0.5],
  form: 'flow' as const,
};

function renderVoiceId(voiceId?: {
  active: boolean;
  strategy: string | null;
  similarity: number | null;
  threshold: number | null;
  accepted: boolean;
}) {
  return TestRenderer.create(
    <VoiceSignalIndicator {...BASE_SIGNAL} voiceId={voiceId} />,
  );
}

function indicator(renderer: TestRenderer.ReactTestRenderer) {
  return renderer.root.find(
    (node) => node.props['data-voice-id-indicator'] === 'true',
  );
}

function signalRoot(renderer: TestRenderer.ReactTestRenderer) {
  return renderer.root.find(
    (node) => node.props['data-voice-signal'] === 'flow',
  );
}

test('Voice ID off renders the exact incumbent voice-line tree', () => {
  const incumbent = TestRenderer.create(<VoiceSignalIndicator {...BASE_SIGNAL} />);
  const inactive = renderVoiceId({
    active: false,
    strategy: 'faithful_pvad',
    similarity: 0.62,
    threshold: 0.4,
    accepted: true,
  });

  assert.deepEqual(inactive.toJSON(), incumbent.toJSON());
});

test('active Voice ID with no cosine shows protected state and no zeroed gauge', () => {
  const renderer = renderVoiceId({
    active: true,
    strategy: 'voice_id',
    similarity: null,
    threshold: 0.4,
    accepted: false,
  });

  const id = indicator(renderer);
  assert.equal(id.props['data-reading'], 'none');
  assert.equal(id.findAll((node) => node.props['data-voice-id-gauge'] === 'true').length, 0);
  assert.equal(signalRoot(renderer).props['data-voice-id-verdict'], 'protected');
});

test('a marginal rejection nearly fills the approach lane without claiming admission', () => {
  const renderer = renderVoiceId({
    active: true,
    strategy: 'faithful_pvad',
    similarity: 0.39,
    threshold: 0.4,
    accepted: false,
  });
  const id = indicator(renderer);

  assert.equal(signalRoot(renderer).props['data-voice-id-verdict'], 'rejecting');
  assert.equal(id.props['data-reading'], 'below');
  assert.ok(id.props.style['--voice-id-approach'] >= 0.97);
  assert.equal(id.props.style['--voice-id-headroom'], 0);
});

test('accepted readings use the engine verdict and reserve scale for measured headroom', () => {
  const passing = indicator(renderVoiceId({
    active: true,
    strategy: 'faithful_pvad',
    similarity: 0.44,
    threshold: 0.4,
    accepted: true,
  }));
  const strong = indicator(renderVoiceId({
    active: true,
    strategy: 'faithful_pvad',
    similarity: 0.62,
    threshold: 0.4,
    accepted: true,
  }));

  assert.equal(passing.props['data-reading'], 'above');
  assert.equal(passing.props.style['--voice-id-approach'], 1);
  assert.ok(passing.props.style['--voice-id-headroom'] >= 0.15);
  assert.ok(passing.props.style['--voice-id-headroom'] <= 0.17);
  assert.ok(strong.props.style['--voice-id-headroom'] >= 0.87);
  assert.ok(strong.props.style['--voice-id-headroom'] <= 0.89);
});
