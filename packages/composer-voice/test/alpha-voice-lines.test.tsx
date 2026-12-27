// fire tests: alpha's Voice page draws Light and Better with setup's own card (AlphaVoice.tsx, @elmo/first-run/ChoiceCard):
// whatever there is to say about a voice is inside its card, and no button stands in a button.
import assert from 'node:assert/strict';
import test from 'node:test';

import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import { AlphaVoice } from '../src/AlphaVoice.tsx';
import type { VoiceBoxRow, VoiceBoxes } from '../src/VoiceBoxes.tsx';
import type { Download } from '@elmo/first-run/downloads';
import { ChoiceCard } from '@elmo/first-run/ChoiceCard';
import { VOICE_COPY } from '@elmo/first-run/plain-voice';

const NOTE = 'Chatterbox uses 5-6 GB of memory while it speaks. This computer has 8 GB in all.';
const row = (id: string, kind: string, extra: Partial<VoiceBoxRow> = {}): VoiceBoxRow => ({
  id, kind, label: id, tags: [], size: '3.1 GB', line: '', installed: true, locked: false, lockReason: null,
  setup: '', selected: false, select: `${id}_box`, ...extra,
});
const data = (better: Partial<VoiceBoxRow> = {}): VoiceBoxes => ({
  pipeline: 'kitten_unified_pvad', ears: 'unified', voice: 'kitten', memoryGb: 8, edition: 'alpha',
  boxes: [row('kitten', 'voice', { selected: true }), row('chatterbox', 'voice', { installed: false, memoryNote: NOTE, ...better })],
});
const CHOICES = [{ id: 'light', label: 'Light', preset: 'light', voice: 'kitten' }, { id: 'better', label: 'Better', preset: 'better', voice: 'chatterbox' }];
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });

async function render(boxes: VoiceBoxes, downloads: Download[] = [], runs: 'well' | 'slowly' | 'no' = 'slowly') {
  const asked: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = ((url: string) => (String(url).includes('chooser')
    ? Promise.resolve(json({ choice: { peakGb: String(url).includes('voice=light') ? 2.9 : 7.5 },
      voiceChoices: [{ id: 'light', canRun: true }, { id: 'better', runs, canRun: runs !== 'no' }] })) : new Promise(() => {}))) as typeof fetch;
  let renderer!: TestRenderer.ReactTestRenderer;
  try {
    await act(async () => {
      renderer = TestRenderer.create(<AlphaVoice data={boxes} choices={CHOICES} sessionId={null} pending={false} onPick={(id) => asked.push(`pick ${id}`)}
        downloads={downloads} onDownload={(id) => asked.push(`fetch ${id}`)} onCancel={(id) => asked.push(`cancel ${id}`)} downloadLine={() => 'Downloading, 1 of 3100 MB (0%)'} />);
      await new Promise((done) => { setTimeout(done, 5); });
    });
  } finally { globalThis.fetch = realFetch; }
  const text = (n: TestRenderer.ReactTestInstance): string => n.children.map((c) => (typeof c === 'string' ? c : text(c))).join('|');
  const cards = renderer.root.findAllByType(ChoiceCard);
  const buttons = (card: TestRenderer.ReactTestInstance) => card.findAll((n) => n.type === 'button');
  return { renderer, asked, cards, buttons, said: cards.map((card) => text(card).replace(/\|+/g, '|').replace(/^\||\|$/g, '')) };
}

test('each card has its name, its memory, and its state or its download; the memory note is in Better’s own card', async () => {
  const view = await render(data());
  assert.deepEqual(view.said, ['Light|2.9 GB RAM|Installed', `Better|7.5 GB RAM|${VOICE_COPY.slow}|Download · 3.1 GB`]);
  assert.equal(view.renderer.root.findAll((n) => typeof n.type === 'string' && n.children.includes(NOTE)).length, 0, 'the engine’s whole sentence is for the full list');
  assert.deepEqual(view.cards.map((card) => view.buttons(card)[0]!.props['aria-checked']), [true, false]);
});

test('a machine with memory to spare has no note, and a running download has its progress and Cancel', async () => {
  assert.doesNotMatch((await render(data(), [], 'well')).said[1]!, /slower/, 'the engine’s rating decides, not its memory note');
  assert.match((await render(data({ memoryNote: null }))).said[1]!, /slower/, '12 to 14 GB: rated slowly, and without that note');
  const going = await render(data(), [{ id: 'chatterbox', state: 'downloading', bytesDone: 1, bytesTotal: 2 }]);
  assert.match(going.said[1]!, /Downloading, 1 of 3100 MB \(0%\)\|Cancel$/);
  act(() => going.buttons(going.cards[1]!)[1]!.props.onClick());
  assert.deepEqual(going.asked, ['cancel chatterbox']);
});

test('a failed download says why in the card, with Copy, and no button stands in a button', async () => {
  const view = await render(data(), [{ id: 'chatterbox', state: 'failed', bytesDone: 0, bytesTotal: 2,
    error: 'Fire can’t reach the internet. Check your connection, then press Retry.', errorDetails: 'gaierror', errorShort: 'No internet. Check your connection.' }]);
  assert.match(view.said[1]!, /RAM\|No internet\. Check your connection\.\|Download · 3\.1 GB$/);
  const buttons = view.buttons(view.cards[1]!);
  assert.deepEqual(buttons.map((b) => b.props['aria-label'] ?? b.children.join('')), ['Better, 7.5 GB RAM', 'Copy error', 'Download · 3.1 GB']);
  for (const button of buttons) assert.equal(button.findAll((n) => n.type === 'button').length, 1);
  const copied: string[] = [];
  Object.defineProperty(globalThis.navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => { copied.push(text); } } });
  await act(async () => { buttons[1]!.props.onClick(); });
  assert.deepEqual(copied, ['Fire can’t reach the internet. Check your connection, then press Download.\n\ngaierror'], 'Copy takes the whole sentence');
});

test('where setup greys Better out, Voice settings does too, in setup’s words: it can’t be picked, and still be downloaded', async () => {
  const idle = await render(data(), [], 'no');
  assert.equal(idle.said[1], `Better|7.5 GB RAM|${VOICE_COPY.cantRun}|Download · 3.1 GB`);
  const [pick, download] = idle.buttons(idle.cards[1]!);
  assert.equal(pick!.props.disabled, true);
  assert.ok(!download!.props.disabled);
  act(() => download!.props.onClick());
  assert.deepEqual(idle.asked, ['fetch chatterbox']);
  const going = await render(data(), [{ id: 'chatterbox', state: 'downloading', bytesDone: 1, bytesTotal: 2 }], 'no');
  assert.equal(going.said[1], 'Better|7.5 GB RAM|Downloading, 1 of 3100 MB (0%)|Cancel');
  const here = await render(data({ installed: true, memoryNote: null }), [], 'no');
  assert.equal(here.said[1], 'Better|7.5 GB RAM|Installed');
  assert.ok(!here.buttons(here.cards[1]!)[0]!.props.disabled);
});
