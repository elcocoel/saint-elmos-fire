// The downloads list: the engine's queue as it comes, grouped, rows of name, size and state; the
// pill says the voice works once it does; a failed row has Retry and, under it, why, with Copy; nothing else has a control.
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { DownloadsList, DownloadsPill, grouped, pillWords, sizeWords, stateWords, DOWNLOADS_COPY } = await import('../src/DownloadsList.tsx');
const { FAILURE_COPY, pressFailure } = await import('../src/downloads.ts');
const { RequestError } = await import('@elmo/orca-client/request-error');
type Row = Parameters<typeof stateWords>[0];

const row = (id: string, kind: string, group: string, state: Row['state'], total: number, done = 0, label = id): Row =>
  ({ id, label, kind, group, state, bytesTotal: total, bytesDone: done });

const EARS_DOWNLOADING: Row[] = [
  row('core', 'core', 'ears', 'ready', 104e6, 104e6, 'Listening'),
  row('unified', 'ears', 'ears', 'downloading', 744e6, 372e6, 'Nemotron Unified'),
  row('kitten', 'voice', 'small', 'queued', 147e6, 0, 'Kitten'),
  row('chatterbox', 'voice', 'medium', 'queued', 3.5e9, 0, 'Chatterbox'),
];

test('sizes in MB under a gigabyte, GB above; states in one word or a percent', () => {
  assert.equal(sizeWords(147e6), '147 MB');
  assert.equal(sizeWords(3.5e9), '3.5 GB');
  assert.equal(sizeWords(0), '');
  assert.equal(stateWords(row('a', 'voice', 'small', 'downloading', 200, 50)), '25%');
  assert.deepEqual(['queued', 'verifying', 'setting-up', 'ready', 'failed'].map((state) => stateWords(row('a', 'voice', 'small', state as Row['state'], 1))),
    ['Waiting', 'Checking', 'Setting up', 'Ready', 'Failed']);
});

test('the groups are runs of the queue, in its order', () => {
  assert.deepEqual(grouped(EARS_DOWNLOADING).map((g) => g.map((r) => r.id)), [['core', 'unified'], ['kitten'], ['chatterbox']]);
});

const voice = (state: string, over: object = {}) => ({ voice: { id: 'chatterbox', name: 'Better' }, state, percent: null, secondsLeft: null, error: null,
  retry: [], works: null, adding: null, ...over }) as never;
const FILES_HERE = EARS_DOWNLOADING.map((r) => ({ ...r, state: 'ready' as const }));

test('the pill says the voice is ready only when the engine says the picked one is, whatever has arrived', () => {
  const coming = EARS_DOWNLOADING.map((r) => (r.id === 'chatterbox' ? { ...r, state: 'downloading' as const } : { ...r, state: 'ready' as const }));
  assert.equal(pillWords(coming, voice('downloading', { percent: 35, works: { id: 'kitten', name: 'Light' } })), 'Downloading · 35%', 'Light works, Better is still coming');
  assert.equal(pillWords(FILES_HERE, voice('checking')), 'Checking', 'every file is here, its check has not passed');
  assert.equal(pillWords(FILES_HERE, voice('setting-up')), 'Setting up');
  assert.equal(pillWords(FILES_HERE, null), null, 'no answer from the engine: nothing is claimed');
  assert.equal(pillWords(FILES_HERE, voice('ready')), 'Voice ready');
  assert.equal(pillWords(FILES_HERE, voice('failed')), 'Download failed');
  assert.equal(pillWords([], null), null);
  assert.equal(pillWords(coming, voice('ready', { adding: { voice: { id: 'chatterbox', name: 'Better' }, state: 'downloading', percent: 7, secondsLeft: null, error: null, retry: [] } })),
    'Downloading · 7%', 'a second voice on its way beside the first');
});

test('a row is its name, size and state; only a failed row has controls, Retry and Copy', () => {
  const retried: string[] = [];
  const rows = EARS_DOWNLOADING.map((r) => (r.id === 'chatterbox' ? { ...r, state: 'failed' as const, error: 'The file arrived damaged.', errorDetails: 'IntegrityError: x' } : r));
  let view!: TestRenderer.ReactTestRenderer;
  act(() => { view = TestRenderer.create(<DownloadsList rows={rows} onRetry={(id) => retried.push(id)} />); });
  const items = view.root.findAll((n) => n.type === 'li');
  assert.deepEqual(items.map((li) => li.findAll((n) => typeof n.type === 'string' && ['span', 'button', 'p'].includes(n.type) && n.children.length > 0 && !n.findAll((c) => c.type === 'svg').length).map((n) => n.children.join(''))), [
    ['Listening', '104 MB', 'Ready'],
    ['Nemotron Unified', '744 MB', '50%'],
    ['Kitten', '147 MB', 'Waiting'],
    ['Chatterbox', '3.5 GB', 'Retry', 'The file arrived damaged.'],
  ]);
  const buttons = view.root.findAll((n) => n.type === 'button');
  assert.deepEqual(buttons.map((b) => b.props['aria-label'] ?? b.children.join('')), ['Retry', 'Copy error']);
  act(() => buttons[0].props.onClick());
  assert.deepEqual(retried, ['chatterbox']);
  assert.equal(view.root.findAll((n) => n.type === 'ul').length, 3, 'three groups, no headings');
  assert.equal(view.root.findAll((n) => /^h\d$/.test(String(n.type))).length, 0);
});

test('the pill is nothing while the engine downloads nothing', () => {
  let view!: TestRenderer.ReactTestRenderer;
  act(() => { view = TestRenderer.create(<DownloadsPill rows={[]} voice={null} onRetry={() => {}} />); });
  assert.equal(view.toJSON(), null);
});

test('an app install (setup’s other apps) says Installing, never a percent, and one that stopped has its tile’s Try again', () => {
  const app = (state: Row['state']) => row('app:codex', 'app', 'apps', state, 450e6, 0, 'Codex');
  assert.equal(stateWords(app('installing')), 'Installing');
  assert.equal(pillWords([app('installing')], null), DOWNLOADS_COPY.installing);
  assert.equal(pillWords([app('failed')], null), 'Codex · Try again', 'never a failed download: its installer stopped, or the person said no');
  assert.equal(pillWords([app('ready')], null), DOWNLOADS_COPY.installed);
  assert.equal(pillWords([{ ...app('ready'), asks: true }], null), null, 'its tile asks for a sign-in: nothing is ready');
  assert.equal(pillWords([...EARS_DOWNLOADING, app('installing')], voice('downloading', { percent: 47 })), DOWNLOADS_COPY.downloading(47), 'the voice’s way stays the count');
  assert.equal(pillWords([...FILES_HERE, app('installing')], voice('ready')), DOWNLOADS_COPY.installing);
  assert.equal(pillWords([...FILES_HERE, app('ready')], voice('ready')), DOWNLOADS_COPY.voiceReady);
});

test('an app whose installer is through is Installed, in the pill and its row; voices keep Ready', () => {
  const app = row('app:claude-code', 'app', 'apps', 'ready', 0, 0, 'Claude Code'); // its tile may still say Sign in
  assert.equal(stateWords(app), 'Installed');
  assert.equal(pillWords([app], null), 'Installed');
  assert.equal(stateWords(row('kitten', 'voice', 'small', 'ready', 1)), 'Ready');
  assert.equal(pillWords([...FILES_HERE, app], voice('ready')), 'Voice ready');
});

test('a failed row says its sentence, and Copy takes the machine text with it', async () => {
  const error = 'No internet';
  const errorDetails = 'DownloadError: interrupted at 0%\ngaierror: [Errno 8] nodename nor servname provided\nFire 0.2.108, Darwin 25.0.0, arm64';
  const copied: string[] = [];
  const was = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText: async (text: string) => { copied.push(text); } } } });
  try {
    let view!: TestRenderer.ReactTestRenderer;
    act(() => { view = TestRenderer.create(<DownloadsList rows={[{ ...row('chatterbox', 'voice', 'medium', 'failed', 3.5e9, 0, 'Chatterbox'), error, errorDetails }]} onRetry={() => {}} />); });
    const shown = JSON.stringify(view.toJSON());
    assert.ok(shown.includes(error) && !shown.includes('gaierror'), 'the machine text is never on the screen itself');
    await act(async () => { await view.root.find((n) => n.type === 'button' && n.props['aria-label'] === 'Copy error').props.onClick(); });
    assert.deepEqual(copied, [`${error}\n\n${errorDetails}`]);
    act(() => view.unmount());
  } finally { if (was) Object.defineProperty(globalThis, 'navigator', was); else delete (globalThis as { navigator?: unknown }).navigator; }
});

test('no failure reaches the screen as bare program text, and none without its Copy', () => {
  const raw = ['[Errno 8] nodename nor servname provided, or not known', 'HTTP 404', 'Traceback (most recent call last):\n  File "/srv/x.py", line 1',
    'Starting the download (POST /api/voice-boxes/kitten/download): couldn\'t reach the engine.', ''];
  const rows = raw.map((error, i): Row => ({ ...row(`v${i}`, 'voice', 'small', 'failed', 1e8), error }));
  let view!: TestRenderer.ReactTestRenderer;
  act(() => { view = TestRenderer.create(<DownloadsList rows={rows} onRetry={() => {}} />); });
  const items = view.root.findAll((n) => n.type === 'li');
  for (const li of items) {
    assert.deepEqual(li.findAll((n) => n.type === 'p').map((n) => n.children.join('')), [FAILURE_COPY.unknown]);
    assert.equal(li.findAll((n) => n.type === 'button' && n.props['aria-label'] === 'Copy error').length, 1);
  }
  assert.equal(items.length, raw.length);
  act(() => view.unmount());
});

test('a press the engine refused or never answered is a sentence too, with the request behind Copy', () => {
  const line = 'Starting the download (POST /api/voice-boxes/fish/download): couldn\'t reach the engine.';
  assert.deepEqual(pressFailure(new RequestError(line, 0, 'couldn\'t reach the engine.')), { error: FAILURE_COPY.notStarted, errorDetails: line });
  const own = 'Fish Audio Drama 3 can’t start on this computer.';
  assert.deepEqual(pressFailure(new RequestError(`Starting the download: ${own}`, 409, own)), { error: own, errorDetails: `Starting the download: ${own}` });
  for (const [status, reason] of [[500, 'the engine answered 500 and gave no reason.'], [409, 'the engine answered 409.'], [409, 'KeyError: fish']] as const)
    assert.equal(pressFailure(new RequestError(reason, status, reason)).error, FAILURE_COPY.unknown);
  assert.equal(pressFailure(new TypeError('x is undefined')).error, FAILURE_COPY.unknown);
});

test('an app’s install that failed keeps its own reason', () => {
  const app = { ...row('app:codex', 'app', 'apps', 'failed', 0, 0, 'Codex'), error: 'Codex didn’t install.' };
  let view!: TestRenderer.ReactTestRenderer;
  act(() => { view = TestRenderer.create(<DownloadsList rows={[app]} onRetry={() => {}} />); });
  assert.equal(view.root.find((n) => n.type === 'span' && n.props.className === 'fr-download-error').children.join(''), 'Codex didn’t install.');
  act(() => view.unmount());
});
