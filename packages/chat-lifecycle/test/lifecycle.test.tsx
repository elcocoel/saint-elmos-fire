// Companion tests: close, reopen, start and open-in-Orca in the panel,
// and their client (packages/chat-lifecycle/src/).
import assert from 'node:assert/strict';
import test from 'node:test';

import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import { OrcaPanel } from '@elmo/side-pane/OrcaPanel.tsx';
import type { OrcaTree, TreeChat } from '@elmo/orca-client/orca-tree.ts';
import { LifecycleContext, type ChatLifecycle } from '../src/lifecycle-context.ts';
import {
  CloseNeedsConfirm,
  closeChat,
  isBusy,
  openInOrca,
  startChat,
} from '@elmo/orca-client/chat-lifecycle-api.ts';

const NOW = 1794785437832;
const H = 3_600_000;
const chat = (sessionId: string, extra: Partial<TreeChat> = {}): TreeChat => ({
  sessionId, title: `Title ${sessionId}`, agent: sessionId.split('_')[0], state: 'done', background: false,
  outcome: 'success', lastActiveAt: NOW - H, selectable: true, ...extra,
});
const closed = (sessionId: string, selectable = true) => ({
  sessionId, title: `Closed ${sessionId}`, agent: 'opencode', model: null, lastActiveAt: NOW - 5 * H, messageCount: 4, selectable,
});
const TREE: OrcaTree = {
  capturedAt: NOW,
  selected: null,
  projects: [{
    id: 'p1', name: 'Fire', lastActiveAt: NOW, workspaces: [
      { id: 'repo::/w1', name: 'Fire', status: null, lastActivityAt: null, unread: false, pinned: false, unregistered: false,
        chats: [chat('opencode_open')], closed: [closed('opencode_gone'), closed('claude_locked', false)] },
      { id: 'repo::/w2', name: 'only-closed', status: null, lastActivityAt: null, unread: false, pinned: false, unregistered: false,
        chats: [], closed: [closed('codex_quiet')] },
      { id: 'other::/gone', name: 'build', status: null, lastActivityAt: null, unread: false, pinned: false, unregistered: true,
        hiddenInOrca: true, chats: [chat('claude_orphan', { hiddenInOrca: true })] },
    ],
  }],
};

function render(lifecycle: ChatLifecycle | null) {
  let renderer!: TestRenderer.ReactTestRenderer;
  const panel = <OrcaPanel tree={TREE} error={null} selectedId={null} onSelect={() => {}} />;
  act(() => {
    renderer = TestRenderer.create(lifecycle ? <LifecycleContext.Provider value={lifecycle}>{panel}</LifecycleContext.Provider> : panel);
  });
  const all = (pred: (n: TestRenderer.ReactTestInstance) => boolean) => renderer.root.findAll(pred);
  return { renderer, all };
}

function recorder() {
  const calls: string[] = [];
  const lifecycle: ChatLifecycle = {
    requestClose: (id) => calls.push(`close:${id}`),
    reopen: (id) => calls.push(`reopen:${id}`),
    startIn: (target) => calls.push(`start:${target.worktreeId}:${target.preferAgent}`),
    openInOrca: (action, target) => calls.push(`orca:${action}:${target?.worktree ?? ''}`),
    pending: new Set(),
  };
  return { calls, lifecycle };
}

const click = (node: TestRenderer.ReactTestInstance) =>
  act(() => { node.props.onClick({ stopPropagation() {}, currentTarget: { blur() {}, parentElement: null } }); });

test('with the lifecycle: an (x) on selectable rows, workspace actions, a closed fold, hidden marks', () => {
  const { calls, lifecycle } = recorder();
  const { all } = render(lifecycle);
  // The row's (x) hides the chat (hide-not-stop.test.tsx); a provider without `hide` (this recorder) still gets
  // Orca's close, as before.
  const closeButtons = all((n) => n.type === 'button' && n.props['data-hide-session-id']);
  assert.deepEqual(closeButtons.map((b) => b.props['data-hide-session-id']).sort(), ['claude_orphan', 'opencode_open']);
  click(closeButtons.find((b) => b.props['data-hide-session-id'] === 'opencode_open')!);
  assert.deepEqual(calls, ['close:opencode_open']);

  // A workspace that holds only closed chats starts folded, and a folded workspace draws nothing under it: open it.
  assert.equal(all((n) => n.type === 'button' && /fm-row--closed-head/.test(n.props.className ?? '')).length, 1);
  for (const folded of all((n) => n.type === 'button' && /fm-row--workspace/.test(n.props.className ?? '') && n.props['aria-expanded'] === false)) click(folded);
  const heads = all((n) => n.type === 'button' && /fm-row--closed-head/.test(n.props.className ?? ''));
  assert.deepEqual(heads.map((h) => h.findByProps({ className: 'fm-label' }).children.join('')), ['2 closed', '1 closed']);
  assert.equal(all((n) => n.type === 'button' && n.props['data-closed-session-id']).length, 0, 'folded: not drawn');
  for (const head of heads) click(head);
  const closedRows = all((n) => n.type === 'button' && n.props['data-closed-session-id']);
  assert.deepEqual(closedRows.map((r) => r.props['data-closed-session-id']), ['opencode_gone', 'claude_locked', 'codex_quiet']);
  click(closedRows[0]);
  click(closedRows[1]); // outside the allowlist: nothing
  assert.deepEqual(calls.slice(1), ['reopen:opencode_gone']);
  assert.equal(closedRows[1].props['aria-disabled'], 'true');

  const newChat = all((n) => n.type === 'button' && n.props['aria-label'] === 'New chat in Fire');
  click(newChat[0]);
  assert.equal(calls.at(-1), 'start:repo::/w1:opencode');
  assert.equal(all((n) => n.type === 'button' && n.props['aria-label'] === 'New chat in build').length, 0); // not in Orca's lists

  assert.equal(all((n) => n.props['aria-label'] === 'hidden in Orca').length, 1);
  const buildRow = all((n) => n.type === 'button' && /fm-row--workspace/.test(n.props.className ?? '')
    && n.findAll((c) => c.props.className === 'fm-label').some((l) => l.children.join('').startsWith('build')))[0];
  assert.match(buildRow.findByProps({ className: 'fm-label' }).children.join(''), /hidden in Orca/);
});

test('without a provider the panel shows no lifecycle actions (as before)', () => {
  const { all } = render(null);
  assert.equal(all((n) => n.type === 'button' && n.props['data-hide-session-id']).length, 0);
  assert.equal(all((n) => n.type === 'button' && n.props['data-closed-session-id']).length, 0);
  assert.equal(all((n) => n.type === 'button' && /New chat in/.test(n.props['aria-label'] ?? '')).length, 0);
});

test('the client: a working chat needs a confirmed stop; open-in-Orca answers its line; start sends the choice', async () => {
  const sent: { url: string; body: unknown }[] = [];
  const fake = async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    sent.push({ url, body });
    if (url.endsWith('/close') && !body.stop) return new Response(JSON.stringify({ ok: false, needsConfirm: true, error: 'working' }), { status: 409 });
    if (url.endsWith('/close')) return new Response(JSON.stringify({ ok: true, stopped: true }));
    if (url === '/api/orca/open') return new Response(JSON.stringify({ ok: true, hint: 'Opening Orca: Settings is in its menu (⌘,).' }));
    if (url === '/api/workspaces/start') return new Response(JSON.stringify({ ok: true, sessionId: 'opencode_new' }));
    return new Response('{}', { status: 404 });
  };
  await assert.rejects(closeChat('opencode_x', false, fake), CloseNeedsConfirm);
  assert.deepEqual(await closeChat('opencode_x', true, fake), { stopped: true });
  assert.match(await openInOrca('settings', {}, fake), /^Opening Orca/);
  assert.equal(await startChat({ worktree: 'repo::/w1', agent: 'claude', model: 'claude-opus-5-5', effort: 'max' }, fake), 'opencode_new');
  assert.deepEqual(sent.at(-1)!.body, { worktree: 'repo::/w1', agent: 'claude', model: 'claude-opus-5-5', effort: 'max' });
  assert.ok(isBusy('working') && isBusy('blocked') && isBusy('waiting') && !isBusy('done') && !isBusy(null));
});
