// Orca's Agent Session History pop up, where a bot's chat that really ended opens (src/SessionHistory.tsx), and an
// Orca bot's Home tab asking before it closes (composer-voice ChatTabGroup's closeAsking).
import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

register('data:text/javascript,' + encodeURIComponent(
  "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
));
const { SessionHistory, historyInScope, lastLine } = await import('../src/SessionHistory.tsx');
const { closeAsking } = await import('../../composer-voice/src/ChatTabGroup.tsx');

const NOW = 1_796_920_000_000;
const row = (sessionId: string, workspaceId: string, place: string, extra = {}) => ({ sessionId, workspaceId, place, title: sessionId,
  agent: 'codex', messageCount: 2, updatedAt: NOW - 60_000, open: false, messages: [{ role: 'user' as const, text: 'Start' },
    { role: 'assistant' as const, text: 'Done.' }], ...extra });
const ROWS = [row('ended', 'folder:scout', 'bots/scout'), row('home', 'folder:scout', 'bots/scout'),
  row('ledger', 'folder:ledger', 'bots/ledger'), row('repo-chat', 'repo::main', 'repo/main')];

test('Workspace shows the chat\'s own folder, Project its group, All everything; a search narrows it', () => {
  const focus = ROWS[0];
  assert.deepEqual(historyInScope(ROWS, focus, 'workspace', '').map((r) => r.sessionId), ['ended', 'home']);
  assert.deepEqual(historyInScope(ROWS, focus, 'project', '').map((r) => r.sessionId), ['ended', 'home', 'ledger']);
  assert.equal(historyInScope(ROWS, focus, 'all', '').length, 4);
  assert.deepEqual(historyInScope(ROWS, focus, 'all', 'repo').map((r) => r.sessionId), ['repo-chat']);
  assert.equal(lastLine(ROWS[0]), 'Agent: Done.');
});

test('the pop up lists the sessions by where they ran, the ended chat selected; Enter and a click open it', async () => {
  const opened: string[] = [];
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(<SessionHistory focus="ended" now={NOW} load={async () => ROWS} onOpen={(id) => opened.push(id)} />);
  });
  const options = renderer.root.findAll((node) => node.props.role === 'option');
  assert.deepEqual(options.map((o) => o.props['data-history-session']), ['ended', 'home']);
  assert.equal(options[0]!.props['aria-selected'], true);
  act(() => options[1]!.props.onClick());
  const box = renderer.root.find((node) => node.props.className === 'fm-history');
  act(() => box.props.onKeyDown({ key: 'Enter', preventDefault() {} }));
  assert.deepEqual(opened, ['home', 'ended']);
});

test("closing a bot's Home asks first; any other tab closes at once", () => {
  const closed: string[] = [];
  const asked: string[] = [];
  const close = closeAsking([{ id: 'home', askBeforeClose: true }, { id: 'side' }] as never, (id) => closed.push(id),
    (confirm) => { asked.push('ask'); confirm(); });
  close!('side');
  close!('home');
  assert.deepEqual(asked, ['ask']);
  assert.deepEqual(closed, ['side', 'home']);
});
