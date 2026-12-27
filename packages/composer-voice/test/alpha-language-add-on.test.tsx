// fire tests: alpha's Voice page offers the language add-on to a person who left it out (AlphaVoice.tsx): one row, its
// languages, its download where its listener isn't here.
import assert from 'node:assert/strict';
import test from 'node:test';

import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import { LanguageAddOnRow } from '../src/AlphaVoice.tsx';
import type { VoiceBoxRow, VoiceBoxes } from '../src/VoiceBoxes.tsx';
import type { Download } from '@elmo/first-run/downloads';

const data = (on: boolean, installed: boolean): VoiceBoxes => ({
  pipeline: 'kitten_unified_pvad', ears: 'unified', voice: 'kitten', memoryGb: 16,
  languageAddOn: { codes: ['da', 'hi'], languages: ['Danish', 'Hindi'], box: 'whisper', on, installed, ticked: on },
  boxes: [{ id: 'whisper', kind: 'ears', label: 'whisper', tags: [], size: '868 MB', line: '', installed, locked: false, lockReason: null, setup: '', selected: false, select: 'x' } as VoiceBoxRow],
});

function render(boxes: VoiceBoxes, downloads: Download[] = [], fails = false) {
  const asked: string[] = [];
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(<LanguageAddOnRow data={boxes} onFetch={(id) => asked.push(`fetch ${id}`)} onCancel={(id) => asked.push(`cancel ${id}`)}
      downloads={downloads} downloadLine={() => 'Downloading'} onChanged={() => asked.push('read again')}
      turn={async (on) => { asked.push(`turn ${on}`); if (fails) throw new Error('It wasn’t saved.'); }} />);
  });
  const button = (name: string) => renderer.root.findAll((n) => n.type === 'button' && n.props.className.split(' ').includes(`fm-voice-box-${name}`))[0];
  const text = () => JSON.stringify(renderer.toJSON());
  return { button, text, asked };
}

test('left out: its languages and its download; a press adds them and fetches the listener', async () => {
  const view = render(data(false, false));
  assert.match(view.text(), /Language add-on.*Danish, Hindi.*Download · 868 MB/);
  assert.equal(view.button('pick')!.props['aria-pressed'], false);
  await act(async () => { await view.button('download')!.props.onClick(); });
  assert.deepEqual(view.asked, ['turn true', 'fetch whisper', 'read again']);
  assert.equal(view.button('pick')!.props['aria-pressed'], true);
});

test('its listener is here already (a Swedish machine): added at once, with nothing to download', async () => {
  const view = render(data(false, true));
  assert.equal(view.button('download'), undefined);
  await act(async () => { await view.button('pick')!.props.onClick(); });
  assert.deepEqual(view.asked, ['turn true', 'read again']);
});

test('on its way: the download rows’ own words and Cancel; a press on an added one takes it off', async () => {
  const view = render(data(true, false), [{ id: 'whisper', state: 'downloading', bytesDone: 1, bytesTotal: 2 } as Download]);
  assert.match(view.text(), /Downloading.*Cancel/);
  act(() => view.button('download')!.props.onClick());
  assert.deepEqual(view.asked, ['cancel whisper']);
  await act(async () => { await view.button('pick')!.props.onClick(); });
  assert.deepEqual(view.asked.slice(1), ['turn false', 'read again']);
});

test('a choice that wasn’t saved says so and changes nothing', async () => {
  const view = render(data(false, false), [], true);
  await act(async () => { await view.button('pick')!.props.onClick(); });
  assert.match(view.text(), /It wasn’t saved\./);
  assert.deepEqual(view.asked, ['turn true']);
  assert.equal(view.button('pick')!.props['aria-pressed'], false);
});

test('its download failed: its languages stay, and why stands under the row with Copy', () => {
  const failed = { id: 'whisper', state: 'failed', bytesDone: 0, bytesTotal: 2, error: 'Fire can’t reach the internet. Check your connection, then press Retry.', errorDetails: 'gaierror' } as Download;
  const view = render(data(true, false), [failed]);
  assert.match(view.text(), /Danish, Hindi.*Download · 868 MB.*Fire can’t reach the internet\. Check your connection, then press Download\..*Copy error/);
  assert.doesNotMatch(view.text(), /gaierror/);
  assert.equal(view.button('pick')!.findAll((n) => n.type === 'button').length, 1, 'Copy is no button in a button');
});
