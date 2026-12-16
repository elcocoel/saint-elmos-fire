// fire tests: "Add a voice" in Voice settings (packages/composer-voice/src/OwnVoices.tsx).
import { fakeViewFeed } from '../../ui/test/view-feed.fixture';
import assert from 'node:assert/strict';
import test from 'node:test';

import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import { speaksOwn } from '../src/AlphaVoice.tsx';
import { OWN_VOICES_COPY, OwnVoices, suggestedName } from '../src/OwnVoices.tsx';
import type { VoiceBoxes } from '../src/VoiceBoxes.tsx';
import { useChatSpeech, type SpeechLanguage } from '../src/voice-per-chat.ts';

const LANGUAGES = [
  { code: 'en', native: 'English', engines: ['chatterbox'], voices: 2 },
  { code: 'de', native: 'Deutsch', engines: ['chatterbox'], voices: 1 },
] as unknown as SpeechLanguage[];

type Root = TestRenderer.ReactTestInstance;
const words = (node: Root): string => node.findAll((n) => typeof n.type === 'string')
  .map((n) => n.children.filter((c) => typeof c === 'string').join('')).join(' ').replace(/\s+/g, ' ').trim();
const button = (root: Root, name: string) => root.find((n) => n.type === 'button' && words(n) === name);
const buttons = (root: Root) => root.findAll((n) => n.type === 'button').map(words);

async function mounted(answer: (url: string) => [number, unknown], shows = true) {
  const asked: { url: string; init?: RequestInit }[] = [];
  let added = 0;
  const fetcher = (async (url: string, init?: RequestInit) => {
    asked.push({ url: String(url), init });
    const [status, body] = init?.method === 'POST' ? answer(String(url)) : [200, { ok: true, folder: '/x/voices', shows }];
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(
      <OwnVoices languages={LANGUAGES} language="de" onAdded={() => { added += 1; }} fetcher={fetcher} />);
  });
  const root = renderer.root;
  const choose = (file: File) => act(async () => {
    root.find((n) => n.type === 'input' && n.props.type === 'file').props.onChange({ currentTarget: { files: [file], value: 'x' } });
  });
  const send = () => act(async () => { root.findByType('form').props.onSubmit({ preventDefault() {} }); });
  return { root, asked, choose, send, added: () => added };
}

const FILE = new File(['sound'], 'Evening talk.mp3');

test('a chosen file suggests its own name', () => {
  assert.equal(suggestedName('Evening talk.mp3'), 'Evening talk');
  assert.equal(suggestedName('a.b.wav'), 'a.b');
  assert.equal(suggestedName(`${'x'.repeat(80)}.wav`).length, 60);
});

test('add a voice: file, name and language go to the engine as they are, and the list is read again', async () => {
  const view = await mounted(() => [200, { ok: true, id: 'chatterbox:evening', name: 'Evening', language: 'de' }]);
  assert.deepEqual(buttons(view.root), ['Add a voice', 'Show in folder']);
  await view.choose(FILE);
  const name = view.root.find((n) => n.type === 'input' && n.props.type === 'text');
  assert.equal(name.props.value, 'Evening talk');
  assert.match(words(view.root), /Deutsch/); // the language Voice settings is on
  act(() => name.props.onChange({ currentTarget: { value: ' Evening ' } }));
  await view.send();
  const post = view.asked.find((a) => a.init?.method === 'POST')!;
  assert.equal(post.url, '/api/own-voices?name=Evening&language=de');
  assert.equal(post.init!.body, FILE);
  assert.equal(view.added(), 1);
  assert.match(words(view.root), /Added Evening · Deutsch$/);
});

test('a refusal is said in the engine\'s words and keeps what was filled in; Cancel sends nothing more', async () => {
  const view = await mounted(() => [409, { ok: false, error: 'There is already a voice named Evening talk.' }]);
  await view.choose(FILE);
  await view.send();
  assert.equal(words(view.root.find((n) => n.props.role === 'alert')), 'There is already a voice named Evening talk.');
  assert.equal(view.root.find((n) => n.type === 'input' && n.props.type === 'text').props.value, 'Evening talk');
  assert.equal(view.added(), 0);
  const asked = view.asked.length;
  act(() => button(view.root, OWN_VOICES_COPY.cancel).props.onClick());
  assert.deepEqual(buttons(view.root), ['Add a voice', 'Show in folder']);
  assert.equal(view.asked.length, asked);
});

test('a name is needed, and a window away from the machine has no "Show in folder"', async () => {
  const view = await mounted(() => [200, {}], false);
  assert.deepEqual(buttons(view.root), ['Add a voice']);
  await view.choose(new File(['x'], '.wav'));
  assert.equal(button(view.root, OWN_VOICES_COPY.save).props.disabled, true);
  await view.send();
  assert.equal(view.asked.filter((a) => a.init?.method === 'POST').length, 0);
});

test('the buttons are there while Better is chosen and on this machine', () => {
  const data = (voice: string, installed: boolean) => ({ voice, boxes: [{ id: 'chatterbox', installed }] }) as unknown as VoiceBoxes;
  assert.equal(speaksOwn(data('chatterbox', true)), true);
  assert.equal(speaksOwn(data('chatterbox', false)), false);
  assert.equal(speaksOwn(data('kitten', true)), false);
});

test('an open voice list reads again when the voices folder changes, a closed one does not', async () => {
  const scope = globalThis as unknown as Record<string, unknown>;
  const before = { fetch: scope.fetch, window: scope.window };
  scope.window = scope;
  const feed = fakeViewFeed(scope);
  let asked = 0;
  scope.fetch = async () => { asked += 1; return new Response(JSON.stringify({ languages: [], voices: [] }), { status: 200 }); };
  function Probe({ open }: { open: boolean }) { useChatSpeech('s1', null, open); return null; }
  let renderer!: TestRenderer.ReactTestRenderer;
  try {
    await act(async () => { renderer = TestRenderer.create(<Probe open />); });
    const first = asked;
    await act(async () => { feed.emit('voices'); });
    assert.equal(asked, first + 1);
    await act(async () => { renderer.update(<Probe open={false} />); });
    const closed = asked;
    await act(async () => { feed.emit('voices'); });
    assert.equal(asked, closed);
    await act(async () => renderer.unmount());
  } finally {
    scope.fetch = before.fetch;
    scope.window = before.window;
  }
});
