// Companion tests: voice per chat (packages/composer-voice/src/voice-per-chat.ts): grouping and
// the API client. The voice picker (ChatVoicePicker.tsx, VoiceSettingsAdvanced.tsx) replaced the card;
// its tests are in voice-picker.test.tsx.
import assert from 'node:assert/strict';
import test from 'node:test';

import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import {
  fetchChatVoice,
  fetchVoices,
  groupVoices,
  setChatVoice,
  useChatVoice,
  voiceGroupLabel,
  voicePreviewUrl,
  type Voice,
  type VoiceCatalog,
} from '../src/voice-per-chat.ts';

const v = (id: string, name: string, locale: string, language: string, gender: string, description = ''): Voice =>
  ({ id, name, description, language, locale, gender, default: id === 'af_heart' });
const CATALOG: VoiceCatalog = {
  default: 'af_heart',
  voices: [
    v('af_heart', 'Heart', 'en-US', 'English', 'female', 'warm'),
    v('am_adam', 'Adam', 'en-US', 'English', 'male'),
    v('bf_emma', 'Emma', 'en-GB', 'English', 'female'),
    v('ef_dora', 'Dora', 'es-ES', 'Spanish', 'female'),
  ],
};

function texts(node: TestRenderer.ReactTestInstance): string {
  return node.findAll((n) => typeof n.type === 'string').map((n) => n.children.filter((c) => typeof c === 'string').join('')).join(' ');
}

test('voices: grouped by language with English US and UK apart, in the server order', () => {
  assert.deepEqual(groupVoices(CATALOG.voices).map((g) => [g.label, g.voices.map((x) => x.id)]), [
    ['English (US)', ['af_heart', 'am_adam']],
    ['English (UK)', ['bf_emma']],
    ['Spanish', ['ef_dora']],
  ]);
  assert.equal(voiceGroupLabel({ language: 'Klingon', locale: 'tlh' }), 'Klingon');
  assert.equal(voicePreviewUrl('af_heart'), '/api/voices/af_heart/preview');
});

test('api: reads the catalogue and the chat, posts a choice or null, and surfaces a refusal', async () => {
  const calls: [string, RequestInit | undefined][] = [];
  const ok = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const fetcher = async (url: string, init?: RequestInit) => {
    calls.push([url, init]);
    if (url === '/api/voices') return ok(CATALOG);
    if (init?.method === 'POST') {
      const voice = JSON.parse(String(init.body)).voice;
      return ok({ ok: true, sessionId: 's1', voice, effective: voice ?? 'af_heart', default: 'af_heart' });
    }
    return ok({ sessionId: 's1', voice: null, effective: 'af_heart', default: 'af_heart' });
  };
  assert.equal((await fetchVoices(fetcher)).voices.length, 4);
  assert.equal((await fetchChatVoice('s1', fetcher)).effective, 'af_heart');
  assert.equal((await setChatVoice('s1', 'bf_emma', fetcher)).effective, 'bf_emma');
  assert.equal((await setChatVoice('s1', null, fetcher)).voice, null);
  assert.deepEqual(JSON.parse(String(calls.at(-1)![1]?.body)), { voice: null });
  const refusing = async () => ok({ ok: false, error: "'xx' is not a voice." }, 400);
  await assert.rejects(setChatVoice('s1', 'xx', refusing), /not a voice/);
});

test('api: a chosen pipeline rides as ?pipeline=, so the Chatterbox box answers with its own voices; none adds nothing', async () => {
  const urls: string[] = [];
  const fetcher = async (url: string, init?: RequestInit) => {
    urls.push(`${init?.method ?? 'GET'} ${url}`);
    return new Response(JSON.stringify({ ok: true, default: 'chatterbox:en-ada', voices: [], sessionId: 's 1', voice: null, effective: 'chatterbox:en-ada' }),
      { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  await fetchVoices(fetcher, 'chatterbox_parakeet_pvad');
  await fetchChatVoice('s 1', fetcher, 'chatterbox_parakeet_pvad');
  await setChatVoice('s 1', 'chatterbox:en-ben', fetcher, 'chatterbox_parakeet_pvad');
  await fetchVoices(fetcher, null);
  await fetchChatVoice('s 1', fetcher);
  assert.deepEqual(urls, [
    'GET /api/voices?pipeline=chatterbox_parakeet_pvad',
    'GET /api/chats/s%201/voice?pipeline=chatterbox_parakeet_pvad',
    'POST /api/chats/s%201/voice?pipeline=chatterbox_parakeet_pvad',
    'GET /api/voices',
    'GET /api/chats/s%201/voice',
  ]);
  assert.equal(voicePreviewUrl('chatterbox:en-ben'), '/api/voices/chatterbox%3Aen-ben/preview');
});

test('hook: the card reads the voices again each time it opens, so a voice added or removed since shows without a reload', async () => {
  // The voices on this machine change while the page is open (voices added or removed).
  let served = [v('chatterbox:A', 'A', 'en', 'English', '')];
  const urls: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string) => {
    urls.push(String(url));
    const body = String(url).startsWith('/api/voices')
      ? { default: 'chatterbox:A', voices: served }
      : { sessionId: 's1', voice: null, effective: 'chatterbox:A', default: 'chatterbox:A' };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  const listed: string[][] = [];
  function Probe({ open }: { open: boolean }) {
    const state = useChatVoice('s1', 'chatterbox_parakeet_pvad', open);
    listed.push((state.catalog?.voices ?? []).map((x) => x.id));
    return null;
  }
  const settle = () => act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  try {
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(<Probe open />);
    });
    await settle();
    assert.deepEqual(listed.at(-1), ['chatterbox:A']);
    await act(async () => renderer.update(<Probe open={false} />));
    served = [...served, v('chatterbox:B', 'B', 'en', 'English', '')];
    await act(async () => renderer.update(<Probe open />));
    await settle();
    assert.deepEqual(listed.at(-1), ['chatterbox:A', 'chatterbox:B']);
    assert.equal(urls.filter((url) => url.startsWith('/api/voices')).length, 2);
    await act(async () => renderer.unmount());
  } finally {
    globalThis.fetch = original;
  }
});
