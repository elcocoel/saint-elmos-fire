// The CLI update section in the model popover (Orca 1.4.309 NativeChatModelCliUpdatePrompt; ChatSettingsPicker.tsx
// CliUpdatePrompt, ModelChoiceList's `top`): the heading and the quiet rows, Update as the user's own press, Copy and
// Copied, Open as a link, the failure's details with Try again; the list's "no models match" held back while a gated
// model matches; and the page's client (packages/orca-client/src/cli-update.ts): the check it asks for.
import assert from 'node:assert/strict';
import test from 'node:test';

import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import { CliUpdatePrompt } from '../src/orca/components/native-chat/ChatSettingsPicker.tsx';
import { ModelChoiceList } from '@elmo/ui/orca/components/native-chat/ModelChoiceList.tsx';
import { readCliUpdate } from '@elmo/orca-client/cli-update.ts';
import {
  cliUpdateFailure,
  cliUpdatePromptView,
  resolveModelCliUpdatePrompt,
  type SessionCliUpdate,
} from '@elmo/orca-chat/generated/chat.js';

const ASTRA = [{ id: 'gpt-6.3-astra', name: 'GPT-6.3-Astra', minVersion: '0.173.0' }];
const session = (patch: Partial<SessionCliUpdate> = {}): SessionCliUpdate =>
  ({ agent: 'codex', models: ASTRA, runnable: true, manual: null, phase: 'idle', ...patch });
const viewOf = (cli: SessionCliUpdate) => cliUpdatePromptView(resolveModelCliUpdatePrompt(cli, new Set(), '')!, cli);
const texts = (node: TestRenderer.ReactTestInstance) =>
  node.findAll((n) => typeof n.type === 'string').map((n) => n.children.filter((c) => typeof c === 'string').join('')).join(' ');

test("the section: Orca's heading, the quiet rows, Update as the user's own press", () => {
  const runs: number[] = [];
  let root!: TestRenderer.ReactTestRenderer;
  act(() => {
    root = TestRenderer.create(<CliUpdatePrompt view={viewOf(session())} failure={null} onRun={() => runs.push(1)}
      onCopy={async () => true} />);
  });
  const text = texts(root.root);
  assert.ok(text.includes('Requires Codex CLI 0.173.0+'), text);
  const rows = root.root.findAll((n) => n.props['data-cli-update-model'] !== undefined && typeof n.type === 'string');
  assert.deepEqual(rows.map((row) => [row.props['data-cli-update-model'], row.props['aria-disabled']]), [['gpt-6.3-astra', 'true']]);
  const update = root.root.find((n) => n.type === 'button' && n.props.className === 'fm-cli-update-action');
  assert.equal(update.props['data-surface-human-only'], '');
  act(() => update.props.onClick({ stopPropagation() {} }));
  assert.deepEqual(runs, [1]);
});

test('Copy says Copied, Open is a link to the page, a running update waits', async () => {
  let root!: TestRenderer.ReactTestRenderer;
  const copied: string[] = [];
  act(() => {
    root = TestRenderer.create(<CliUpdatePrompt view={viewOf(session({ runnable: false, manual: { command: 'codex update' } }))}
      failure={null} onRun={() => {}} onCopy={async (command) => { copied.push(command); return true; }} />);
  });
  const copy = root.root.find((n) => n.type === 'button' && n.props.className === 'fm-cli-update-action');
  assert.equal(copy.props['data-surface-human-only'], undefined);
  await act(async () => { copy.props.onClick({ stopPropagation() {} }); });
  assert.deepEqual(copied, ['codex update']);
  assert.ok(texts(root.root).includes('Copied'));
  act(() => {
    root.update(<CliUpdatePrompt view={viewOf(session({ agent: 'dsh', runnable: false, manual: { url: 'https://example.com/dsh' } }))}
      failure={null} onRun={() => {}} onCopy={async () => true} />);
  });
  const link = root.root.find((n) => n.type === 'a');
  assert.deepEqual([link.props.href, link.props.target, link.props.children], ['https://example.com/dsh', '_blank', 'Open']);
  act(() => {
    root.update(<CliUpdatePrompt view={viewOf(session({ phase: 'running' }))} failure={null} onRun={() => {}} onCopy={async () => true} />);
  });
  const waiting = root.root.find((n) => n.type === 'button' && n.props.className === 'fm-cli-update-action');
  assert.equal(waiting.props.disabled, true);
  assert.ok(texts(root.root).includes('Updating…'));
});

test("a failed run: Retry, then the failure's button opens Orca's words and Try again", () => {
  const runs: number[] = [];
  const failure = cliUpdateFailure('codex', { phase: 'failed', output: 'EACCES', command: 'codex update' },
    { agent: 'codex', installedVersion: '0.150.0', latestVersion: '0.180.0', command: 'codex update', runnable: true });
  let root!: TestRenderer.ReactTestRenderer;
  act(() => {
    root = TestRenderer.create(<CliUpdatePrompt view={viewOf(session({ phase: 'failed' }))} failure={failure}
      onRun={() => runs.push(1)} onCopy={async () => true} />);
  });
  assert.ok(texts(root.root).includes('Retry'));
  const open = root.root.find((n) => n.type === 'button' && n.props['aria-label'] === 'Update failed: view error');
  act(() => open.props.onClick({ stopPropagation() {} }));
  const text = texts(root.root);
  assert.ok(text.includes("Couldn't update Codex CLI") && text.includes('EACCES'), text);
  const again = root.root.find((n) => n.type === 'button' && n.props.children === 'Try again');
  assert.equal(again.props['data-surface-human-only'], '');
  act(() => again.props.onClick({ stopPropagation() {} }));
  assert.deepEqual(runs, [1]);
});

test("the list's top: while the section shows, \"No matches\" does not; without it, nothing changes", () => {
  let root!: TestRenderer.ReactTestRenderer;
  const models = [{ id: 'gpt-6.1-sol', label: 'GPT-6.1-Sol', description: null, isDefault: true, efforts: [], defaultEffort: null }];
  act(() => {
    root = TestRenderer.create(<ModelChoiceList models={models} current="gpt-6.1-sol" top={(query) => query === 'gpt-6.3' ? <i>gated</i> : null} />);
  });
  const search = root.root.find((n) => n.type === 'input');
  act(() => search.props.onChange({ target: { value: 'gpt-6.3' } }));
  assert.ok(texts(root.root).includes('gated') && !texts(root.root).includes('No matches'), texts(root.root));
  act(() => search.props.onChange({ target: { value: 'nothing' } }));
  assert.ok(!texts(root.root).includes('gated') && texts(root.root).includes('No matches'), texts(root.root));
});

test('the client asks the engine about one agent, refreshing the model list as Orca does on open', async () => {
  const asked: string[] = [];
  const was = globalThis.fetch;
  globalThis.fetch = (async (url: string) => {
    asked.push(url);
    return new Response(JSON.stringify({ updates: [], current: ['codex'] }), { status: 200 });
  }) as typeof fetch;
  try {
    assert.deepEqual(await readCliUpdate('chat-1', 'codex'), { updates: [], current: ['codex'] });
    await readCliUpdate('chat-1', 'claude', false);
  } finally {
    globalThis.fetch = was;
  }
  assert.deepEqual(asked, ['/api/chats/chat-1/cli-update?agent=codex&refresh=true', '/api/chats/chat-1/cli-update?agent=claude']);
});
