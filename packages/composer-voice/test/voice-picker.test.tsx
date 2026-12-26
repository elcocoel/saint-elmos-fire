// fire tests: the voice picker (packages/composer-voice/src/ChatVoicePicker.tsx, voice-per-chat.ts).
// Voice settings' voice box card: voice-settings-pipeline.test.tsx.
import assert from 'node:assert/strict';
import test from 'node:test';

import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import {
  chipLabel,
  fetchChatSpeech,
  setChatSpeech,
  speechFor,
  useChatSpeech,
  voicePreviewUrl,
  voicesFor,
  type ChatSpeech,
  type SpeechChange,
  type SpeechScope,
  type SpeechVoice,
} from '../src/voice-per-chat.ts';
import { VOICE_PICKER_COPY, VoicePickerPanel, placeChip, waitingLine } from '../src/ChatVoicePicker.tsx';

const ADA = 'chatterbox:en-ada';
const voice = (id: string, name: string, lang: string, engine: string, extra: Partial<SpeechVoice> = {}): SpeechVoice => ({
  id, name, description: '', language: '', locale: lang, gender: '', default: false, lang, engine, ...extra,
});
const SPEECH: ChatSpeech = {
  sessionId: 's1',
  language: 'en',
  voice: ADA,
  engine: 'chatterbox',
  pipeline: 'chatterbox_parakeet_pvad',
  own: { language: null, voice: null },
  default: { language: 'en', voice: ADA, engine: 'chatterbox' },
  fallback: ADA,
  languages: [
    { code: 'en', name: 'English', native: 'English', voices: 4, engines: ['kokoro', 'chatterbox'] },
    { code: 'es', name: 'Spanish', native: 'Español', voices: 1, engines: ['kokoro', 'chatterbox'] },
    { code: 'fr', name: 'French', native: 'Français', voices: 1, engines: ['kokoro', 'chatterbox'] },
    { code: 'de', name: 'German', native: 'Deutsch', voices: 0, engines: ['chatterbox'] },
    { code: 'ja', name: 'Japanese', native: '日本語', voices: 0, engines: [] },
  ],
  voices: [
    voice('af_heart', 'Heart', 'en', 'kokoro', { locale: 'en-US', language: 'English', description: 'warm', gender: 'female' }),
    voice('bf_emma', 'Emma', 'en', 'kokoro', { locale: 'en-GB', language: 'English', description: 'crisp', gender: 'female' }),
    voice('ef_dora', 'Dora', 'es', 'kokoro', { locale: 'es-ES', language: 'Spanish', gender: 'female' }),
    voice('ff_siwis', 'Siwis', 'fr', 'kokoro', { locale: 'fr-FR', language: 'French', gender: 'female' }),
    voice(ADA, 'Ada', 'en', 'chatterbox', { locale: 'en', language: 'English', gender: 'female' }),
    voice('chatterbox:en-ben', 'Ben', 'en', 'chatterbox', { locale: 'en', language: 'English', gender: 'male' }),
  ],
};

function texts(node: TestRenderer.ReactTestInstance): string {
  return node.findAll((n) => typeof n.type === 'string').map((n) => n.children.filter((c) => typeof c === 'string').join(''))
    .join(' ').replace(/\s+/g, ' ').trim();
}

function panel(speech: ChatSpeech, scope: SpeechScope = 'chat', playing: string | null = null) {
  const chosen: SpeechChange[] = [];
  const played: [string, string | null | undefined][] = [];
  const scopes: SpeechScope[] = [];
  const element = (s: ChatSpeech, sc: SpeechScope, pl: string | null) => (
    <VoicePickerPanel
      speech={s}
      scope={sc}
      pending={false}
      error={null}
      playing={pl}
      onScope={(next) => scopes.push(next)}
      onChoose={(change) => chosen.push(change)}
      onPlay={(id, language) => played.push([id, language])}
    />
  );
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(element(speech, scope, playing));
  });
  const button = (label: string) =>
    renderer.root.find((n) => n.type === 'button' && texts(n).includes(label));
  return { renderer, root: renderer.root, chosen, played, scopes, button, update: (s: ChatSpeech, sc: SpeechScope = scope) => act(() => renderer.update(element(s, sc, null))) };
}

const radios = (root: TestRenderer.ReactTestInstance, within: string) =>
  root.find((n) => n.props.className === within).findAll((n) => n.type === 'button' && n.props.role === 'radio');

test('the chip: the language code and the voice by its shown name, never its file', () => {
  assert.deepEqual(chipLabel(SPEECH), { code: 'EN', name: 'Ada' });
  assert.deepEqual(chipLabel({ ...SPEECH, language: 'fr', voice: 'ff_siwis' }), { code: 'FR', name: 'Siwis' });
  assert.equal(VOICE_PICKER_COPY.trigger('Ada', 'English'), 'Voice: Ada, English');
});

test('the voices for a language: those recorded in it, and behind the fold the others its engines can speak', () => {
  const english = voicesFor(SPEECH, 'en');
  assert.deepEqual(english.recorded.map((v) => v.id), ['af_heart', 'bf_emma', ADA, 'chatterbox:en-ben']);
  assert.deepEqual(english.others.map((v) => v.id), ['ef_dora', 'ff_siwis']);
  // German: nothing recorded in it; only Chatterbox speaks it, so only its voices are behind the fold.
  const german = voicesFor(SPEECH, 'de');
  assert.deepEqual(german.recorded, []);
  assert.deepEqual(german.others.map((v) => v.id), [ADA, 'chatterbox:en-ben']);
  assert.deepEqual(speechFor({ ...SPEECH, default: { language: 'fr', voice: 'ff_siwis', engine: 'kokoro' } }, 'all'),
    { language: 'fr', voice: 'ff_siwis' });
});

test('the panel: language first, then the voices recorded in it, cloned then built-in, with Default on top', () => {
  const { root, chosen } = panel(SPEECH);
  const labels = root.findAll((n) => n.props.className === 'fm-overlay-label').map((n) => texts(n));
  assert.deepEqual(labels, ['Language', 'Voice', 'Cloned voices', 'Built-in voices']);
  assert.match(texts(root.find((n) => n.props.className?.includes('fm-voice-language-trigger'))), /English/);
  const voices = radios(root, 'fm-voice-list');
  assert.deepEqual(voices.map((r) => texts(r)), ['Default Ada', 'Ada', 'Ben', 'Heart warm · US', 'Emma crisp · UK']);
  assert.deepEqual(voices.map((r) => r.props['aria-checked']), [true, false, false, false, false]);
  // Kokoro's gender marks, now for Chatterbox's voices too.
  assert.deepEqual(root.findAll((n) => typeof n.type === 'string' && n.props.className === 'fm-voice-gender').map((n) => n.props['aria-label']),
    ['female', 'female', 'male', 'female', 'female']);
  // Nothing shown, and no hover, names a voice's file.
  assert.ok(!root.findAll((n) => typeof n.type === 'string').some((n) => /chatterbox:/.test(`${n.props.title ?? ''} ${texts(n)}`)));
  act(() => voices[2]!.props.onClick()); // Ben
  act(() => voices[0]!.props.onClick()); // Default, already: nothing written
  assert.deepEqual(chosen, [{ scope: 'chat', voice: 'chatterbox:en-ben' }]);
});

test('other-language voices wait behind a closed fold, with the accent said, and play in this chat language', () => {
  const { root, button, played, chosen } = panel(SPEECH);
  const fold = button(VOICE_PICKER_COPY.seeAll);
  assert.equal(fold.props['aria-expanded'], false);
  assert.ok(!texts(root).includes('Siwis'));
  act(() => fold.props.onClick());
  assert.equal(button(VOICE_PICKER_COPY.seeAll).props['aria-expanded'], true);
  assert.deepEqual(root.findAll((n) => n.props.role === 'group').map((g) => g.props['aria-label']),
    ['Cloned voices', 'Built-in voices', 'Spanish', 'French']);
  act(() => root.find((n) => n.type === 'button' && n.props['aria-label'] === 'Play Siwis').props.onClick());
  act(() => root.find((n) => n.type === 'button' && n.props['aria-label'] === 'Play Heart').props.onClick());
  assert.deepEqual(played, [['ff_siwis', 'en'], ['af_heart', null]]);
  act(() => root.find((n) => n.type === 'button' && n.props.role === 'radio' && texts(n).startsWith('Siwis')).props.onClick());
  assert.deepEqual(chosen, [{ scope: 'chat', voice: 'ff_siwis' }]);
  assert.equal(voicePreviewUrl('ff_siwis', 'en'), '/api/voices/ff_siwis/preview?language=en');
  assert.equal(voicePreviewUrl('chatterbox:en-ben'), '/api/voices/chatterbox%3Aen-ben/preview');
});

test('the language list: native ones first, the rest spoken with an accent; a pick writes the language', () => {
  const { root, button, chosen } = panel(SPEECH);
  act(() => button('English').props.onClick());
  const list = radios(root, 'fm-voice-languages');
  assert.deepEqual(list.map((r) => texts(r)), ['English', 'Spanish Español', 'French Français', 'German Deutsch', 'Japanese 日本語']);
  assert.ok(root.findAll((n) => n.props.role === 'group').some((g) => g.props['aria-label'] === VOICE_PICKER_COPY.accented));
  assert.equal(texts(root.find((n) => n.props.role === 'group' && n.props['aria-label'] === 'No voice yet')), 'No voice yet Japanese 日本語');
  act(() => list[0]!.props.onClick()); // the current one: closes, writes nothing
  assert.equal(root.findAll((n) => n.props.className === 'fm-voice-languages').length, 0);
  act(() => button('English').props.onClick());
  act(() => radios(root, 'fm-voice-languages')[2]!.props.onClick());
  assert.deepEqual(chosen, [{ scope: 'chat', language: 'fr' }]);
});

test('a language Fire has no voice in says so, and offers no other language\'s voice', () => {
  const silent: ChatSpeech = { ...SPEECH, language: 'ja', voice: '', fallback: '', own: { language: 'ja', voice: null } };
  assert.deepEqual(chipLabel(silent, VOICE_PICKER_COPY.noVoice), { code: 'JA', name: 'No voice yet' });
  const { root } = panel(silent);
  assert.equal(root.find((n) => n.props.role === 'status').children.join(''), 'No voice yet');
  assert.deepEqual(radios(root, 'fm-voice-list'), []);
  assert.ok(!texts(root).includes(VOICE_PICKER_COPY.seeAll));
});

test('This chat | All chats: the switch picks what a pick writes; All chats shows the default and says chats keep theirs', () => {
  const own = { ...SPEECH, voice: 'bf_emma', engine: 'kokoro', own: { language: 'en', voice: 'bf_emma' } };
  const chat = panel(own);
  const switches = radios(chat.root, 'fm-segmented');
  assert.deepEqual(switches.map((r) => [texts(r), r.props['aria-checked']]), [['This chat', true], ['All chats', false]]);
  act(() => switches[1]!.props.onClick());
  assert.deepEqual(chat.scopes, ['all']);
  assert.equal(texts(radios(chat.root, 'fm-voice-list').find((r) => r.props['aria-checked'])!), 'Emma crisp · UK');

  const all = panel(own, 'all');
  const voices = radios(all.root, 'fm-voice-list');
  assert.ok(!voices.some((r) => texts(r).startsWith('Default')));
  assert.equal(texts(voices.find((r) => r.props['aria-checked'])!), 'Ada');
  act(() => voices[1]!.props.onClick());
  assert.deepEqual(all.chosen, [{ scope: 'all', voice: 'chatterbox:en-ben' }]);
});

test('api: the speech routes carry the base box and the scope; a refusal is said', async () => {
  const calls: string[] = [];
  const ok = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const fetcher = async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? 'GET'} ${url} ${init?.body ?? ''}`.trim());
    return init?.method === 'POST' ? ok({ ok: true, ...SPEECH, language: 'fr' }) : ok(SPEECH);
  };
  assert.equal((await fetchChatSpeech('s 1', fetcher, 'parakeet_unified_pvad')).voice, ADA);
  assert.equal((await setChatSpeech('s 1', { scope: 'chat', language: 'fr' }, fetcher)).language, 'fr');
  assert.deepEqual(calls, [
    'GET /api/chats/s%201/speech?pipeline=parakeet_unified_pvad',
    'POST /api/chats/s%201/speech {"scope":"chat","language":"fr"}',
  ]);
  await assert.rejects(setChatSpeech('s1', { scope: 'chat', language: 'xx' }, async () => ok({ ok: false, error: "'xx' is not a language" }, 400)),
    /not a language/);
});

test('hook: the chip reads the chat on mount and again each time the picker opens', async () => {
  let name = 'Ada';
  const urls: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string) => {
    urls.push(String(url));
    const body = { ...SPEECH, voices: SPEECH.voices.map((v) => (v.id === ADA ? { ...v, name } : v)) };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  const seen: string[] = [];
  function Probe({ open }: { open: boolean }) {
    const state = useChatSpeech('s1', 'chatterbox_parakeet_pvad', open);
    seen.push(state.speech ? chipLabel(state.speech).name : '');
    return null;
  }
  const settle = () => act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  try {
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(<Probe open={false} />);
    });
    await settle();
    assert.equal(seen.at(-1), 'Ada');
    name = 'Nora';
    await act(async () => renderer.update(<Probe open />));
    await settle();
    assert.equal(seen.at(-1), 'Nora');
    assert.equal(urls.length, 2);
    await act(async () => renderer.unmount());
  } finally {
    globalThis.fetch = original;
  }
});

// ── placement, on stand-in elements (the tests have no DOM) ─────────────────

class El {
  children: El[] = [];
  parentElement: El | null = null;
  constructor(public className = '', public textContent = '') {}
  get lastElementChild() { return this.children.at(-1) ?? null; }
  get nextElementSibling() {
    const siblings = this.parentElement?.children ?? [];
    return siblings[siblings.indexOf(this) + 1] ?? null;
  }
  append(child: El) { child.parentElement?.remove(child); child.parentElement = this; this.children.push(child); }
  insertBefore(child: El, before: El) {
    child.parentElement?.remove(child);
    child.parentElement = this;
    this.children.splice(this.children.indexOf(before), 0, child);
  }
  remove(child: El) { this.children = this.children.filter((c) => c !== child); }
  querySelector(selector: string): El | null {
    const name = selector.replace(/^\./, '');
    for (const child of this.children) {
      if (child.className.split(' ').includes(name)) return child;
      const found = child.querySelector(selector);
      if (found) return found;
    }
    return null;
  }
}

test('the chip goes in the model slot end column, so the model stays centred; else just before Send', () => {
  const dock = new El('se-control-dock');
  const row = new El('se-composer-control-row');
  const model = new El('se-composer-model');
  const send = new El('se-composer-send');
  dock.append(row);
  row.append(model);
  row.append(send);
  const host = new El('fm-voice-chip-host');
  assert.equal(placeChip(dock as unknown as HTMLElement, host as unknown as HTMLElement), true);
  assert.deepEqual(row.children, [model, host, send]); // Orca's options not drawn yet: between the model and Send
  const pickers = new El('fm-composer-pickers');
  const end = new El('fm-composer-pickers-end');
  const error = new El('fm-picker-error');
  model.append(pickers);
  pickers.append(end);
  end.append(error);
  assert.equal(placeChip(dock as unknown as HTMLElement, host as unknown as HTMLElement), true);
  assert.deepEqual(end.children, [error, host]);
  assert.deepEqual(row.children, [model, send]);
  assert.equal(placeChip(new El() as unknown as HTMLElement, host as unknown as HTMLElement), false);
});

test('a voice the engine says is cloned is a cloned voice, whichever engine (VoxCPM2, Fish); Kitten\'s presets are built-in', () => {
  // The engine marks each voice `clones` (fire_engine/voice_engines.py).
  const VOX = 'voxcpm:VX-EN-M-001';
  const speech: ChatSpeech = {
    ...SPEECH,
    voice: VOX,
    engine: 'voxcpm2',
    pipeline: 'voxcpm2_unified_pvad',
    default: { language: 'en', voice: VOX, engine: 'voxcpm2' },
    fallback: VOX,
    voices: [
      voice(VOX, 'Ben', 'en', 'voxcpm2', { clones: true, gender: 'male' }),
      voice('fish:Me', 'My voice', 'en', 'fish', { clones: true, description: 'Your voice' }),
      voice('kitten:en.eleanor', 'Eleanor', 'en', 'kitten', { clones: false, description: 'Somber historian', gender: 'female' }),
    ],
  };
  const { root } = panel(speech);
  const groups = root.findAll((n) => n.props.role === 'group').map((g) => String(g.props['aria-label']));
  assert.deepEqual(groups, ['Cloned voices', 'Built-in voices']);
  const names = (label: string) => texts(root.find((n) => n.props.role === 'group' && n.props['aria-label'] === label));
  assert.match(names('Cloned voices'), /Ben.*My voice/);
  assert.ok(!names('Cloned voices').includes('Eleanor'));
  assert.match(names('Built-in voices'), /Eleanor/);
});


// ── the chip follows the box, even before it can speak ──────────────────

const FISH_LINE = 'Fish Audio Drama 3 has no voice yet: add a recording of your own voice (about ten seconds, a WAV) with its words in a .txt of the same name to /data/models/fish-voices.';
const WAITING: ChatSpeech = {
  ...SPEECH,
  voice: 'af_heart',
  engine: 'kokoro',
  pipeline: 'unified_pvad',
  default: { language: 'en', voice: 'af_heart', engine: 'kokoro' },
  fallback: 'af_heart',
  languages: SPEECH.languages.map((row) => ({ ...row, voices: 0, engines: ['fish'] })),
  voices: [],
  waiting: {
    engine: 'fish',
    label: 'Fish Audio Drama 3',
    reason: FISH_LINE,
    download: null,
    speaking: { engine: 'kokoro', label: 'Kokoro', voice: 'af_heart', name: 'Heart' },
  },
};

test('a box that cannot speak: no voices of anyone else, one line with its reason and the voice speaking meanwhile', () => {
  const { root } = panel(WAITING);
  const line = root.find((n) => n.props.className === 'fm-voice-note fm-voice-waiting');
  assert.equal(line.props.role, 'status');
  assert.equal(texts(line), `${FISH_LINE.replace(/\.$/, '')} · Meanwhile: Heart (Kokoro)`);
  assert.deepEqual(radios(root, 'fm-voice-list'), []); // no Default row, no voice of another engine's
  assert.ok(!texts(root).includes(VOICE_PICKER_COPY.seeAll));
  // The chip names the voice speaking now, though it isn't one of the box's.
  assert.deepEqual(chipLabel(WAITING, VOICE_PICKER_COPY.noVoice), { code: 'EN', name: 'Heart' });
  // Its languages in one plain list: none is "spoken with an accent", since no voice is here yet.
  const { root: open, button } = panel(WAITING);
  act(() => button('English').props.onClick());
  assert.ok(!texts(open).includes(VOICE_PICKER_COPY.accented));
  assert.equal(radios(open, 'fm-voice-languages').length, WAITING.languages.length);
});

test('a box still downloading says how far it is; with no voice here at all, that nothing speaks', () => {
  const downloading = { ...WAITING.waiting!, download: { id: 'fish', state: 'downloading', bytesDone: 74_000_000, bytesTotal: 296_000_000 } };
  assert.equal(waitingLine(downloading), 'Fish Audio Drama 3 · downloading 74 of 296 MB (25%) · Meanwhile: Heart (Kokoro)');
  const steps = (state: string) => waitingLine({ ...downloading, download: { ...downloading.download, state } });
  assert.equal(steps('queued'), 'Fish Audio Drama 3 · waiting to download · Meanwhile: Heart (Kokoro)');
  assert.equal(steps('verifying'), 'Fish Audio Drama 3 · checking · Meanwhile: Heart (Kokoro)');
  assert.equal(steps('setting-up'), 'Fish Audio Drama 3 · setting up · Meanwhile: Heart (Kokoro)');
  assert.equal(
    waitingLine({ ...downloading, download: { ...downloading.download, state: 'failed', error: 'HTTP 404' } }),
    'Fish Audio Drama 3 · download failed: HTTP 404 · Meanwhile: Heart (Kokoro)',
  );
  const alone = { ...WAITING.waiting!, label: 'Kokoro', engine: 'kokoro', reason: "Kokoro isn't on this computer yet: Download · 345 MB.", speaking: null };
  assert.equal(waitingLine(alone), "Kokoro isn't on this computer yet: Download · 345 MB · Meanwhile: no voice");
  assert.equal(waitingLine({ ...alone, reason: null }), 'Kokoro · not ready on this machine · Meanwhile: no voice');
  assert.deepEqual(chipLabel({ ...WAITING, waiting: alone }, VOICE_PICKER_COPY.noVoice), { code: 'EN', name: 'No voice yet' });
});

test('hook: an open chip asks again while its box cannot speak, and stops once it can', async () => {
  let ready = false;
  const urls: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string) => {
    urls.push(String(url));
    const body = ready ? SPEECH : WAITING;
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  const seen: string[] = [];
  function Probe() {
    const state = useChatSpeech('s1', 'fish_unified_pvad', true, 5);
    seen.push(state.speech?.waiting ? 'waiting' : state.speech ? 'ready' : '');
    return null;
  }
  const wait = (ms: number) => act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
  try {
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(<Probe />);
    });
    await wait(30);
    assert.equal(seen.at(-1), 'waiting');
    assert.ok(urls.length >= 2, `asked again while waiting (${urls.length})`);
    ready = true;
    await wait(30);
    assert.equal(seen.at(-1), 'ready');
    const asked = urls.length;
    await wait(30);
    assert.equal(urls.length, asked); // the box speaks: no more asking
    await act(async () => renderer.unmount());
  } finally {
    globalThis.fetch = original;
  }
});

test('hook: the closed chip shows the voice once its download lands, and is not read again for each step of it', async () => {
  let ready = false;
  let asked = 0;
  const { fetch: originalFetch, window: originalWindow } = globalThis as { fetch: typeof fetch; window?: unknown };
  globalThis.fetch = (async () => {
    asked += 1;
    return new Response(JSON.stringify(ready ? SPEECH : WAITING), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  let feed: { onmessage?: (event: { data: string }) => void; onclose?: () => void } | null = null;
  class Socket {
    onmessage?: (event: { data: string }) => void;
    constructor() { feed = this; }
    close() {}
  }
  (globalThis as { window?: unknown }).window = { WebSocket: Socket, location: { href: 'http://127.0.0.1:8848/' } };
  const seen: string[] = [];
  function Probe() {
    const state = useChatSpeech('s1', 'fish_unified_pvad', false);
    seen.push(state.speech?.waiting ? 'waiting' : state.speech ? 'ready' : '');
    return null;
  }
  const frame = (value: unknown) => act(async () => {
    feed!.onmessage!({ data: JSON.stringify(value) });
    await new Promise((resolve) => setTimeout(resolve, 5));
  });
  const step = (state: string, bytesDone: number) => frame({ topic: 'downloads', value: [{ id: 'fish', state, bytesDone, bytesTotal: 9 }] });
  let renderer!: TestRenderer.ReactTestRenderer;
  try {
    await act(async () => {
      renderer = TestRenderer.create(<Probe />);
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    await frame({ reset: true });
    await step('downloading', 1);
    const before = asked;
    for (let done = 2; done < 9; done += 1) await step('downloading', done);
    assert.deepEqual([asked, seen.at(-1)], [before, 'waiting']);
    ready = true;
    await step('ready', 9);
    assert.deepEqual([asked, seen.at(-1)], [before + 1, 'ready']);
  } finally {
    await act(async () => renderer.unmount());
    globalThis.fetch = originalFetch;
    if (originalWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = originalWindow;
  }
});
