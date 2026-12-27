import test from 'node:test';
import assert from 'node:assert/strict';
import { continuationModelSelection } from '../src/orca/components/agent-session-continuation/agent-session-continuation-selection.ts';
import { fetchHandoffModels } from '@elmo/orca-client/handoff-api.ts';

import { register } from 'node:module';
import { pathToFileURL } from 'node:url';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

const reactDom = pathToFileURL(`${process.cwd()}/node_modules/react-dom/index.js`).href;
register(
  'data:text/javascript,' +
    encodeURIComponent(
      [
        "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
        `export async function resolve(specifier, context, next) { return specifier === 'react-dom' ? { url: 'data:text/javascript,' + encodeURIComponent("import RD from '${reactDom}'; export const createPortal = (children) => children; export const flushSync = RD.flushSync; export default { ...RD, createPortal };"), shortCircuit: true } : next(specifier, context); }`,
      ].join('\n'),
    ),
);

Object.assign(globalThis, {
  document: { body: {}, addEventListener() {}, removeEventListener() {} },
  window: { setTimeout, clearTimeout },
});
const { AgentSessionContinuationDialog } = await import('../src/orca/components/agent-session-continuation/AgentSessionContinuationDialog.tsx');
const { ChoiceCard } = await import('@elmo/first-run/ChoiceCard.tsx');
const { ModelPicker } = await import('@elmo/transcript/orca/components/native-chat/ModelPicker.tsx');

const models = ['first', 'second'].map((id, i) => ({
  id, label: id, description: null, isDefault: i === 0,
  efforts: i ? [{ value: 'low', label: 'Low' }, { value: 'high', label: 'High' }] : [],
  defaultEffort: i ? 'low' : null,
}));

test('loads the workspace catalog in host order with the selected agent and folder', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const parsed = new URL(url, 'http://localhost');
    assert.equal(parsed.pathname, '/api/workspaces/models');
    assert.deepEqual(Object.fromEntries(parsed.searchParams), { worktree: 'repo::/my folder', agent: 'codex', handoff: 'true' });
    return Response.json({ models, defaultModel: 'second', defaultEffort: 'high' });
  });
  const catalog = await fetchHandoffModels('repo::/my folder', 'codex', new AbortController().signal);
  assert.deepEqual(catalog.models, models);
  const shown = continuationModelSelection(catalog, {});
  assert.equal(shown.model?.id, 'second');
  assert.equal(shown.effort, 'high');
  assert.deepEqual(shown.options, {});
});

test('only explicit, available options go to the new chat', () => {
  const unlisted = continuationModelSelection({ models, defaultModel: 'saved-elsewhere' }, {});
  assert.equal(unlisted.rows.at(-1)?.id, 'saved-elsewhere');
  assert.equal(unlisted.unlisted, 'saved-elsewhere');
  assert.deepEqual(unlisted.options, {});
  const catalog = { models, defaultModel: null };
  assert.equal(continuationModelSelection(catalog, {}).model, undefined);
  assert.equal(continuationModelSelection({ models: [] }, {}).model, undefined);
  assert.equal(continuationModelSelection({ models }, {}).model?.id, 'first');
  const pick = continuationModelSelection(catalog, { model: 'second' });
  assert.equal(pick.effort, 'low');
  assert.deepEqual(pick.options, { model: 'second' });
  assert.deepEqual(continuationModelSelection(catalog, { model: 'second', effort: 'high' }).options,
    { model: 'second', effort: 'high' });
  assert.deepEqual(continuationModelSelection(catalog, { model: 'first', effort: 'high' }).options, { model: 'first' });
  assert.deepEqual(continuationModelSelection(catalog, { model: 'removed', effort: 'high' }).options, {});
});

test('switching agents ignores a late catalog and starts the displayed model and effort', async (t) => {
  let settleOld!: () => void;
  const old = new Promise<void>(resolve => { settleOld = resolve; });
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const codex = new URL(url, 'http://localhost').searchParams.get('agent') === 'codex';
    if (codex) await old;
    return Response.json({ models, defaultModel: codex ? 'second' : 'first' });
  });
  const started: unknown[] = [];
  const request = { source: { sourceAgent: 'codex', capturedText: 'fixture context' },
    worktreeId: 'worktree', workspacePath: '/fixture', launchSource: 'test' };
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(<AgentSessionContinuationDialog open request={request} agents={['codex', 'claude']}
      onOpenChange={() => {}} onStart={async (agent, _prompt, options) => { started.push([agent, options]); return true; }} />);
  });
  try {
    const byClass = (name: string) => renderer.root.findAllByProps({ className: name }).filter(n => n.type === 'button');
    await act(async () => { byClass('fm-handoff-agent')[1].props.onClick(); });
    await act(async () => { settleOld(); });
    const rows = renderer.root.findAllByProps({ className: 'fm-handoff-agent-row' });
    const picker = () => renderer.root.findByType(ModelPicker).props;
    const pickers = () => rows.map(row => row.findAllByType(ModelPicker).length);
    assert.equal(renderer.root.findAllByProps({ className: 'fm-handoff-trigger' }).length, 0);
    assert.deepEqual(pickers(), [0, 1], 'the chosen agent’s row has the message box’s picker');
    assert.equal(picker().current, 'first');
    assert.deepEqual(picker().models.map((model: { id: string }) => model.id), ['first', 'second']);
    await act(async () => { picker().onChoose('second'); });
    assert.equal(picker().current, 'second');
    assert.equal(picker().effort.value, 'low');
    await act(async () => { picker().effort.onChoose('high'); });
    await act(async () => { byClass('fm-handoff-agent')[0].props.onClick(); });
    assert.deepEqual(pickers(), [1, 0]);
    assert.equal(picker().effort.value, 'low');
    await act(async () => { byClass('fm-handoff-agent')[1].props.onClick(); });
    assert.equal(picker().current, 'second');
    assert.equal(picker().effort.value, 'high');
    await act(async () => { byClass('fm-handoff-button fm-handoff-button--primary')[0].props.onClick(); });
    assert.deepEqual(started, [['claude', { model: 'second', effort: 'high' }]]);
  } finally {
    await act(async () => { renderer.unmount(); });
  }
});

test('uses the hand-off copy and shows the destination workspace and the chosen context', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ models: [] }));
  const request = { source: { sourceAgent: 'codex', sourceTitle: 'Saved conversation',
    capturedText: 'fixture context', transcriptPath: '/private/transcript' }, worktreeId: 'other',
  workspacePath: '/private/worktree', initialCwd: '/private/worktree', launchSource: 'test' };
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(<AgentSessionContinuationDialog open request={request} agents={['codex']}
      destination={{ name: 'Working copy', branch: 'experiment' }} onOpenChange={() => {}} onStart={async () => true} />);
  });
  try {
    const view = () => JSON.stringify(renderer.toJSON());
    // It speaks to a new agent: the user's to press, never an agent's (@elmo/surface/controls.ts).
    assert.equal(renderer.root.findAll((n) => n.type === 'button' && n.props['data-surface-human-only'] === '').length, 1);
    assert.match(view(), /Hand Off to Another Agent.*Start a fresh agent session from this stopping point\. The original session stays unchanged\..*Saved conversation.*Original agent: .*Codex.*Context.*Focused handoff \(Recommended\).*Uses the latest status.*Full session transcript.*Asks the new agent to read the complete saved session before continuing.*Starts in.*Working copy.*experiment.*Start new session/);
    assert.doesNotMatch(view(), /\/private\/|Configure Codex|Search models/);
    assert.equal(renderer.root.findAllByType('select').length, 0);
    const contexts = () => renderer.root.findAllByType(ChoiceCard).map((card) => card.props.chosen);
    assert.deepEqual(contexts(), [true, false]);
    await act(async () => { renderer.root.findAllByType(ChoiceCard)[1]!.findByType('button').props.onClick(); });
    assert.deepEqual(contexts(), [false, true]);
  } finally {
    await act(async () => { renderer.unmount(); });
  }
});

test('the hand-off and New chat offer an agent installed since they opened', async (t) => {
  const { NewChatDialog } = await import('../src/NewChatDialog.tsx');
  const { ASK_AGAIN_MS } = await import('@elmo/orca-client/ask-again.ts');
  const request = { source: { sourceAgent: 'codex', capturedText: 'fixture context' }, worktreeId: 'r::/w', workspacePath: '/w', launchSource: 'test' };
  for (const [dialog, none] of [
    [<AgentSessionContinuationDialog open request={request} agents={[]} onOpenChange={() => {}} onStart={async () => true} />, /No enabled agents were detected/],
    [<NewChatDialog target={{ worktreeId: 'r::/w', name: 'w' }} onClose={() => {}} onStarted={() => {}} />, /No chat agents are installed/],
  ] as const) {
    let agents: string[] = [];
    t.mock.timers.enable({ apis: ['setInterval'] });
    const net = t.mock.method(globalThis, 'fetch', async (url: string) =>
      Response.json(url.includes('/agents') ? { agents, defaultAgent: null } : { models: [] }));
    const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 20)); });
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => { renderer = TestRenderer.create(dialog); });
    await settle();
    const view = () => JSON.stringify(renderer.toJSON());
    assert.match(view(), none);
    agents = ['claude'];
    await act(async () => { t.mock.timers.tick(ASK_AGAIN_MS); });
    await settle();
    assert.doesNotMatch(view(), none);
    assert.equal(renderer.root.findAll((n) => n.props.role === 'radio' && n.props['aria-checked'] === true && n.props.className === 'fm-handoff-agent').length, 1, 'and it is picked');
    await act(async () => { renderer.unmount(); });
    net.mock.restore(); t.mock.timers.reset();
  }
});

test("a new chat's first message is the user's; Start stays an agent's to press", async (t) => {
  t.mock.method(globalThis, 'fetch', () => new Promise(() => {}));
  const { NewChatDialog } = await import('../src/NewChatDialog.tsx');
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => { renderer = TestRenderer.create(<NewChatDialog target={{ worktreeId: 'r::/w', name: 'w' }} onClose={() => {}} onStarted={() => {}} />); });
  const marked = renderer.root.findAll((n) => typeof n.type === 'string' && n.props['data-surface-human-only'] === '');
  assert.deepEqual(marked.map((n) => n.type), ['textarea']);
  await act(async () => { renderer.unmount(); });
});
