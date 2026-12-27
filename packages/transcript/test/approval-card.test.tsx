// The approval card in the inter-agent card's language (OrcaApprovalCard.tsx), with Fire's consent
// card's behaviour: the request's own choices in its order, one answer at a time, "Answering…" on the primary while it
// goes, a failed answer leaves the card to answer again, and a request with no choices says so.
import { readFileSync } from 'node:fs';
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
const { pendingPlan } = await import('../src/orca/shared/native-chat-edit-diff.ts');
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
  const root = r.root.find((n) => n.props['data-widget-body'] === 'consent-approval');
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
  assert.match(textOf(r.root.find((n) => n.props.className === 'fm-approval-note')), /declared no decisions/);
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

test('a long plan scrolls in the card, so its title and its answers stay in view', () => {
  const css = readFileSync(new URL('../src/orca/native-chat-notices.css', import.meta.url), 'utf8');
  const rule = css.match(/\.fm-approval-plan \{([^}]*)\}/)?.[1] ?? '';
  assert.match(rule, /max-height: calc\(var\(--space-\d+\) \* \d+\);/);
  assert.match(rule, /overflow: auto;/);
});
