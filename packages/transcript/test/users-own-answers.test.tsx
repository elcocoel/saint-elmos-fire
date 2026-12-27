// What the user alone presses in a chat: the answers on an approval or a question, and whether the app asks first (the
// permission list, ACP's Mode). Each sits under data-surface-human-only, so an agent's window controls see it and
// never press it (@elmo/surface/controls.ts); apps/fire/tests/e2e/approvals_are_yours_e2e.mjs drives the real tool.
import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';

import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

register(
  'data:text/javascript,' +
    encodeURIComponent(
      "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
    ),
);
const { OrcaApprovalCard } = await import('../src/orca/components/native-chat/prompts/OrcaApprovalCard.tsx');
const { OrcaQuestionCard } = await import('../src/orca/components/native-chat/prompts/OrcaQuestionCard.tsx');
const { OrcaQueuedMessageCard } = await import('../src/orca/components/native-chat/queue/OrcaQueuedMessageCard.tsx');
const { OrcaQueuedMessageList } = await import('../src/orca/components/native-chat/queue/OrcaQueuedMessageList.tsx');
const { AppPermissionList, ModelPanel, PermissionModeList } = await import('../src/orca/components/native-chat/ChatSettingsPicker.tsx');

/** The labels of the drawn buttons an agent could still press, and the choices of the selects it could still set. */
function openToAgents(element: React.ReactElement): string[] {
  let r!: TestRenderer.ReactTestRenderer;
  act(() => { r = TestRenderer.create(element, { createNodeMock: () => ({ getBoundingClientRect: () => ({ top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 }),
    scrollWidth: 0, clientWidth: 0, scrollHeight: 0, style: {}, value: '', closest: () => null, focus() {}, setSelectionRange() {}, addEventListener() {}, removeEventListener() {} }) }); });
  const marked = (n: TestRenderer.ReactTestInstance | null): boolean => !!n && (n.props['data-surface-human-only'] === '' || marked(n.parent));
  const words = (n: TestRenderer.ReactTestInstance | string): string => typeof n === 'string' ? n : n.children.map(words).join('');
  const buttons = r.root.findAll((n) => n.type === 'button' || n.type === 'select');
  assert.ok(buttons.length > 0);
  // A select's choices are each one an agent could set (controls.setValue).
  const open = buttons.filter((b) => !marked(b)).flatMap((b) => b.type === 'select'
    ? b.findAllByType('option').map((o) => words(o)) : [words(b) || String(b.props['aria-label'])]);
  act(() => r.unmount());
  return open;
}
const nothing = async () => {};

test("an approval's answers are the user's; withdrawing the request is not an answer", () => {
  const consent = { requestId: 'a', command: 'Run?', description: 'date', options: [{ value: 'allow', label: 'Allow' }, { value: 'deny', label: 'Deny' }] };
  assert.deepEqual(openToAgents(<OrcaApprovalCard consent={consent} onAnswer={nothing} onCancel={nothing} />), ['Cancel request']);
});

test("a plan's words are the user's, and so is sending them", () => {
  const consent = { requestId: 'plan', command: 'Finish planning?', description: 'Dig.', options: [{ value: 'allow', label: 'Yes' }, { value: 'deny', label: 'No' }] };
  let r!: TestRenderer.ReactTestRenderer;
  act(() => { r = TestRenderer.create(<OrcaApprovalCard consent={consent} plan="Dig." words={{ optionId: 'deny', wanted: false }} onAnswer={nothing} onWords={nothing} />); });
  const line = () => r.root.findByType('textarea');
  assert.equal(line().parent!.props['data-surface-human-only'], '');
  act(() => { line().props.onChange({ target: { value: 'Dig less' } }); });
  act(() => r.unmount());
  assert.deepEqual(openToAgents(<OrcaApprovalCard consent={consent} plan="Dig." words={{ optionId: 'deny', wanted: false }} onAnswer={nothing} onWords={nothing} />), []);
});

test("a question's answers are the user's", () => {
  const request = { itemId: 'q', revision: 1, body: { kind: 'question', question: 'Which?', freeTextQuestionId: 'other',
    options: [{ id: 'a', label: 'One' }, { id: 'b', label: 'Two' }] } };
  assert.deepEqual(openToAgents(<OrcaQuestionCard request={request} onAnswer={nothing} onCancel={nothing} />), []);
});

test('whether the app asks first is the user\'s', () => {
  const choices = [{ value: 'ask', label: 'Ask' }, { value: 'never', label: 'Never' }];
  assert.deepEqual(openToAgents(<PermissionModeList modes={['ask', 'full-access']} agent="claude" current="ask" disabled={false} onSelect={() => {}} />), []);
  assert.deepEqual(openToAgents(<AppPermissionList setting={{ key: 'permissions', title: 'Permissions', value: 'ask', editable: true, choices }} disabled={false} onSelect={() => {}} />), []);
  const options = { sessionId: 'gemini~x', agent: 'gemini', model: 'm', effort: null, fastMode: null, permissionMode: null, reportedPermissionMode: null,
    permissionModes: [], interactionMode: null, planSupported: false, models: [{ id: 'm', label: 'M', isDefault: true, efforts: [] }], context: null, permission: null,
    settings: [{ key: 'mode', title: 'Mode', value: 'default', editable: true, choices: [{ value: 'default', label: 'Default' }, { value: 'yolo', label: 'Yolo' }] },
      { key: 'speed', title: 'Speed', value: 'fast', editable: true, choices: [{ value: 'fast', label: 'Fast' }, { value: 'slow', label: 'Slow' }] }] };
  const open = openToAgents(<ModelPanel options={options} pending={null} onSet={() => {}} onClose={() => {}} />);
  assert.ok(!open.includes('Yolo') && open.includes('Slow'), open.join(', '));
});

test("a queued message is the user's to send, to steer, to edit and to let go on", () => {
  const card = { messageId: 'm', state: 'waiting', displayText: 'Sum up the day.' } as never;
  const row = (extra: object) => <OrcaQueuedMessageCard card={card} showsSteerShortcut={false} agentWorking onSteer={() => {}} onDelete={() => {}} {...extra} />;
  assert.deepEqual(openToAgents(row({})), ['Delete']);
  const editor = { messageId: 'm', text: 'x', change() {}, acquiring: false, saving: false, canSave: true, save() {}, cancel() {} };
  assert.deepEqual(openToAgents(row({ editor })), []);
  const controller = { cards: [card], queueCapable: true, clearCapable: true, pause: { reason: 'stopped' }, resume: async () => true, clear: async () => true,
    queuePending: null, pending: () => null, steer: nothing, remove: nothing, editCapable: false, editor: undefined, edit() {}, steerHead: undefined, isWorking: false };
  const open = openToAgents(<OrcaQueuedMessageList controller={controller} />);
  assert.ok(open.includes('Clear all') && !open.includes('Resume') && !open.includes('Send'), open.join(', '));
});
