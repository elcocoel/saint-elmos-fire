// The approval card in the inter-agent card's language (OrcaApprovalCard.tsx), with Fire's consent
// card's behaviour: the request's own choices in its order, one answer at a time, "Answering…" on the primary while it
// goes, a failed answer leaves the card to answer again, and a request with no choices says so.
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
const { OrcaApprovalCard, approvalCardText } = await import('../src/orca/components/native-chat/prompts/OrcaApprovalCard.tsx');
const { pendingPlan, declineWords } = await import('../src/orca/shared/native-chat-edit-diff.ts');
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

/** Orca's Codex approval as Fire's engine hands it over (engine/fire_engine/app.py _consent_card). */
const CODEX = {
  requestId: 'orca:codex-prompt%3Aabc',
  command: 'Run a command?',
  description: "/bin/zsh -lc 'touch /tmp/x'",
  options: [
    { value: 'accept', label: 'Allow' },
    { value: 'cancel', label: 'Stop' },
  ],
};

// Text only (never a React node in an assert: its fiber graph has no end).
function textOf(node: TestRenderer.ReactTestInstance | string): string {
  return typeof node === 'string' ? node : node.children.map(textOf).join('');
}
const buttons = (r: TestRenderer.ReactTestRenderer) => r.root.findAll((n) => n.type === 'button');

test("the title is Orca's title and the detail its command line", () => {
  assert.deepEqual(approvalCardText(CODEX), { title: 'Run a command?', detail: "/bin/zsh -lc 'touch /tmp/x'" });
  assert.deepEqual(approvalCardText({ ...CODEX, description: 'Run a command?' }), { title: 'Run a command?', detail: null });
  assert.deepEqual(approvalCardText({ ...CODEX, command: '' }), { title: "/bin/zsh -lc 'touch /tmp/x'", detail: null });
});

test("the card draws the request's choices in order, Fire's marks, the first non-deny as the primary", () => {
  let r!: TestRenderer.ReactTestRenderer;
  act(() => { r = TestRenderer.create(<OrcaApprovalCard consent={{ ...CODEX, options: [{ value: 'deny', label: 'Deny' }, ...CODEX.options] }} onAnswer={() => {}} />); });
  const root = r.root.find((n) => n.type === 'div' && n.props['data-widget-body'] === 'consent-approval');
  assert.equal(String(root.props.className), 'fm-agent-card fm-approval-card');
  assert.equal(String(root.props['aria-label']), 'Run a command?');
  assert.deepEqual(buttons(r).map(textOf), ['Deny', 'Allow', 'Stop']);
  assert.deepEqual(buttons(r).map((b) => String(b.props['data-consent-choice'])), ['deny', 'accept', 'cancel']);
  assert.deepEqual(buttons(r).map((b) => String(b.props['data-primary'])), ['undefined', 'true', 'undefined']);
  assert.equal(textOf(r.root.find((n) => n.type === 'pre')), "/bin/zsh -lc 'touch /tmp/x'");
  act(() => r.unmount());
});

test('one answer at a time: the choice goes, the primary reads Answering…, a second press is ignored', async () => {
  const sent: string[] = [];
  let release!: () => void;
  const onAnswer = (choice: string) => { sent.push(choice); return new Promise<void>((resolve) => { release = resolve; }); };
  let r!: TestRenderer.ReactTestRenderer;
  act(() => { r = TestRenderer.create(<OrcaApprovalCard consent={CODEX} onAnswer={onAnswer} />); });
  await act(async () => { buttons(r)[0]!.props.onClick(); });
  assert.deepEqual(sent, ['accept']);
  assert.deepEqual(buttons(r).map(textOf), ['Answering…', 'Stop']);
  assert.deepEqual(buttons(r).map((b) => String(!!b.props.disabled)), ['true', 'true']);
  await act(async () => { buttons(r)[1]!.props.onClick(); });
  assert.deepEqual(sent, ['accept'], 'no second answer while one is on its way');
  await act(async () => { release(); });
  assert.deepEqual(buttons(r).map(textOf), ['Allow', 'Stop']);
  act(() => r.unmount());
});

test('a failed answer leaves the card to answer again', async () => {
  let calls = 0;
  const onAnswer = async () => { calls += 1; throw new Error('transport'); };
  let r!: TestRenderer.ReactTestRenderer;
  act(() => { r = TestRenderer.create(<OrcaApprovalCard consent={CODEX} onAnswer={onAnswer} />); });
  await act(async () => { buttons(r)[0]!.props.onClick(); });
  assert.deepEqual(buttons(r).map((b) => String(!!b.props.disabled)), ['false', 'false']);
  await act(async () => { buttons(r)[0]!.props.onClick(); });
  assert.equal(calls, 2);
  act(() => r.unmount());
});

test('a request with no choices says so and draws no buttons', () => {
  let r!: TestRenderer.ReactTestRenderer;
  act(() => { r = TestRenderer.create(<OrcaApprovalCard consent={{ ...CODEX, options: [] }} onAnswer={() => {}} />); });
  assert.equal(buttons(r).length, 0);
  assert.match(textOf(r.root.find((n) => n.props.className === 'fm-approval-note')), /Can’t be answered here/);
  act(() => r.unmount());
});

test('a request that says what it would write shows each file as a diff before the answer', () => {
  const patch = (path: string) => ({ path, patch: { head: '@@ -1 +1,2 @@\n # Notes\n+A new line.\n', truncated: false } });
  const consent = { ...CODEX, command: 'Edit notes.md?', description: 'notes.md' };
  let r!: TestRenderer.ReactTestRenderer;
  act(() => { r = TestRenderer.create(<OrcaApprovalCard consent={consent} changes={[patch('notes.md'), patch('more.md')]} onAnswer={() => {}} />); });
  const diffs = r.root.findAll((n) => n.type === 'div' && n.props['data-diff-view'] !== undefined);
  assert.equal(diffs.length, 2);
  assert.match(textOf(diffs[0]!), /A new line\./);
  assert.equal(r.root.findAll((n) => n.props.className === 'fm-approval-detail').length, 0, 'the path alone is not said twice');
  assert.deepEqual(r.root.findAll((n) => n.props.className === 'fm-approval-fact').map(textOf), ['notes.md', 'more.md'], 'each diff names its file');
  assert.ok(buttons(r).some((b) => b.props['data-consent-choice'] === 'accept'));
  act(() => r.unmount());
});

test('a plan is drawn as an answer is, not in the code box; a command keeps the box', () => {
  const item = (body: object) => ({ itemId: 'p', orca: { body } }) as unknown as Parameters<typeof pendingPlan>[0][number];
  const plan = pendingPlan([item({ kind: 'approval', subject: { kind: 'plan', text: '# Beds\n\n1. **Dig** `deep`.' } })], 'p');
  assert.equal(pendingPlan([item({ kind: 'approval', subject: { kind: 'url', url: 'https://example.test' } })], 'p'), null);
  assert.equal(pendingPlan([item({ kind: 'approval' })], 'p'), null);
  let r!: TestRenderer.ReactTestRenderer;
  act(() => { r = TestRenderer.create(<OrcaApprovalCard consent={{ ...CODEX, command: 'Finish planning?', description: plan! }} plan={plan} onAnswer={() => {}} />); });
  assert.equal(r.root.findAll((n) => n.props.className === 'fm-approval-detail').length, 0);
  const drawn = textOf(r.root.find((n) => n.props.className === 'fm-approval-plan'));
  assert.ok(drawn.includes('Beds') && drawn.includes('Dig deep.') && !/[#*`]/.test(drawn), drawn);
  act(() => r.unmount());
});

const PLAN = { requestId: 'plan-1', command: 'Finish planning?', description: 'Dig.',
  options: [{ value: 'allow', label: 'Yes' }, { value: 'deny', label: 'No, keep planning' }] };
const key = (name: string, extra: object = {}) => ({ key: name, shiftKey: false, nativeEvent: { isComposing: false }, preventDefault() {}, stopPropagation() {}, ...extra });

test("the user's words go with Orca's choice that says no: on a plan always, on any other request where the agent takes them", () => {
  const item = (body: object) => [{ itemId: 'p', orca: { body: { kind: 'approval', ...body } } }] as unknown as Parameters<typeof declineWords>[0];
  const subject = { kind: 'plan', text: 'Dig.' };
  const options = [{ id: 'allow', intent: 'approve_once' }, { id: 'deny', intent: 'reject_once' }, { id: 'cancel', intent: 'cancel' }];
  assert.deepEqual(declineWords(item({ subject, options }), 'p'), { optionId: 'deny', wanted: false });
  assert.deepEqual(declineWords(item({ subject, options: [{ id: 'change', intent: 'reject_once', words: 'wanted' }] }), 'p'), { optionId: 'change', wanted: true });
  assert.equal(declineWords(item({ subject, options: [{ id: 'a' }] }), 'p'), null, 'an app that takes none');
  assert.equal(declineWords(item({ options }), 'p'), null, 'a command of an agent that takes none with a no');
  assert.deepEqual(declineWords(item({ options, declineFeedback: true }), 'p'), { optionId: 'deny', wanted: false });
  assert.equal(declineWords(item({ options, declineFeedback: true, subject: { kind: 'newer' } }), 'p'), null, 'a kind this page does not know');
});

test('a command has the same line: what to do instead', async () => {
  const told: string[][] = [];
  let r!: TestRenderer.ReactTestRenderer;
  act(() => { r = TestRenderer.create(<OrcaApprovalCard consent={{ ...PLAN, requestId: 'rm', command: 'Bash: rm notes?', description: 'rm notes' }} words={{ optionId: 'deny', wanted: false }}
    onAnswer={() => {}} onWords={async (choice, words) => { told.push([choice, words]); }} />, { createNodeMock: () => ({ focus() {} }) }); });
  const line = r.root.find((n) => n.type === 'textarea');
  assert.equal(String(line.props.placeholder), 'Do this instead…');
  act(() => { line.props.onChange({ target: { value: 'Move it' } }); });
  assert.deepEqual(buttons(r).map(textOf), ['Deny and send', 'Cancel']);
  await act(async () => { buttons(r)[0]!.props.onClick(); });
  assert.deepEqual(told, [['deny', 'Move it']]);
  act(() => r.unmount());
});

test('words on a plan: while there are any the card sends them, and Escape or Cancel brings its choices back', async () => {
  const told: string[][] = [];
  const answers: string[] = [];
  const card = () => <OrcaApprovalCard consent={PLAN} plan="Dig." words={{ optionId: 'deny', wanted: false }}
    onAnswer={(choice) => { answers.push(choice); }} onWords={async (choice, words) => { told.push([choice, words]); }} />;
  const make = () => { let r!: TestRenderer.ReactTestRenderer; act(() => { r = TestRenderer.create(card(), { createNodeMock: () => ({ focus() {} }) }); }); return r; };
  let r = make();
  const line = () => r.root.find((n) => n.type === 'textarea');
  const type = (value: string) => act(() => { line().props.onChange({ target: { value } }); });
  assert.equal(String(line().props.placeholder), 'What to change…');
  await act(async () => { line().props.onKeyDown(key('Enter')); });
  assert.deepEqual(told, [], 'Enter on an empty line answers nothing');
  type('Dig less');
  assert.deepEqual(buttons(r).map(textOf), ['Send and keep planning', 'Cancel']);
  let stopped = 0;
  act(() => { line().props.onKeyDown(key('Escape', { stopPropagation: () => { stopped += 1; } })); });
  assert.equal(stopped, 1, 'Escape clears the words and stops there');
  assert.deepEqual(buttons(r).map(textOf), ['Yes', 'No, keep planning']);
  act(() => { line().props.onKeyDown(key('Escape', { stopPropagation: () => { stopped += 1; } })); });
  assert.equal(stopped, 1, 'on an empty line Escape is not the card\'s');
  type('Dig');
  act(() => { buttons(r)[1]!.props.onClick(); });
  assert.equal(String(line().props.value), '');
  type(' Dig less ');
  act(() => r.unmount());
  r = make();
  assert.equal(String(line().props.value), ' Dig less ', 'a card drawn again still has them');
  act(() => { line().props.onKeyDown(key('Enter', { shiftKey: true })); });
  act(() => { line().props.onKeyDown(key('Enter', { nativeEvent: { isComposing: true } })); });
  assert.deepEqual(told, []);
  await act(async () => { line().props.onKeyDown(key('Enter')); });
  assert.deepEqual(told, [['deny', 'Dig less']]);
  act(() => r.unmount());
  r = make();
  assert.equal(String(line().props.value), '', 'sent: nothing is kept');
  await act(async () => { buttons(r)[1]!.props.onClick(); });
  assert.deepEqual(answers, ['deny'], 'a no without words is still an answer');
  act(() => r.unmount());
});

test('words that did not go stay in the line', async () => {
  let r!: TestRenderer.ReactTestRenderer;
  act(() => { r = TestRenderer.create(<OrcaApprovalCard consent={{ ...PLAN, requestId: 'plan-2' }} plan="Dig." words={{ optionId: 'deny', wanted: false }}
    onAnswer={() => {}} onWords={async () => { throw new Error('gone'); }} />); });
  act(() => { r.root.find((n) => n.type === 'textarea').props.onChange({ target: { value: 'Dig less' } }); });
  await act(async () => { buttons(r)[0]!.props.onClick(); });
  assert.equal(String(r.root.find((n) => n.type === 'textarea').props.value), 'Dig less');
  assert.deepEqual(buttons(r).map((b) => String(!!b.props.disabled)), ['false', 'false']);
  act(() => r.unmount());
});

test('a choice that wants words puts the cursor in the line', async () => {
  let focused = 0;
  const answers: string[] = [];
  let r!: TestRenderer.ReactTestRenderer;
  act(() => { r = TestRenderer.create(<OrcaApprovalCard consent={{ ...PLAN, requestId: 'plan-3' }} plan="Dig." words={{ optionId: 'deny', wanted: true }}
    onAnswer={(choice) => { answers.push(choice); }} onWords={async () => {}} />, { createNodeMock: () => ({ focus() { focused += 1; } }) }); });
  await act(async () => { buttons(r)[1]!.props.onClick(); });
  assert.equal(focused, 1);
  assert.deepEqual(answers, []);
  await act(async () => { buttons(r)[0]!.props.onClick(); });
  assert.deepEqual(answers, ['allow']);
  act(() => r.unmount());
});

test('a line drawn anew in the pane that just took the focus has the cursor again, unless the user went elsewhere', () => {
  const page: { body: object; activeElement: unknown } = { body: {}, activeElement: null };
  const fields: { cursor: number[] }[] = [];
  const createNodeMock = () => {
    const field = { ownerDocument: page, selectionStart: 3, selectionEnd: 3, cursor: [] as number[],
      focus() { page.activeElement = field; }, setSelectionRange(from: number, to: number) { field.cursor = [from, to]; } };
    fields.push(field);
    return field;
  };
  const card = (request: string) => <OrcaApprovalCard consent={{ ...PLAN, requestId: request }} plan="Dig." words={{ optionId: 'deny', wanted: false }} onAnswer={() => {}} onWords={async () => {}} />;
  const drawn = (request: string) => { let r!: TestRenderer.ReactTestRenderer; act(() => { r = TestRenderer.create(card(request), { createNodeMock }); }); return r; };
  const first = drawn('plan-4');
  page.activeElement = fields[0];
  act(() => first.unmount());
  page.activeElement = page.body;
  const second = drawn('plan-4');
  assert.ok(page.activeElement === fields[1]);
  assert.deepEqual(fields[1]!.cursor, [3, 3]);
  act(() => second.unmount());
  const elsewhere = {};
  page.activeElement = elsewhere;
  const third = drawn('plan-4');
  assert.ok(page.activeElement === elsewhere);
  act(() => third.unmount());
});

const { approvalRequest } = await import('../src/orca/shared/native-chat-approval-request.ts');
type Items = Parameters<typeof approvalRequest>[0];
const waiting = (body: object) => [{ itemId: 'p', orca: { body: { kind: 'approval', ...body } } }] as unknown as Items;
const asJson = (input: object) => JSON.stringify(input, null, 2);

/** The card for a request of Orca's journal, as both panes draw it: the lines of its body, in order. */
function linesOf(body: { title: string; detail?: string } & Record<string, unknown>): string[] {
  let r!: TestRenderer.ReactTestRenderer;
  const consent = { ...CODEX, requestId: 'p', command: body.title, description: body.detail ?? body.title };
  act(() => { r = TestRenderer.create(<OrcaApprovalCard consent={consent} request={approvalRequest(waiting(body), 'p')} onAnswer={() => {}} />); });
  const lines = r.root.findAll((n) => typeof n.type === 'string' && (n.type === 'dl' || /^fm-approval-(title|fact|detail)$/.test(String(n.props.className))))
    .map((n) => (n.type === 'dl' ? (n.children as TestRenderer.ReactTestInstance[]).map(textOf).join('\n') : textOf(n)));
  act(() => r.unmount());
  return lines;
}

test("a shell tool's request shows its command as the plain line, and every other argument under it", () => {
  const title = 'Claude wants to use Bash';
  assert.deepEqual(linesOf({ title, toolName: 'Bash', detail: asJson({ command: 'rm notes/draft.md' }) }), [title, 'rm notes/draft.md']);
  assert.deepEqual(linesOf({ title, toolName: 'Bash', description: 'Delete the draft',
    detail: asJson({ command: ' rm notes/draft.md\n', description: 'Delete the draft', timeout: 5000 }) }),
  [title, 'Delete the draft', 'rm notes/draft.md', 'timeout: 5000'], 'the description is said once');
  assert.deepEqual(linesOf({ title, toolName: 'Bash', detail: asJson({ command: 'ls', description: 'List', dangerouslyDisableSandbox: true }) }),
    [title, 'List', 'ls', 'dangerouslyDisableSandbox: true'], 'nothing of the call is left out');
});

test('any other call reads as "name: value" lines, whole; what can\'t be read that way stays as it came', () => {
  for (const [toolName, input, lines] of [
    ['Edit', { file_path: '/w/a.md', old_string: 'a', new_string: 'b' }, 'file_path: /w/a.md\nold_string: a\nnew_string: b'],
    ['WebFetch', { url: 'https://example.test' }, 'url: https://example.test'],
    ['mcp__files__run', { command: 'rm x' }, 'command: rm x'], ['Bash', { command: '  ' }, 'command:   '], ['Bash', { cmd: 'ls' }, 'cmd: ls'],
    ['permissions', { network: { enabled: true }, fileSystem: { write: ['/a', '/b'], read: null } },
      'network.enabled: true\nfileSystem.write: /a\n/b\nfileSystem.read: none'],
    ['mcp__notes__ask', { tags: [], note: '', rows: [{ a: 1 }] }, 'tags: none\nnote: ""\nrows: [{"a":1}]']] as const) {
    assert.deepEqual(linesOf({ title: 'T', toolName, detail: asJson(input) }), ['T', lines], toolName);
  }
  for (const odd of ['{"a": 1, "a": 2}', '{"id": 12345678901234567890}', '{"a.b": 1, "a": {"b": 2}}', '[1, 2]', '{}']) {
    assert.deepEqual(linesOf({ title: 'T', toolName: 'mcp__notes__ask', detail: odd }), ['T', odd], 'lines would say something else');
  }
  assert.deepEqual(linesOf({ title: 'T', toolName: 'Bash', detail: '{"command": "rm x", "timeout"' }), ['T', '{"command": "rm x", "timeout"'], 'cut JSON is not guessed at');
  assert.deepEqual(linesOf({ title: 'T', detail: asJson({ command: 'rm x' }) }), ['T', 'command: rm x'], 'no tool named');
  assert.deepEqual(linesOf({ title: 'Run a command?', detail: 'git push' }), ['Run a command?', 'git push']);
});

test('the reason and the path a request needs are on the card; a path the card already names is not said twice', () => {
  const body = { title: 'T', toolName: 'Bash', decisionReason: 'Outside the workspace', detail: asJson({ command: 'cat /etc/hosts' }) };
  assert.deepEqual(linesOf({ ...body, blockedPath: '/etc/hosts' }), ['T', 'Outside the workspace', 'cat /etc/hosts']);
  assert.deepEqual(linesOf({ ...body, blockedPath: '/etc/host' }), ['T', 'Outside the workspace', 'Needs access to: /etc/host', 'cat /etc/hosts']);
  const long = asJson({ command: ['a', 'b', 'c', 'd', 'cat /etc/hosts'].join('\n') });
  assert.ok(linesOf({ ...body, detail: long, blockedPath: '/etc/hosts' }).includes('Needs access to: /etc/hosts'), 'named only far down');
});

test('a request to open a page shows where it goes, and a plan its file', () => {
  assert.deepEqual(linesOf({ title: 'T', detail: 'x', description: 'Sign in to Files', subject: { kind: 'url', url: 'https://example.test/in?a=1' } }),
    ['T', 'Sign in to Files', 'example.testhttps://example.test/in?a=1']);
  const drawn = approvalRequest(waiting({ subject: { kind: 'url', url: 'javascript:alert(1)' } }), 'p');
  assert.equal(drawn?.page, null, 'only a web page');
  assert.equal(drawn?.address, 'javascript:alert(1)', 'and any other address is shown');
  assert.equal(approvalRequest(waiting({ subject: { kind: 'plan', text: 'x', filePath: '/w/plan.md' }, blockedPath: '/w/plan.md' }), 'p')?.planFile, '/w/plan.md');
  assert.equal(approvalRequest(waiting({ subject: { kind: 'plan', text: 'x', filePath: '/w/plan.md' }, blockedPath: '/w/plan.md' }), 'p')?.access, null);
  assert.equal(approvalRequest([], 'p'), null);
});

test("a page to open: Orca's two buttons, the page first and the answer after, in the shell or in a new tab", async () => {
  const done: string[] = [];
  const page = { open: (href: string, target: string, how: string) => { done.push(`tab ${href} ${target} ${how}`); return null; } } as Record<string, unknown>;
  const before = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { value: page, configurable: true, writable: true });
  const card = (url: string) => {
    let r!: TestRenderer.ReactTestRenderer;
    const consent = { requestId: 'p', command: 'Open this page?', description: 'Open this page?', options: [{ value: 'open', label: 'Open' }, { value: 'decline', label: 'Deny' }] };
    act(() => { r = TestRenderer.create(<OrcaApprovalCard consent={consent} request={approvalRequest(waiting({ subject: { kind: 'url', url } }), 'p')}
      onAnswer={(choice) => { done.push(`answer ${choice}`); }} />); });
    return r;
  };
  try {
    const web = card('https://example.test/in?a=1');
    assert.deepEqual(buttons(web).map(textOf), ['Open', 'Deny']);
    await act(async () => { buttons(web)[0]!.props.onClick(); });
    assert.deepEqual(done.splice(0), ['tab https://example.test/in?a=1 _blank noopener,noreferrer', 'answer open']);
    await act(async () => { buttons(web)[1]!.props.onClick(); });
    assert.deepEqual(done.splice(0), ['answer decline'], 'declining opens nothing');
    page.fireShell = { capabilities: ['openExternal'], send: async (message: { type: string; url: string }) => { done.push(`shell ${message.type} ${message.url}`); } };
    await act(async () => { buttons(web)[0]!.props.onClick(); });
    assert.deepEqual(done.splice(0), ['shell openExternal https://example.test/in?a=1', 'answer open']);
    act(() => web.unmount());
    const odd = card('file:///etc/hosts');
    assert.deepEqual(buttons(odd).map((b) => String(!!b.props.disabled)), ['true', 'false'], 'no web address: nothing to open, still theirs to decline');
    act(() => odd.unmount());
  } finally {
    if (before) Object.defineProperty(globalThis, 'window', before);
    else delete (globalThis as Record<string, unknown>).window;
  }
});

test('a drawn diff has the file and its words: the call under it keeps only the rest', () => {
  const change = (truncated: boolean) => ({ path: '/w/a.md', patch: { head: '@@ -1 +1 @@\n-a\n+b\n', truncated } });
  const input = { file_path: '/w/a.md', old_string: 'a', new_string: 'b', replace_all: true };
  const rest = (changes: ReturnType<typeof change>[]) => {
    let r!: TestRenderer.ReactTestRenderer;
    act(() => { r = TestRenderer.create(<OrcaApprovalCard consent={{ ...CODEX, command: 'Change this file?', description: asJson(input) }} changes={changes} onAnswer={() => {}} />); });
    const names = r.root.findAll((n) => n.type === 'dt').map(textOf);
    act(() => r.unmount());
    return names;
  };
  assert.deepEqual(rest([change(false)]), ['replace_all: ']);
  assert.deepEqual(rest([change(true)]), ['file_path: ', 'old_string: ', 'new_string: ', 'replace_all: '], 'a cut diff shows only part of it');
});
