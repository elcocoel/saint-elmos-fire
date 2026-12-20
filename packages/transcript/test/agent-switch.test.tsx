// Agent switching in the model popover (Orca 1.4.309 NativeChatHarnessSwitcherPopover, AgentPickerAgentRail,
// HarnessPendingSwitchNotice; packages/transcript/src/orca/components/native-chat/ChatSettingsPicker.tsx): the rail,
// another agent's models and effort as a pick for the next message, the pending line and its Cancel, the trigger's words
// while a pick waits; and the page's client for the engine's pick (packages/orca-client/src/agent-pick.ts).
import assert from 'node:assert/strict';
import test from 'node:test';

import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import {
  AgentRail,
  PendingSwitchNotice,
  PickedAgentPanel,
  pickedTriggerCopy,
} from '../src/orca/components/native-chat/ChatSettingsPicker.tsx';
import { readAgentSwitchChoices, setAgentPick, type AgentPick, type AgentPickRequest } from '@elmo/orca-client/agent-pick.ts';
import type { ModelChoice } from '@elmo/orca-client/chat-lifecycle-api.ts';

const PICK: AgentPick = { agent: 'claude', options: { model: 'opus', effort: 'high' }, modelLabel: 'Opus 5.5', pickedFromAgent: 'codex' };
const MODELS: ModelChoice[] = [
  { id: 'opus', label: 'Opus 5.5', description: 'Most capable', isDefault: false,
    efforts: [{ value: 'low', label: 'Low' }, { value: 'high', label: 'High' }], defaultEffort: 'high' },
  { id: 'sonnet', label: 'Sonnet 5.5', description: null, isDefault: true, efforts: [], defaultEffort: null },
];

function texts(node: TestRenderer.ReactTestInstance): string {
  return node.findAll((n) => typeof n.type === 'string').map((n) => n.children.filter((c) => typeof c === 'string').join('')).join(' ');
}

test("the trigger while a pick waits: the picked model's name, its effort, the agent in the title, Orca's pending line", () => {
  assert.deepEqual(pickedTriggerCopy(PICK), {
    label: 'Opus 5.5', facts: ['high'], title: 'Opus 5.5 · Claude · high', description: 'Switches to Claude for your next message',
  });
  assert.deepEqual(pickedTriggerCopy({ agent: 'gemini', pickedFromAgent: 'codex' }), {
    label: 'Gemini', facts: [], title: 'Gemini', description: 'Switches to Gemini for your next message',
  });
});

test('the rail: one tab per agent named by Orca, the browsed one selected, arrows move, a click only browses', () => {
  const browsed: string[] = [];
  let root!: TestRenderer.ReactTestRenderer;
  act(() => {
    root = TestRenderer.create(<AgentRail agents={['codex', 'claude', 'gemini']} browsed="codex" running="codex" picked="claude"
      disabled={false} onBrowse={(agent) => browsed.push(agent)} />);
  });
  const tabs = root.root.findAll((n) => n.type === 'button' && n.props.role === 'tab');
  assert.deepEqual(tabs.map((tab) => tab.props['aria-label']), ['Codex', 'Claude', 'Gemini']);
  assert.deepEqual(tabs.map((tab) => tab.props['aria-selected']), [true, false, false]);
  assert.deepEqual(tabs.map((tab) => tab.props.tabIndex), [0, -1, -1]);
  assert.equal(tabs[1]!.props['data-picked'], true);
  act(() => tabs[2]!.props.onClick());
  assert.deepEqual(browsed, ['gemini']);
});

test("another agent's pane: a model pick waits for the next message and stays open; an effort pick stays open", async () => {
  const picks: AgentPickRequest[] = [];
  let closed = 0;
  let root!: TestRenderer.ReactTestRenderer;
  act(() => {
    root = TestRenderer.create(<PickedAgentPanel agent="claude" models={MODELS} pick={null} busy={false}
      onPick={async (request) => { picks.push(request); }} onClose={() => { closed += 1; }} />);
  });
  const sonnet = root.root.findAll((n) => n.type === 'button' && texts(n).includes('Sonnet 5.5'))[0]!;
  await act(async () => sonnet.props.onClick());
  assert.deepEqual(picks, [{ agent: 'claude', options: { model: 'sonnet' }, modelLabel: 'Sonnet 5.5' }]);
  assert.equal(closed, 0);
  // With Opus picked, its efforts show on its row; a level leaves the picker open.
  act(() => root.update(<PickedAgentPanel agent="claude" models={MODELS} pick={PICK} busy={false}
    onPick={async (request) => { picks.push(request); }} onClose={() => { closed += 1; }} />));
  const row = root.root.find((n) => n.props.className === 'fm-model-row' && n.props['data-current'] === 'true');
  assert.match(texts(row), /Opus 5\.5/);
  const effort = row.findByProps({ 'aria-label': 'Effort' });
  assert.deepEqual(effort.findAllByType('option').map((o) => texts(o)), ['Low', 'High']);
  await act(async () => effort.props.onChange({ target: { value: 'low' } }));
  assert.deepEqual(picks.at(-1), { agent: 'claude', options: { model: 'opus', effort: 'low' }, modelLabel: 'Opus 5.5' });
  assert.equal(closed, 0);
});

test("the pending line: Orca's words and a Cancel; nothing without a pick", () => {
  let cancelled = 0;
  let root!: TestRenderer.ReactTestRenderer;
  act(() => { root = TestRenderer.create(<PendingSwitchNotice pick={PICK} busy={false} onCancel={() => { cancelled += 1; }} />); });
  assert.match(texts(root.root), /Switches to Claude for your next message/);
  act(() => root.root.findByType('button').props.onClick());
  assert.equal(cancelled, 1);
  act(() => root.update(<PendingSwitchNotice pick={null} busy={false} onCancel={() => {}} />));
  assert.equal(root.toJSON(), null);
});

test("the client: the popover's read names the agents; a pick posts Orca's fields", async () => {
  const calls: { url: string; init?: RequestInit }[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const body = init?.method === 'POST'
      ? { activeAgent: 'codex', pick: { ...JSON.parse(String(init.body)), pickedFromAgent: 'codex' } }
      : { supported: true, activeAgent: 'codex', pick: null, worktree: 'repo::/w', agents: ['codex', 'claude', 7] };
    return new Response(JSON.stringify(body), { status: 200 });
  }) as typeof fetch;
  try {
    const choices = await readAgentSwitchChoices('chat 1');
    assert.deepEqual(choices, { activeAgent: 'codex', pick: null, supported: true, worktree: 'repo::/w', agents: ['codex', 'claude'] });
    assert.equal(calls[0]!.url, '/api/chats/chat%201/agent-pick?agents=true');
    const state = await setAgentPick('chat 1', { agent: 'claude', options: { model: 'opus' }, modelLabel: 'Opus 5.5' });
    assert.equal(calls[1]!.init?.method, 'POST');
    assert.deepEqual(JSON.parse(String(calls[1]!.init?.body)), { agent: 'claude', options: { model: 'opus' }, modelLabel: 'Opus 5.5' });
    assert.deepEqual(state.pick, { agent: 'claude', options: { model: 'opus' }, modelLabel: 'Opus 5.5', pickedFromAgent: 'codex' });
  } finally {
    globalThis.fetch = original;
  }
});
