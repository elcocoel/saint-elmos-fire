// Code in the chat: an agent's edits come back into Fire's chat, Orca's structure in Fire's look. A Codex diff
// item is a line in its tool run ("Edited greet.py +2 −2") that opens to Fire's DiffView; Claude Code's Edit, MultiEdit
// and Write calls get the same from their recorded input; the turn gets the "N changed files" card under its reply.
// This project installs no @types/node; tsx runs these under node:test all the same.
// @ts-ignore
import assert from 'node:assert/strict';
// @ts-ignore
import test from 'node:test';
import { register } from 'node:module';

import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import type { Turn } from '@/lib/domain/types.ts';
import type { ItemView } from '@elmo/orca-client/companion-api.ts';
import { orcaTranscript } from '../src/orca-transcript.ts';
import { toolCallFromItem, workRunSegments } from '../src/orca/shared/native-chat-tool-run.ts';
import { orcaTranscriptLayout, type LayoutClassifiers } from '../src/orca/shared/native-chat-transcript-layout.ts';
import { editDiffOfCall, isOrcaEditItem, orcaTurnDiff } from '../src/orca/shared/native-chat-edit-diff.ts';

register(
  'data:text/javascript,' +
    encodeURIComponent(
      "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
    ),
);
const { OrcaToolLine } = await import('../src/orca/components/native-chat/OrcaToolRun.tsx');
const { OrcaTurnDiffCard } = await import('../src/orca/components/native-chat/OrcaEditDiff.tsx');

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const PATH = '/work/repo/src/greet.py';
const PATCH = [
  '--- a/src/greet.py', '+++ b/src/greet.py', '@@ -2,8 +2,8 @@', ' ', ' ', ' def greet(name: str) -> str:',
  '-    # TODO: greet politely', '-    return "Hello, " + name', '+    name = name.strip() or "friend"',
  '+    return f"Hello, {name}!"', ' ', ' ', ' def farewell(name: str) -> str:', '',
].join('\n');

function item(id: string, seq: number, kind: string, extra: Partial<ItemView> = {}, body: Record<string, unknown> = {}): ItemView {
  return {
    itemId: id, sequence: seq, kind, turnItemId: 'T1', ...extra,
    orca: { body: { kind, ...body }, turnScope: { kind: 'turn', turnItemId: 'T1' }, observedAt: 1000 + seq },
  };
}
const diffItem = (id: string, seq: number, patch = PATCH, path = PATH, truncated = false) =>
  item(id, seq, 'diff', {}, { path, patch: { head: patch, byteLength: patch.length, digest: 'x', truncated } });
const edit = (id: string, seq: number, name: string, input: unknown, cut = false) => {
  let text = JSON.stringify(input);
  if (cut) text = `${text.slice(0, 2000)}…`; // the engine's cap (ORCA_INPUT_MAX)
  return item(id, seq, 'tool-call', { tool: { name, state: 'completed' } }, { name, state: 'completed', input: text });
};

test('a Codex diff item is a tool row, read as an edit with its patch', () => {
  const rows = orcaTranscript([diffItem('d1', 3)], 'orca://x', { working: false, seenAt: new Map() });
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.activity?.kind, 'tool_use');
  const call = toolCallFromItem(diffItem('d1', 3))!;
  assert.equal(call.name, 'Diff');
  const shown = editDiffOfCall(call)!;
  assert.equal(shown.path, PATH);
  assert.deepEqual([shown.diff.adds, shown.diff.dels, shown.partial, shown.full], [2, 2, false, null]);
});

test('a patch the engine cut is partial, completed from the full patch', () => {
  const shown = editDiffOfCall(toolCallFromItem(diffItem('d1', 3, PATCH, PATH, true))!)!;
  assert.deepEqual([shown.partial, shown.full], [true, 'patch']);
});

test("Claude Code's Edit, MultiEdit and Write calls are diffs from their input; a cut input reads the full one", () => {
  const one = editDiffOfCall(toolCallFromItem(edit('e1', 1, 'Edit', { file_path: PATH, old_string: 'a\nb\n', new_string: 'a\nc\n' }))!)!;
  assert.deepEqual([one.path, one.diff.adds, one.diff.dels, one.partial], [PATH, 1, 1, false]);
  const many = editDiffOfCall(toolCallFromItem(edit('e2', 2, 'MultiEdit', {
    file_path: PATH, edits: [{ old_string: 'x', new_string: 'y' }, { old_string: 'p', new_string: 'q\nr' }],
  }))!)!;
  assert.deepEqual([many.diff.adds, many.diff.dels], [3, 2]);
  const write = editDiffOfCall(toolCallFromItem(edit('e3', 3, 'Write', { file_path: '/work/repo/new.py', content: 'one\ntwo\n' }))!)!;
  assert.deepEqual([write.diff.adds, write.diff.dels], [2, 0]);
  const cut = editDiffOfCall(toolCallFromItem(edit('e4', 4, 'Edit', { file_path: PATH, old_string: 'a', new_string: 'b\n'.repeat(1500) }, true))!)!;
  assert.deepEqual([cut.partial, cut.full], [true, 'input']);
  assert.ok(cut.diff.adds > 500 && cut.diff.adds < 1000); // what arrived whole
  const early = editDiffOfCall(toolCallFromItem(edit('e6', 6, 'Edit', { file_path: PATH, old_string: 'a'.repeat(3000), new_string: 'b' }, true))!)!;
  assert.deepEqual([early.partial, early.full, early.diff.files.length], [true, 'input', 0]);
  assert.equal(editDiffOfCall(toolCallFromItem(edit('e5', 5, 'Read', { file_path: PATH }))!), null);
});

test("the turn's changed files: one row per file, the counts summed", () => {
  const diff = orcaTurnDiff([
    diffItem('d1', 1),
    edit('e1', 2, 'Edit', { file_path: PATH, old_string: 'x', new_string: 'y' }),
    edit('e2', 3, 'Write', { file_path: '/work/repo/b.py', content: 'b\n' }),
    item('c1', 4, 'tool-call', {}, { name: 'shell', state: 'completed', input: '{"command":"ls"}' }),
  ])!;
  assert.deepEqual(diff.files.map((file) => [file.path, file.added, file.removed, file.edits.length]),
    [[PATH, 3, 3, 2], ['/work/repo/b.py', 1, 0, 1]]);
  assert.deepEqual([diff.added, diff.removed, diff.truncated], [4, 3, false]);
  // The Codex patch names src/greet.py, so the card shows paths from the workspace root.
  assert.deepEqual(diff.files.map((file) => file.display), ['src/greet.py', 'b.py']);
  const claude = orcaTurnDiff([edit('e9', 9, 'Write', { file_path: '/home/user/repo/c.py', content: 'c\n' })])!;
  assert.equal(claude.files[0]!.display, '~/repo/c.py');
  assert.equal(orcaTurnDiff([item('c1', 4, 'tool-call', {}, { name: 'shell' })]), null);
});

const classify: LayoutClassifiers = {
  isNotice: () => false,
  isAgentMessage: () => false,
  toolSegments: (items, working) => workRunSegments(items, { working }),
  isEdit: isOrcaEditItem,
};

test('layout: the diff joins its run, and the card goes under the reply, folded or open', () => {
  const items: ItemView[] = [
    item('u1', 1, 'message', { role: 'user', text: 'fix it' }),
    item('T1', 2, 'turn', { turn: { state: 'completed', outcome: 'success' } }, { state: 'completed', outcome: 'success', userItemId: 'u1', startedAt: 1, completedAt: 5_001 }),
    item('c1', 3, 'tool-call', { tool: { name: 'shell' } }, { name: 'shell', state: 'completed', input: '{"command":"sed -n 1,40p src/greet.py"}' }),
    diffItem('d1', 4),
    item('c2', 5, 'tool-call', { tool: { name: 'shell' } }, { name: 'shell', state: 'completed', input: '{"command":"pytest"}' }),
    item('a1', 6, 'message', { role: 'assistant', text: 'done' }),
  ];
  const turns = orcaTranscript(items, 'orca://x', { working: false, seenAt: new Map() }) as Turn[];
  const shape = (expanded: Set<string>) => orcaTranscriptLayout(turns, items, { expanded, classify }).map((entry) =>
    entry.kind === 'tool-run' ? `tools:${entry.items.map((i) => i.itemId).join('+')}` : entry.kind === 'row' ? `row:${entry.turn.id}` : entry.kind);
  assert.deepEqual(shape(new Set()), ['row:u1', 'turn-bar', 'row:a1', 'turn-diffs']);
  assert.deepEqual(shape(new Set(['T1'])), ['row:u1', 'turn-bar', 'tools:c1+d1+c2', 'row:a1', 'turn-diffs']);
  // Without the edit classifier, no card (other hosts of the layout are unchanged).
  const plain = orcaTranscriptLayout(turns, items, { expanded: new Set(), classify: { ...classify, isEdit: undefined } });
  assert.equal(plain.some((entry) => entry.kind === 'turn-diffs'), false);
});

const text = (node: TestRenderer.ReactTestInstance | TestRenderer.ReactTestRenderer): string =>
  JSON.stringify((node as TestRenderer.ReactTestRenderer).toJSON?.() ?? '').replace(/"[a-zA-Z]+":/g, '');
const words = (renderer: TestRenderer.ReactTestRenderer) =>
  renderer.root.findAll((node) => typeof node.type === 'string').flatMap((node) =>
    node.children.filter((child): child is string => typeof child === 'string')).join(' ');

test('the edit line reads "Edited greet.py +2 −2" and opens to the diff', () => {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => { renderer = TestRenderer.create(<OrcaToolLine call={toolCallFromItem(diffItem('d1', 3))!} />); });
  const line = words(renderer);
  assert.match(line, /Edited/);
  assert.match(line, /greet\.py/);
  assert.match(line, /\+ ?2/);
  assert.match(line, /− ?2/);
  assert.doesNotMatch(line, /Copy patch/);
  act(() => { renderer.root.findAllByType('button')[0]!.props.onClick(); });
  const open = words(renderer);
  assert.match(open, /Copy patch/);
  assert.match(open, /friend/);
  assert.ok(text(renderer).length > 0);
});

test('the card: "1 changed file +2 −2", a row per file that opens to its diff', () => {
  const diff = orcaTurnDiff([diffItem('d1', 1)])!;
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => { renderer = TestRenderer.create(<OrcaTurnDiffCard diff={diff} />); });
  const card = words(renderer);
  assert.match(card, /1 changed file/);
  assert.match(card, /greet\.py/);
  assert.doesNotMatch(card, /Copy patch/);
  const row = renderer.root.findAll((node) => node.type === 'button' && node.props['aria-expanded'] === false)[0]!;
  act(() => { row.props.onClick(); });
  assert.match(words(renderer), /Copy patch/);
});
