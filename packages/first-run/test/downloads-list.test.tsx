// The downloads list: the engine's queue as it comes, grouped, rows of name, size and state; the
// pill says the voice works once it does; a failed row has Retry and nothing else has a control.
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { DownloadsList, DownloadsPill, grouped, pillWords, sizeWords, stateWords, voiceWorks, DOWNLOADS_COPY } = await import('../src/DownloadsList.tsx');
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

test('the voice works once a voice and the ears are here; before, the pill counts the way to the first voice', () => {
  assert.equal(voiceWorks(EARS_DOWNLOADING), false);
  assert.equal(pillWords(EARS_DOWNLOADING), DOWNLOADS_COPY.downloading(47)); // (104 + 372) of (104 + 744 + 147) MB
  const spoken = EARS_DOWNLOADING.map((r) => (r.id === 'chatterbox' ? { ...r, state: 'downloading' as const } : { ...r, state: 'ready' as const }));
  assert.equal(voiceWorks(spoken), true);
  assert.equal(pillWords(spoken), 'Voice ready');
  assert.equal(pillWords([]), null);
  const failed = EARS_DOWNLOADING.map((r) => (r.id === 'unified' ? { ...r, state: 'failed' as const } : r));
  assert.equal(pillWords(failed), 'Download failed');
});

test('a row is its name, size and state; only a failed row has a control, Retry', () => {
  const retried: string[] = [];
  const rows = EARS_DOWNLOADING.map((r) => (r.id === 'chatterbox' ? { ...r, state: 'failed' as const, error: 'The disk is full.' } : r));
  let view!: TestRenderer.ReactTestRenderer;
  act(() => { view = TestRenderer.create(<DownloadsList rows={rows} onRetry={(id) => retried.push(id)} />); });
  const items = view.root.findAll((n) => n.type === 'li');
  assert.deepEqual(items.map((li) => li.findAll((n) => typeof n.type === 'string' && (n.type === 'span' || n.type === 'button')).map((n) => n.children.join(''))), [
    ['Listening', '104 MB', 'Ready'],
    ['Nemotron Unified', '744 MB', '50%'],
    ['Kitten', '147 MB', 'Waiting'],
    ['Chatterbox', '3.5 GB', 'Retry', 'The disk is full.'],
  ]);
  const buttons = view.root.findAll((n) => n.type === 'button');
  assert.equal(buttons.length, 1);
  act(() => buttons[0].props.onClick());
  assert.deepEqual(retried, ['chatterbox']);
  assert.equal(view.root.findAll((n) => n.type === 'ul').length, 3, 'three groups, no headings');
  assert.equal(view.root.findAll((n) => /^h\d$/.test(String(n.type))).length, 0);
});

test('the pill is nothing while the engine downloads nothing', () => {
  let view!: TestRenderer.ReactTestRenderer;
  act(() => { view = TestRenderer.create(<DownloadsPill rows={[]} onRetry={() => {}} />); });
  assert.equal(view.toJSON(), null);
});

test('an app install (setup’s other apps) says Installing, never a percent, and a failed one says so', () => {
  const app = (state: Row['state']) => row('app:codex', 'app', 'apps', state, 450e6, 0, 'Codex');
  assert.equal(stateWords(app('installing')), 'Installing');
  assert.equal(pillWords([app('installing')]), DOWNLOADS_COPY.installing);
  assert.equal(pillWords([app('failed')]), DOWNLOADS_COPY.downloadFailed);
  assert.equal(pillWords([...EARS_DOWNLOADING, app('installing')]), DOWNLOADS_COPY.downloading(47), 'the voice’s way stays the count');
  const spoken = EARS_DOWNLOADING.map((r) => ({ ...r, state: 'ready' as const }));
  assert.equal(pillWords([...spoken, app('installing')]), DOWNLOADS_COPY.installing);
  assert.equal(pillWords([...spoken, app('ready')]), DOWNLOADS_COPY.voiceReady);
});

test('a failed row shows its one plain reason beside Retry; a trace shows the log line; a good row shows none', () => {
  const rows: Row[] = [
    { ...row('chatterbox', 'voice', 'medium', 'failed', 3.5e9, 0, 'Chatterbox'), error: 'Not enough space on this machine.' },
    { ...row('fish', 'voice', 'large', 'failed', 20e9, 0, 'Fish'), error: 'Traceback (most recent call last):\n  File "/srv/x.py", line 1' },
    row('kitten', 'voice', 'small', 'ready', 147e6, 147e6, 'Kitten'),
  ];
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => { renderer = TestRenderer.create(<DownloadsList rows={rows} onRetry={() => {}} />); });
  const errors = renderer.root.findAll((n) => n.type === 'span' && n.props.className === 'fr-download-error');
  assert.deepEqual(errors.map((n) => n.children.join('')), ['Not enough space on this machine.', 'The engine has no short reason. Its log has the details.']);
  assert.equal(renderer.root.findAll((n) => n.type === 'button' && n.props.className === 'fr-download-retry').length, 2);
  act(() => renderer.unmount());
});
