// HUD v1: which chats the HUD's list offers and in what order (src/chat-picker.ts), and when the HUD stays
// shown (src/timing.ts hudLive).
import assert from 'node:assert/strict';
import test from 'node:test';
import type { OrcaTree, TreeChat } from '@elmo/orca-client/orca-tree';
import type { Crew, CrewSnapshot } from '@elmo/orca-client/crew';
import { matchRows, pickerLists } from '../src/chat-picker.ts';
import { hudLive } from '../src/timing.ts';

const chat = (sessionId: string, title: string, state: TreeChat['state'], lastActiveAt: number, extra: Partial<TreeChat> = {}): TreeChat => ({
  sessionId, title, agent: 'codex', state, background: false, outcome: null, lastActiveAt, selectable: true, ...extra,
});

function tree(workspaces: Record<string, TreeChat[]>, bot?: string): OrcaTree {
  return {
    capturedAt: 0, selected: null,
    projects: [{ id: 'p', name: 'Project', lastActiveAt: 0, workspaces: Object.entries(workspaces).map(([name, chats]) => ({
      id: name, name, status: null, lastActivityAt: null, unread: false, pinned: false, unregistered: false, chats,
      ...(bot ? { bot: { id: bot, name: bot, agent: null, paused: false, homeChat: null, avatar: { kind: 'initial', color: 'red' }, status: 'active', line: null } } : {}),
    })) }],
  } as OrcaTree;
}

const worker = { status: 'ok', role: 'worker', sections: { managedBy: [], managing: [], talkingWith: [] } } as CrewSnapshot;

test('the user\'s chats: workers left out unless the user talked in them; live first, then the user\'s last message', () => {
  const orca = tree({
    Fire: [chat('a', 'Notebook', 'done', 50), chat('coord', 'Coordinator', 'done', 90), chat('w1', 'Worker one', 'working', 99),
      chat('w2', 'Worker two', 'done', 10), chat('ro', 'Read only', 'done', 100, { selectable: false })],
    Docs: [chat('r', 'Release notes', 'waiting', 1)],
  });
  const hermes = tree({ Home: [chat('hermes~h', 'Morning brief', 'idle', 70)] }, 'Hermes');
  const crew: Crew = { w1: worker, w2: worker };
  const turns = { a: 2_000, w2: 3_000, coord: 1_000 };
  const { mine, active } = pickerLists([orca, hermes], crew, turns);
  assert.deepEqual(mine.map(r => r.id), ['r', 'w2', 'a', 'coord', 'hermes~h']);
  assert.deepEqual(active.map(r => r.id), ['r', 'w1']); // needs the user first, workers included
  assert.deepEqual(mine.map(r => [r.where, r.stateWord]), [['Docs', 'Needs you'], ['Fire', 'Done'], ['Fire', 'Done'], ['Fire', 'Done'], ['Hermes', '']]);
});

test('a chat listed twice counts once; a failed turn says so', () => {
  const orca = tree({ Fire: [chat('a', 'Notebook', 'done', 1, { outcome: 'failure' }), chat('a', 'Notebook', 'done', 1)] });
  const { mine } = pickerLists([orca, orca], null, {});
  assert.deepEqual(mine.map(r => [r.id, r.stateWord]), [['a', 'Failed']]);
});

test('every typed word is in the name or where the chat lives', () => {
  const { mine } = pickerLists([tree({ Fire: [chat('a', 'Notebook', 'done', 2), chat('b', 'Release notes', 'done', 1)], Docs: [chat('c', 'Plan', 'done', 0)] })], null, {});
  assert.deepEqual(matchRows(mine, 'bo').map(r => r.id), ['a']);
  assert.deepEqual(matchRows(mine, 'no').map(r => r.id), ['a', 'b']);
  assert.deepEqual(matchRows(mine, 'docs pl').map(r => r.id), ['c']);
  assert.equal(matchRows(mine, '  ').length, 3);
});

test('the HUD stays while it hears the user, while the agent works and while the reply is spoken', () => {
  const quiet = { sending: false, agentLiveState: 'quiet', audioInterruptEndpoint: null };
  assert.equal(hudLive(quiet), false);
  assert.equal(hudLive({ ...quiet, agentLiveState: null }), false);
  for (const state of ['starting', 'speaking', 'stopping', 'stop']) assert.equal(hudLive({ ...quiet, agentLiveState: state }), true, state);
  assert.equal(hudLive({ ...quiet, sending: true }), true);
  assert.equal(hudLive({ ...quiet, audioInterruptEndpoint: 'orca' }), true);
});
