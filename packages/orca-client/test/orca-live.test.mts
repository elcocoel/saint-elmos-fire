// Headless-Orca batch 1: the panel's lights from Orca's status stream, laid over the polled tree.
import assert from 'node:assert/strict';
import test from 'node:test';

import { applyLiveChildFrame, applyLiveFrame, attentionObservation, liveChat, liveConnection, liveTree, type LiveStatuses } from '../src/orca-live.ts';
import { crewLine, liveCrewRows, managerOf, mergeLiveCrew, type CrewSnapshot } from '../src/crew.ts';
import type { OrcaTree, TreeChat } from '../src/orca-tree.ts';

const row = (over: Partial<TreeChat> = {}): TreeChat => ({
  sessionId: 'codex_1', title: 'A chat', agent: 'codex', state: 'done', background: false, outcome: 'success',
  lastActiveAt: 1000, selectable: true, ...over,
});

test('working, attention and idle light the row at once', () => {
  assert.equal(liveChat(row(), { sessionId: 'codex_1', status: 'working', statusStartedAt: 2000 }).state, 'working');
  assert.equal(liveChat(row(), { sessionId: 'codex_1', status: 'working', statusStartedAt: 2000 }).lastActiveAt, 2000);
  assert.equal(liveChat(row({ state: 'working' }), { sessionId: 'codex_1', status: 'attention' }).state, 'blocked');
  // Only the tab state tells a question from a permission: a row that already says waiting keeps it.
  assert.equal(liveChat(row({ state: 'waiting' }), { sessionId: 'codex_1', status: 'attention' }).state, 'waiting');
  const failed = liveChat(row({ state: 'working' }), { sessionId: 'codex_1', status: 'idle', turnOutcome: 'failure' });
  assert.equal(failed.state, 'done');
  assert.equal(failed.outcome, 'failure');
  assert.equal(liveChat(row({ state: 'working' }), { sessionId: 'codex_1', status: 'idle' }).state, 'idle');
  assert.equal(liveChat(row({ state: 'done' }), { sessionId: 'codex_1', status: 'idle' }).state, 'done');
});

test('the existing mark receives the live tool name and the pending request type', () => {
  const working = liveChat(row(), { sessionId: 'codex_1', status: 'working', toolName: 'Read file' });
  assert.equal(working.liveActivityDetail, 'Read file');
  const attention = { sessionId: 'codex_1', status: 'attention' } as const;
  for (const [kind, state, detail] of [['question', 'waiting', 'Question'], ['approval', 'blocked', 'Approval']]) {
    const next = liveChat(working, attention, [{ itemId: 'request', revision: 1, body: { kind } }]);
    assert.equal(next.state, state);
    assert.equal(next.liveActivityDetail, detail);
  }
});

test('no record, or no status, leaves the row as polled (the same object)', () => {
  const chat = row();
  assert.equal(liveChat(chat, undefined), chat);
  assert.equal(liveChat(chat, { sessionId: 'codex_1', status: null }), chat);
  assert.equal(liveChat(chat, { sessionId: 'codex_1', status: 'idle', turnOutcome: 'success', statusStartedAt: 1000 }), chat);
});

const tree: OrcaTree = {
  capturedAt: 1, selected: null, live: true,
  projects: [{
    id: 'p', name: 'P', lastActiveAt: 1,
    workspaces: [{
      id: 'w', name: 'W', status: null, lastActivityAt: null, unread: false, pinned: false, unregistered: false,
      chats: [row(), row({ sessionId: 'claude_2', agent: 'claude' })],
      children: [{
        id: 'w2', name: 'W2', status: null, lastActivityAt: null, unread: false, pinned: false, unregistered: false,
        chats: [row({ sessionId: 'nested' })],
      }],
      hidden: [row({ sessionId: 'hid' })],
    }],
  }],
};

test('the tree takes each record, nested and hidden rows included; nothing new when nothing changed', () => {
  const statuses: LiveStatuses = new Map([
    ['claude_2', { sessionId: 'claude_2', status: 'working' }],
    ['nested', { sessionId: 'nested', status: 'attention' }],
    ['hid', { sessionId: 'hid', status: 'working' }],
  ]);
  const lit = liveTree(tree, statuses)!;
  const ws = lit.projects[0].workspaces[0];
  assert.equal(ws.chats[0], tree.projects[0].workspaces[0].chats[0]);
  assert.equal(ws.chats[1].state, 'working');
  assert.equal(ws.children![0].chats[0].state, 'blocked');
  assert.equal(ws.hidden![0].state, 'working');
  assert.equal(liveTree(tree, new Map()), tree);
  assert.equal(liveTree(tree, new Map([['codex_1', { sessionId: 'codex_1', status: 'idle', turnOutcome: 'success' }]])), tree);
  assert.equal(liveTree(null, statuses), null);
});

test('frames: the first is the whole state, then replace or merge, and a restart empties it', () => {
  let s: LiveStatuses = new Map();
  s = applyLiveFrame(s, { type: 'state', status: { a: { sessionId: 'a', status: 'idle' } } });
  assert.deepEqual([...s.keys()], ['a']);
  s = applyLiveFrame(s, { type: 'status', replace: false, sessions: { b: { sessionId: 'b', status: 'working' } } });
  assert.deepEqual([...s.keys()].sort(), ['a', 'b']);
  s = applyLiveFrame(s, { type: 'status', replace: true, sessions: { c: { sessionId: 'c', status: 'working' } } });
  assert.deepEqual([...s.keys()], ['c']);
  const same = applyLiveFrame(s, { type: 'chat' });
  assert.equal(same, s);
  assert.equal(applyLiveFrame(s, { type: 'runtime', restarted: true }).size, 0);
});

test('only acknowledges a new view or a newly observed attention event', () => {
  const cursor = { epoch: 'j', sequence: 4 };
  const mark = { epoch: 'j', sequence: 6 };
  assert.equal(attentionObservation(cursor, undefined, false), null);
  assert.equal(attentionObservation(cursor, undefined, true), cursor);
  assert.equal(attentionObservation(cursor, mark, true), null);
  assert.equal(attentionObservation(mark, mark, true), mark);
});

test('a child-only publication updates one chat and a cleared or closed stream drops the roster', () => {
  const roster = { state: 'monitoring' as const, tasks: [{ id: 'child', kind: 'agent', state: 'working' }] };
  const first = applyLiveChildFrame({}, { type: 'chat', replace: true, chat: { sessionId: 'a', backgroundTasks: roster } });
  assert.equal(first.a, roster);
  const next = applyLiveChildFrame(first, { type: 'chat', sessionId: 'b', backgroundTasks: roster });
  assert.equal(applyLiveChildFrame(next, { type: 'chat', sessionId: 'a' }), next);
  assert.deepEqual(applyLiveChildFrame(next, { type: 'chat', sessionId: 'a', backgroundTasks: null }), { b: roster });
  assert.deepEqual(applyLiveChildFrame(next, { type: 'stream', key: 'chat:b', state: 'down' }), { a: roster });
  assert.deepEqual(applyLiveChildFrame(next, { type: 'runtime', restarted: true }), {});
});

test('a live Crew snapshot supersedes polled home rows while keeping unrelated user rows', () => {
  const manager = { partyKey: 'm', role: 'manager' as const, status: 'done', label: 'Manager', agentKind: 'codex', openTarget: { kind: 'chat' as const, sessionId: 'm' } };
  const worker = { partyKey: 'w', role: 'worker' as const, status: 'working', label: 'Worker', agentKind: 'codex', openTarget: { kind: 'chat' as const, sessionId: 'w' }, task: { title: 'Verify rows', state: 'dispatched' } };
  const polled = { m: { status: 'ok' as const, role: 'manager' as const, sections: { managedBy: [], managing: [{ ...worker, partyKey: 'other', openTarget: undefined, source: 'user' as const }], talkingWith: [] } } };
  const live = { m: { status: 'ok' as const, sections: { managedBy: [], managing: [worker], talkingWith: [] } }, w: { status: 'ok' as const, sections: { managedBy: [manager], managing: [], talkingWith: [] } } };
  assert.equal(mergeLiveCrew(polled, {}), polled);
  const merged = mergeLiveCrew(polled, live)!;
  assert.equal(managerOf(merged.w), 'm');
  const coordinatorOnly = mergeLiveCrew(null, { m: live.m })!;
  assert.equal(managerOf(coordinatorOnly.w), 'm', 'a newly dispatched row nests before the next SQLite read');
  assert.equal(coordinatorOnly.w?.sections.managedBy[0]?.task?.title, 'Verify rows');
  assert.deepEqual(merged.m?.sections.managing.map((row) => row.partyKey), ['w', 'other']);
  assert.equal(liveCrewRows(live).get('w'), worker);
});

test("Orca's connection: up from a status snapshot, down from a closed or failed status stream or a new runtime", () => {
  assert.equal(liveConnection(undefined, { type: 'state', connected: true, streams: { status: 'open' } }), true);
  assert.equal(liveConnection(undefined, { type: 'state', connected: true, streams: { status: 'closed' } }), false);
  assert.equal(liveConnection(true, { type: 'stream', key: 'status', state: 'closed' }), false);
  assert.equal(liveConnection(true, { type: 'stream', key: 'status', state: 'down' }), false);
  assert.equal(liveConnection(true, { type: 'stream', key: 'tabs', state: 'down' }), true, 'another stream says nothing');
  assert.equal(liveConnection(false, { type: 'stream', key: 'status', state: 'open' }), false, 'an open stream is not yet an answer');
  assert.equal(liveConnection(false, { type: 'status', replace: false, sessions: {} }), false);
  assert.equal(liveConnection(false, { type: 'status', replace: true, sessions: {} }), true);
  assert.equal(liveConnection(true, { type: 'runtime', runtimeId: 'second', restarted: true }), false);
});

test("a crew's words name Orca for Orca's own chats only", () => {
  const lead = (sessionId: string) => ({ role: 'manager', sections: { managedBy: [], talkingWith: [], managing: [
    { partyKey: sessionId, role: 'worker', label: 'Count', agentKind: 'codex', status: 'idle', source: 'home', openTarget: { kind: 'chat', sessionId } }] } }) as unknown as CrewSnapshot;
  assert.equal(crewLine(lead('codex_w1'), () => null), 'Coordinator · 1 worker · from Orca');
  assert.equal(crewLine(lead('someapp~w1'), () => null), 'Coordinator · 1 worker');
});
