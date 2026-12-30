// fire tests: Voice settings' voice boxes (packages/composer-voice/src/VoiceBoxes.tsx), a copy of
// Orca's Speech Model list for our boxes.
import { fakeViewFeed } from '../../ui/test/view-feed.fixture';
import assert from 'node:assert/strict';
import test from 'node:test';

import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import {
  GraphicsSwitch, VOICE_BOXES_COPY, VoiceBoxList, downloadLine, fetchVoiceBoxes, pipelineCard, rowAction, useBoxDownloads,
  type VoiceBoxRow, type VoiceBoxes,
} from '../src/VoiceBoxes.tsx';
import { FAILURE_COPY, type Download } from '@elmo/first-run/downloads';
import { ChoiceCard } from '@elmo/first-run/ChoiceCard';

const row = (id: string, kind: string, label: string, extra: Partial<VoiceBoxRow> = {}): VoiceBoxRow => ({
  id, kind, label, tags: [kind === 'ears' ? 'Ears' : 'Voice', 'offline'], size: '1 GB', line: `${label} line.`, installed: true,
  locked: false, lockReason: null, setup: './setup.sh', selected: false, select: `${id}_box`, ...extra,
});
const DATA: VoiceBoxes = {
  pipeline: 'chatterbox_parakeet_pvad', ears: 'parakeet', voice: 'chatterbox', memoryGb: 128,
  boxes: [
    row('whisper', 'ears', 'Whisper', { tags: ['Ears', 'offline', 'recommended'], size: '1.6 GB', select: 'chatterbox_whisper_pvad' }),
    row('parakeet', 'ears', 'Parakeet (newest)', { selected: true, size: '1.7 GB', select: 'chatterbox_parakeet_pvad' }),
    row('kokoro', 'voice', 'Kokoro', { tags: ['Voice', 'offline', 'recommended'], size: '345 MB', select: 'parakeet_unified_pvad' }),
    row('chatterbox', 'voice', 'Chatterbox', { selected: true, size: '3.1 GB', select: 'chatterbox_parakeet_pvad' }),
  ],
};

function texts(node: TestRenderer.ReactTestInstance): string {
  return node.findAll((n) => typeof n.type === 'string').map((n) => n.children.filter((c) => typeof c === 'string').join(''))
    .join(' ').replace(/\s+/g, ' ').trim();
}

function render(data: VoiceBoxes, { downloads = [], errors = {} }: { downloads?: Download[]; errors?: Record<string, string> } = {}) {
  const picked: string[] = [];
  const asked: string[] = [];
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(
      <VoiceBoxList data={data} pending={false} onPick={(p) => picked.push(p)} downloads={downloads} errors={errors}
        onDownload={(id) => asked.push(`download ${id}`)} onCancel={(id) => asked.push(`cancel ${id}`)} />,
    );
  });
  const rows = () => renderer.root.findAll((n) => n.type === 'button' && n.props.role === 'radio');
  const actions = () => renderer.root.findAll((n) => n.type === 'button' && n.props.className === 'fm-overlay-control');
  return { root: renderer.root, rows, actions, picked, asked };
}

const NOT_INSTALLED = { ...DATA, boxes: DATA.boxes.map((b) => (b.id === 'chatterbox' ? { ...b, installed: false, selected: false } : b)) };
const box = (root: TestRenderer.ReactTestInstance, i: number) => root.findAllByType(ChoiceCard)[i]!;
const boxes = (root: TestRenderer.ReactTestInstance) => root.findAllByType(ChoiceCard);

test('the list: our boxes in setup’s cards, each with its name, size and line; the chosen ears and voice checked', () => {
  const { root, rows } = render(DATA);
  assert.match(texts(root), /^Voice engines Ears /);
  assert.deepEqual(boxes(root).map((card) => texts(card)), [
    'Whisper 1.6 GB Recommended. Whisper line.',
    'Parakeet (newest) 1.7 GB Parakeet (newest) line.',
    'Kokoro 345 MB Recommended. Kokoro line.',
    'Chatterbox 3.1 GB Chatterbox line.',
  ]);
  assert.deepEqual(rows().map((r) => r.props['aria-checked']), [false, true, false, true]);
  assert.deepEqual(root.findAll((n) => n.props.role === 'radiogroup').map((n) => n.props['aria-label']), ['Ears', 'Voice']);
});

test('picking a row sets that box; the chosen one writes nothing', () => {
  const { rows, picked } = render(DATA);
  act(() => rows()[2]!.props.onClick()); // Kokoro: Parakeet's ears, Kokoro's voice
  act(() => rows()[1]!.props.onClick()); // Parakeet, already chosen
  act(() => rows()[0]!.props.onClick()); // Whisper: its ears, Chatterbox's voice
  assert.deepEqual(picked, ['parakeet_unified_pvad', 'chatterbox_whisper_pvad']);
});

test('a box not installed has “Download · size”; the button or the card downloads it, and nothing is picked', () => {
  const { root, rows, actions, picked, asked } = render(NOT_INSTALLED);
  assert.equal(box(root, 3).props.data['data-installed'], 'false');
  assert.deepEqual(actions().map((a) => texts(a)), ['Download · 3.1 GB']);
  act(() => actions()[0]!.props.onClick());
  act(() => rows()[3]!.props.onClick());
  assert.deepEqual(asked, ['download chatterbox', 'download chatterbox']);
  assert.deepEqual(picked, []);
  assert.equal(rowAction(NOT_INSTALLED.boxes[3]!), 'download');
  assert.ok(!texts(root).includes('setup'), 'no setup command any more: the row downloads');
});

test('while it downloads the row shows Orca’s progress in place, and its button cancels', () => {
  const going: Download = { id: 'chatterbox', state: 'downloading', bytesDone: 1_550_000_000, bytesTotal: 3_100_000_000 };
  const { root, rows, actions, asked } = render(NOT_INSTALLED, { downloads: [going] });
  assert.match(texts(box(root, 3)), /Downloading, 1550 of 3100 MB \(50%\)/);
  assert.deepEqual(actions().map((a) => texts(a)), ['Cancel']);
  act(() => rows()[3]!.props.onClick()); // the row does nothing while it is on its way
  act(() => actions()[0]!.props.onClick());
  assert.deepEqual(asked, ['cancel chatterbox']);
  assert.equal(rowAction(NOT_INSTALLED.boxes[3]!, going), 'none');
  // the steps after the bytes, in the first run's words
  assert.equal(downloadLine({ ...going, state: 'queued', bytesDone: 0 }), 'Waiting');
  assert.equal(downloadLine({ ...going, state: 'verifying' }), 'Checking');
  assert.equal(downloadLine({ ...going, state: 'setting-up' }), 'Setting up');
  assert.equal(downloadLine({ ...going, bytesTotal: 0 }), 'Downloading, 0 of 0 MB (0%)');
});

test('a download that failed says why in its card, with Copy, and the button downloads again', () => {
  const failed: Download = { id: 'chatterbox', state: 'failed', bytesDone: 0, bytesTotal: 3_100_000_000,
    error: 'The download was damaged', errorDetails: 'IntegrityError: model.safetensors' };
  const { root, actions, asked } = render(NOT_INSTALLED, { downloads: [failed] });
  assert.match(texts(box(root, 3)), /The download was damaged/, 'the button’s own name');
  assert.doesNotMatch(texts(root), /IntegrityError/);
  assert.equal(root.findAll((n) => n.type === 'button' && n.props['aria-label'] === 'Copy error').length, 1);
  act(() => actions()[0]!.props.onClick());
  assert.deepEqual(asked, ['download chatterbox']);
  const refused = render(NOT_INSTALLED, { errors: { chatterbox: { error: "Update Fire first", errorDetails: 'POST 404' } } });
  assert.match(texts(box(refused.root, 3)), /Update Fire first/);
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
test('the downloads: start asks the engine, published snapshots follow it until it lands', async () => {
  const calls: string[] = [];
  const states: Download[][] = [
    [{ id: 'chatterbox', state: 'downloading', bytesDone: 1e9, bytesTotal: 3.1e9 }],
    [{ id: 'chatterbox', state: 'ready', bytesDone: 3.1e9, bytesTotal: 3.1e9 }],
  ];
  const fetcher = async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? 'GET'} ${url}`);
    if (url.endsWith('/download')) return json({ id: 'chatterbox', state: 'queued', bytesDone: 0, bytesTotal: 3.1e9 });
    if (url.endsWith('/cancel')) return json({ id: 'whisper', cancelled: true });
    return json(states.length > 1 ? states.shift() : states[0]);
  };
  const original = globalThis.window;
  const scope: Record<string, unknown> = {};
  const viewFeed = fakeViewFeed(scope);
  globalThis.window = scope as unknown as Window & typeof globalThis;
  let landed = 0;
  let hook!: ReturnType<typeof useBoxDownloads>;
  function Harness() {
    hook = useBoxDownloads(NOT_INSTALLED, { fetcher, pollMs: 5, onLanded: () => { landed += 1; } });
    return null;
  }
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => { renderer = TestRenderer.create(<Harness />); });
  await act(async () => { await hook.start('chatterbox'); });
  assert.equal(hook.downloads[0]?.state, 'queued');
  for (const rows of states) {
    await act(async () => { viewFeed.emit('downloads', rows); });
  }
  assert.equal(landed, 1);
  assert.equal(hook.downloads[0]?.state, 'ready');
  assert.deepEqual(calls, ['POST /api/voice-boxes/chatterbox/download']);
  await act(async () => { await hook.cancel('whisper'); });
  assert.equal(calls.at(-1), 'POST /api/voice-boxes/whisper/cancel');
  await act(async () => renderer.unmount());
  globalThis.window = original;
});

test('the downloads: a cancel that came too late keeps the row until the engine says the voice is here', async () => {
  let cancelled = false;
  const fetcher = async () => json({ id: 'chatterbox', cancelled });
  const original = globalThis.window;
  const scope: Record<string, unknown> = {};
  const viewFeed = fakeViewFeed(scope);
  globalThis.window = scope as unknown as Window & typeof globalThis;
  let landed = 0;
  let hook!: ReturnType<typeof useBoxDownloads>;
  function Harness() {
    hook = useBoxDownloads(NOT_INSTALLED, { fetcher, pollMs: 5, onLanded: () => { landed += 1; } });
    return null;
  }
  const row = (state: string) => [{ id: 'chatterbox', state, bytesDone: 3.1e9, bytesTotal: 3.1e9 }];
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => { renderer = TestRenderer.create(<Harness />); });
  await act(async () => { viewFeed.emit('downloads', row('verifying')); });
  await act(async () => { await hook.cancel('chatterbox'); });
  assert.deepEqual([hook.downloads.map((d) => d.state), hook.errors, landed], [['verifying'], {}, 0]);
  await act(async () => { viewFeed.emit('downloads', row('ready')); });
  assert.equal(landed, 1, 'it lands like any other');
  await act(async () => { viewFeed.emit('downloads', row('downloading')); });
  cancelled = true;
  await act(async () => { await hook.cancel('chatterbox'); });
  assert.deepEqual(hook.downloads, [], 'a download the engine stopped goes at once');
  await act(async () => renderer.unmount());
  globalThis.window = original;
});

test('the downloads: a start the engine refuses is said on its row', async () => {
  const fetcher = async () => json({ error: "there is no voice box 'nope'" }, 404);
  let hook!: ReturnType<typeof useBoxDownloads>;
  function Harness() {
    hook = useBoxDownloads(NOT_INSTALLED, { fetcher, pollMs: 5, onLanded: () => {} });
    return null;
  }
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => { renderer = TestRenderer.create(<Harness />); });
  await act(async () => { await hook.start('nope'); });
  assert.deepEqual(hook.errors.nope, { error: FAILURE_COPY.unknown, errorDetails: "Starting the download (POST /api/voice-boxes/nope/download): 404: there is no voice box 'nope'" }, 'a sentence, with the request and the engine’s words behind Copy');
  assert.deepEqual(hook.downloads, []);
  await act(async () => renderer.unmount());
});

test('a download the first run started shows on its row (one queue per engine)', () => {
  const data = { ...NOT_INSTALLED, boxes: NOT_INSTALLED.boxes.map((b) => (b.id === 'chatterbox'
    ? { ...b, download: { id: 'chatterbox', state: 'verifying', bytesDone: 3.1e9, bytesTotal: 3.1e9 } as Download } : b)) };
  let hook!: ReturnType<typeof useBoxDownloads>;
  function Harness() {
    hook = useBoxDownloads(data, { fetcher: async () => json([]), pollMs: 60_000, onLanded: () => {} });
    return null;
  }
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => { renderer = TestRenderer.create(<Harness />); });
  assert.equal(hook.downloads[0]?.state, 'verifying');
  act(() => renderer.unmount());
});

test('a box this machine can’t start is greyed, says why, and can’t be picked', () => {
  // Only a program that can't start locks a box (voice_boxes.start_reason); memory is advice (the test after).
  const reason = "Chatterbox can't start on this machine: Windows doesn't find vulkan-1.dll, which it needs.";
  const data = { ...DATA, boxes: DATA.boxes.map((b) => (b.id === 'chatterbox' ? { ...b, installed: false, locked: true, lockReason: reason, selected: false } : b)) };
  const { root, rows, actions, picked, asked } = render(data);
  assert.equal(box(root, 3).props.data['data-locked'], 'true');
  assert.equal(texts(box(root, 3)), `Chatterbox 3.1 GB ${reason}`);
  assert.equal(actions().length, 0);
  assert.equal(rowAction(data.boxes[3]!), 'none');
  assert.equal(rows()[3]!.props.disabled, true);
  act(() => rows()[3]!.props.onClick());
  assert.deepEqual([picked, asked], [[], []]);
});

test('api: the rows for the box chosen now', async () => {
  const urls: string[] = [];
  const fetcher = async (url: string) => {
    urls.push(url);
    return new Response(JSON.stringify(DATA), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  assert.equal((await fetchVoiceBoxes('chatterbox_parakeet_pvad', fetcher)).boxes.length, 4);
  await fetchVoiceBoxes(null, fetcher);
  assert.deepEqual(urls, ['/api/voice-boxes?pipeline=chatterbox_parakeet_pvad', '/api/voice-boxes']);
});

class El {
  children: El[] = [];
  constructor(public className = '', public textContent = '') {}
  append(child: El) { this.children.push(child); }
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

test('the list stands in for Fire’s “Speech pipeline” card, found by its own title', () => {
  const stack = new El('voice-settings-card-stack');
  const card = (title: string) => {
    const c = new El('settings-card');
    c.append(new El('settings-card__title', title));
    return c;
  };
  const pipeline = card('Speech pipeline');
  stack.append(card('Voice ID'));
  stack.append(card('How you speak'));
  stack.append(pipeline);
  assert.equal(pipelineCard(stack as unknown as ParentNode), pipeline as unknown);
  assert.equal(pipelineCard(new El() as unknown as ParentNode), null);
});

test('a box over half the memory is advice: it downloads, and its line says what it uses', () => {
  const note = 'Chatterbox uses 5-6 GB of memory while it speaks. This Mac has 8 GB in all.';
  const data = { ...DATA, boxes: DATA.boxes.map((b) => (b.id === 'chatterbox' ? { ...b, installed: false, selected: false, memoryNote: note } : b)) };
  assert.equal(rowAction(data.boxes[3]!), 'download');
  const { root, actions, asked } = render(data);
  assert.equal(box(root, 3).props.data['data-locked'], 'false');
  assert.ok(texts(box(root, 3)).includes(note));
  act(() => actions()[0]!.props.onClick());
  assert.deepEqual(asked, ['download chatterbox']);
});

test('the graphics card’s switch: none without a card, and a press tells the engine and reads the rows again', async () => {
  const sent: string[] = [];
  let turned = 0;
  const draw = (on?: boolean | null) => <GraphicsSwitch on={on} onTurned={() => { turned += 1; }} fetcher={(async (url: string, init: RequestInit) => {
    sent.push(`${init.method} ${url} ${String(init.body)}`);
    return new Response('{"ok":true}', { headers: { 'Content-Type': 'application/json' } });
  }) as never} />;
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => { renderer = TestRenderer.create(draw(null)); });
  assert.equal(renderer.toJSON(), null);
  act(() => renderer.update(draw()));
  assert.equal(renderer.toJSON(), null, 'an older engine says nothing of it');
  act(() => renderer.update(draw(true)));
  assert.equal(texts(renderer.root), 'Graphics card On');
  await act(async () => { renderer.root.findByType('button').props.onClick(); });
  act(() => renderer.update(draw(false)));
  assert.equal(texts(renderer.root), 'Graphics card Off');
  await act(async () => { renderer.root.findByType('button').props.onClick(); });
  assert.deepEqual(sent, ['POST /api/voice-boxes/graphics {"on":false}', 'POST /api/voice-boxes/graphics {"on":true}']);
  assert.equal(turned, 2);
});
