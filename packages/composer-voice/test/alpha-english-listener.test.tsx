// fire tests: alpha's Voice page offers Parakeet as the English listener (packages/composer-voice/src/AlphaVoice.tsx):
// Standard or Parakeet, Parakeet's download where it isn't here yet, and nothing where this machine can't run it.
import assert from 'node:assert/strict';
import test from 'node:test';

import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import { ALPHA_VOICE_COPY, EnglishListener } from '../src/AlphaVoice.tsx';
import type { VoiceBoxRow, VoiceBoxes } from '../src/VoiceBoxes.tsx';
import type { Download } from '@elmo/first-run/downloads';
import { FailedLine } from '@elmo/first-run/FailedLine';

const row = (id: string, kind: string, extra: Partial<VoiceBoxRow> = {}): VoiceBoxRow => ({
  id, kind, label: id, tags: [], size: '1 GB', line: '', installed: true, locked: false, lockReason: null,
  setup: './setup.sh', selected: false, select: `${id}_box`, ...extra,
});
const data = (ears: string, parakeet: Partial<VoiceBoxRow> = {}, standard: Partial<VoiceBoxRow> = {}): VoiceBoxes => ({
  pipeline: `chatterbox_${ears}_pvad`, ears, voice: 'chatterbox', memoryGb: 16,
  boxes: [
    row('unified', 'ears', { select: 'chatterbox_unified_pvad', selected: ears === 'unified', ...standard }),
    row('whisper', 'ears', { select: 'chatterbox_whisper_pvad' }),
    row('parakeet', 'ears', { select: 'chatterbox_parakeet_pvad', selected: ears === 'parakeet', size: '2.5 GB', ...parakeet }),
    row('chatterbox', 'voice', { selected: true, select: `chatterbox_${ears}_pvad` }),
  ],
});

function render(boxes: VoiceBoxes, downloads: Download[] = []) {
  const picked: string[] = [];
  const asked: string[] = [];
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(
      <EnglishListener data={boxes} pending={false} onPick={(p) => picked.push(p)} onFetch={(id) => asked.push(`fetch ${id}`)}
        onCancel={(id) => asked.push(`cancel ${id}`)} downloads={downloads} downloadLine={() => 'Downloading'} />,
    );
  });
  const rows = () => renderer.root.findAll((n) => n.type === 'button' && n.props.className === 'fm-voice-box-pick');
  const actions = () => renderer.root.findAll((n) => n.type === 'button' && n.props.className === 'fm-overlay-control fm-voice-box-download');
  const text = (n: TestRenderer.ReactTestInstance) => n.findAll((c) => typeof c.type === 'string')
    .flatMap((c) => c.children.filter((x) => typeof x === 'string')).join(' ');
  // Parakeet's line sits under the choice, the row described by it.
  const line = () => renderer.root.find((n) => n.type === 'p' && n.props.id === rows()[1]!.props['aria-describedby']);
  return { renderer, rows, actions, text, line, picked, asked };
}

test('Standard is chosen on the standard ears, and Parakeet is picked with the voice kept', () => {
  const view = render(data('unified'));
  assert.equal(view.text(view.renderer.root).startsWith(ALPHA_VOICE_COPY.listener), true);
  assert.deepEqual(view.rows().map((r) => r.props['aria-pressed']), [true, false]);
  assert.match(view.text(view.line()), /English only\. Other languages keep Standard\./);
  act(() => view.rows()[1]!.props.onClick());
  assert.deepEqual(view.picked, ['chatterbox_parakeet_pvad']);
  assert.equal(view.actions().length, 0);
});

test('on Parakeet, Parakeet is chosen and Standard goes back to the standard ears', () => {
  const view = render(data('parakeet'));
  assert.deepEqual(view.rows().map((r) => r.props['aria-pressed']), [false, true]);
  act(() => view.rows()[0]!.props.onClick());
  assert.deepEqual(view.picked, ['chatterbox_unified_pvad']);
});

test('Parakeet not here yet: its row and its button download it, and a running download cancels', () => {
  const view = render(data('unified', { installed: false }));
  assert.equal(view.text(view.actions()[0]!), ALPHA_VOICE_COPY.download('2.5 GB'));
  act(() => view.rows()[1]!.props.onClick());
  act(() => view.actions()[0]!.props.onClick());
  assert.deepEqual(view.asked, ['fetch parakeet', 'fetch parakeet']);
  assert.deepEqual(view.picked, []);
  const going = render(data('unified', { installed: false }), [{ id: 'parakeet', state: 'downloading' } as unknown as Download]);
  assert.equal(going.text(going.actions()[0]!), 'Cancel');
  assert.match(going.text(going.line()), /Downloading/);
  assert.equal(going.line().props['aria-live'], 'polite');
  act(() => going.actions()[0]!.props.onClick());
  assert.deepEqual(going.asked, ['cancel parakeet']);
});

test('a listener’s download that failed says why in short under the choice, with Copy, until it runs again', async () => {
  const failed = { id: 'parakeet', state: 'failed', bytesDone: 0, bytesTotal: 2, error: 'Fire can’t reach the internet. Check your connection, then press Retry.',
    errorDetails: 'gaierror', errorShort: 'No internet. Check your connection.' } as unknown as Download;
  const view = render(data('unified', { installed: false }), [failed]);
  assert.equal(view.text(view.actions()[0]!), ALPHA_VOICE_COPY.download('2.5 GB'));
  assert.doesNotMatch(view.text(view.renderer.root), /English only/);
  assert.match(view.text(view.renderer.root), /No internet\. Check your connection\./);
  assert.equal(view.renderer.root.findByType(FailedLine).props.id, view.rows()[1]!.props['aria-describedby'], 'the row is described by it');
  const copied: string[] = [];
  Object.defineProperty(globalThis.navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => { copied.push(text); } } });
  await act(async () => { view.renderer.root.find((n) => n.type === 'button' && n.props['aria-label'] === 'Copy error').props.onClick(); });
  assert.deepEqual(copied, ['Fire can’t reach the internet. Check your connection, then press Download.\n\ngaierror']);
  const standard = render(data('unified', {}, { installed: false }), [{ ...failed, id: 'unified' }]);
  assert.match(standard.text(standard.renderer.root), /No internet/);
  const again = render(data('unified', { installed: false }), [{ ...failed, state: 'downloading' }]);
  assert.doesNotMatch(again.text(again.renderer.root), /No internet/);
});

test('Standard not here yet: it is never shown as chosen, and its row and its button download it', () => {
  const missing = { installed: false, size: '939 MB' };
  const view = render(data('unified', { installed: false }, missing));
  assert.deepEqual(view.rows().map((r) => r.props['aria-pressed']), [false, false]);
  assert.deepEqual(view.actions().map((a) => view.text(a)), [ALPHA_VOICE_COPY.download('939 MB'), ALPHA_VOICE_COPY.download('2.5 GB')]);
  act(() => view.rows()[0]!.props.onClick());
  act(() => view.actions()[0]!.props.onClick());
  assert.deepEqual([view.asked, view.picked], [['fetch unified', 'fetch unified'], []]);
  const going = render(data('unified', { installed: false }, missing), [{ id: 'unified', state: 'downloading' } as unknown as Download]);
  assert.equal(going.text(going.actions()[0]!), 'Cancel');
  assert.match(going.text(going.line()), /Downloading/);
  act(() => going.actions()[0]!.props.onClick());
  assert.deepEqual(going.asked, ['cancel unified']);
});

test('a machine that can’t run Parakeet, or has no Parakeet box, shows no English listener', () => {
  assert.equal(render(data('unified', { locked: true, lockReason: 'No.' })).renderer.toJSON(), null);
  const without = data('unified');
  assert.equal(render({ ...without, boxes: without.boxes.filter((b) => b.id !== 'parakeet') }).renderer.toJSON(), null);
});
