// Companion tests: Orca's notice and divider rows, background-task rows and
// the inter-agent card (packages/transcript/src/orca/shared/native-chat-notice.ts, agent-message-presentation.ts and
// packages/transcript/src/orca/components/native-chat/OrcaNoticeRow.tsx, OrcaAgentMessageCard.tsx).
import assert from 'node:assert/strict';
import test from 'node:test';

import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import type { ItemView } from '@elmo/orca-client/companion-api.ts';
import {
  formatUsageLimitResetClock,
  isInterruptedNotice,
  noticeOfItem,
  type OrcaNotice,
} from '../src/orca/shared/native-chat-notice.ts';
import {
  agentMessageHeading,
  agentMessageHeadingText,
  agentMessageOfItem,
  readAgentMessageSource,
} from '../src/orca/shared/agent-message-presentation.ts';
import { OrcaNoticeRow } from '../src/orca/components/native-chat/OrcaNoticeRow.tsx';
import { OrcaAgentMessageCard } from '../src/orca/components/native-chat/OrcaAgentMessageCard.tsx';

type Node = TestRenderer.ReactTestInstance;

let next = 0;
const item = (body: Record<string, unknown> & { kind: string }, extra: Partial<ItemView> = {}): ItemView => ({
  itemId: `item-${++next}`,
  kind: body.kind,
  sequence: next,
  observedAt: 1_800_000_000_000,
  orca: { body },
  ...extra,
});
const status = (fields: Record<string, unknown>) => item({ kind: 'status', text: '', ...fields });
const system = (blocks: unknown[]) => item({ kind: 'message', role: 'system', blocks });

const textOf = (renderer: TestRenderer.ReactTestRenderer) => {
  const walk = (node: TestRenderer.ReactTestRendererJSON | TestRenderer.ReactTestRendererJSON[] | string | null): string =>
    node === null ? '' : typeof node === 'string' ? node : Array.isArray(node) ? node.map(walk).join('') : (node.children ?? []).map(walk).join('');
  return walk(renderer.toJSON());
};
const render = (element: React.ReactElement) => {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(element);
  });
  return renderer;
};
const byClass = (renderer: TestRenderer.ReactTestRenderer, name: string) =>
  renderer.root.findAll((node: Node) => typeof node.type === 'string' && String(node.props.className ?? '').split(' ').includes(name));

// ─── Notice classification ──────────────────────────────────────────────

test('compaction, context cleared, forked-from and harness-switched status rows are centred dividers', () => {
  // Orca v1.4.301 NativeChatCompactionRow: its own look, with the sizes the provider reported.
  assert.deepEqual(noticeOfItem(status({ text: 'Compacted', presentation: 'compaction' })), {
    look: 'compaction', tone: null, text: 'Context compacted',
  });
  assert.deepEqual(
    noticeOfItem(status({ text: 'Compacted', presentation: 'compaction', compaction: { tokensBefore: 152_000, tokensAfter: 9_800 } })),
    { look: 'compaction', tone: null, text: 'Context compacted', sizes: '152k → 9.8k tokens' },
  );
  assert.equal(noticeOfItem(status({ presentation: 'compaction', compaction: { tokensBefore: 152_000 } }))?.sizes, 'from 152k tokens');
  assert.equal(noticeOfItem(status({ presentation: 'compaction', compaction: { idle: true } }))?.text, 'Context compacted while idle');
  assert.deepEqual(noticeOfItem(status({ text: 'Cleared', presentation: 'context-cleared' })), {
    look: 'divider', tone: null, text: 'Context cleared',
  });
  assert.deepEqual(
    noticeOfItem(status({ text: 'Forked from Parser chat', presentation: 'forked-from', forkedFrom: { sessionId: 'claude_src' } })),
    { look: 'divider', tone: null, text: 'Forked from Parser chat', forkedFrom: { sessionId: 'claude_src', sourceName: 'Parser chat' } },
  );
  // A forked-from key with no source is an ordinary (plain) line.
  assert.equal(noticeOfItem(status({ text: 'Forked from x', presentation: 'forked-from' }))?.look, 'line');
  // Orca 1.4.309: where the chat moved to another agent, in Orca's words (NativeChatHarnessSwitchedRow).
  assert.deepEqual(
    noticeOfItem(status({ text: 'Switched', presentation: 'harness-switched', harnessSwitch: { fromAgent: 'codex', toAgent: 'claude', toModel: 'opus' } })),
    { look: 'divider', tone: null, text: 'Switched from Codex to Claude' },
  );
  assert.equal(noticeOfItem(status({ text: 'Switched', presentation: 'harness-switched' }))?.look, 'line');
});

test("Orca 1.4.309: an automatic switch's note is a divider, a saved-account note a faint line", () => {
  // Orca's note: a turn notice under an `automatic-switch:` client message id (structured-agent-session-orca-note.ts).
  const noteId = (turn: string, hop = '') => `orca:${encodeURIComponent(`automatic-switch:${turn}${hop}`)}`;
  const note = (text: string, itemId: string) =>
    item({ kind: 'status', text, tone: 'notice', presentation: 'turn-notice' }, { itemId });
  assert.deepEqual(noticeOfItem(note('Moved to Work.', noteId('orca:t1'))), { look: 'divider', tone: null, text: 'Moved to Work' });
  assert.deepEqual(noticeOfItem(note("Work isn't signed in. Switched to Personal.", noteId('orca:t1', ':2'))),
    { look: 'divider', tone: null, text: "Work isn't signed in. Switched to Personal" });
  // Orca's other switch notes (why a chat stayed), and the same words from anyone else, stay its plain line.
  assert.equal(noticeOfItem(note("Codex is out of usage. You only have one Codex account saved, so there's nothing to switch to.", noteId('orca:t1')))?.look, 'line');
  assert.equal(noticeOfItem(note('Moved to Work.', 'orca:note-1'))?.look, 'line');

  const frame = (payload: unknown) => ({ provider: 'orca', kind: 'notice:account-switch', payload: { head: JSON.stringify(payload), byteLength: 0, truncated: false } });
  const sentence = 'Finishing this turn on Work. Your next message uses Personal.';
  assert.deepEqual(noticeOfItem(status({ text: sentence, tone: 'notice', presentation: 'turn-notice', providerFrame: frame({ from: 'Work', to: 'Personal' }) })),
    { look: 'aside', tone: null, text: sentence });
  assert.deepEqual(
    noticeOfItem(status({ text: 'x', presentation: 'turn-notice', providerFrame: frame({ to: 'Personal', reason: 'The account needs to sign in again.' }) })),
    { look: 'aside', tone: null, text: "Couldn't move this chat to Personal: The account needs to sign in again." },
  );
  // Only a turn notice carries it: the same frame elsewhere is the plain line it was.
  assert.equal(noticeOfItem(status({ text: sentence, tone: 'notice', providerFrame: frame({ from: 'Work', to: 'Personal' }) }))?.look, 'line');
});

test("a bot memory note and a tidy-up are Orca's quiet lines, not plain text", () => {
  const memory = { botId: 'b1', added: [], removed: [], topics: ['jobs'], otherChanges: 0 };
  assert.deepEqual(noticeOfItem(status({ text: 'Memory updated · 1 note changed', presentation: 'bot-memory-updated', botMemoryUpdated: memory })), {
    look: 'memory', tone: null, text: 'Memory updated · 1 note changed', memory,
  });
  // Orca's summary: a change count past two kinds or with index changes.
  const many = { botId: 'b1', added: ['a'], removed: ['r'], topics: ['t', 'u'], otherChanges: 0 };
  assert.equal(noticeOfItem(status({ presentation: 'bot-memory-updated', botMemoryUpdated: many }))?.text, 'Memory updated · 4 changes');
  const withIndex = { botId: 'b1', added: ['a'], removed: [], topics: [], otherChanges: 1 };
  assert.equal(noticeOfItem(status({ presentation: 'bot-memory-updated', botMemoryUpdated: withIndex }))?.text, 'Memory updated · 2 changes');
  // A malformed note is the plain line it carries.
  assert.equal(noticeOfItem(status({ text: 'Memory updated', presentation: 'bot-memory-updated', botMemoryUpdated: { botId: 1 } }))?.look, 'line');
  assert.deepEqual(noticeOfItem(status({ text: 'Tidied memory · 2 changes', presentation: 'tidy-up', tidyUp: { botId: 'b1', changes: 2 } })), {
    look: 'tidy', tone: null, text: 'Tidied memory · 2 changes',
  });
  assert.equal(noticeOfItem(status({ presentation: 'tidy-up', tidyUp: { botId: 'b1', changes: 1 } }))?.text, 'Tidied memory · 1 change');

  const row = render(<OrcaNoticeRow notice={{ look: 'memory', tone: null, text: 'Memory updated · 2 changes',
    memory: { botId: 'b1', added: ['Prefers mornings'], removed: ['Old note'], topics: [], otherChanges: 0 } }} />);
  assert.equal(byClass(row, 'fm-notice-memory-text')[0]!.props.children, 'Memory updated · 2 changes');
  assert.equal(textOf(row).includes('AddedPrefers mornings'), true);
  assert.equal(row.root.findAllByType('s').length, 1);
  const tidy = render(<OrcaNoticeRow notice={{ look: 'tidy', tone: null, text: 'Tidied memory · 2 changes' }} />);
  assert.equal(byClass(tidy, 'fm-notice-quiet').length, 1);
  const compaction = render(<OrcaNoticeRow notice={{ look: 'compaction', tone: null, text: 'Context compacted', sizes: '152k → 9.8k tokens' }} />);
  assert.equal(compaction.root.findByProps({ role: 'separator' }).props['aria-label'], 'Context compacted · 152k → 9.8k tokens');
  assert.equal(byClass(compaction, 'fm-notice-compaction-rule').length, 2);
});

test('warning, error and notice tones are boxed lines; a failure detail goes behind Details', () => {
  for (const tone of ['warning', 'error', 'notice'] as const) {
    assert.deepEqual(noticeOfItem(status({ text: `A ${tone}`, tone })), { look: 'line', tone, text: `A ${tone}` });
  }
  // A tone this build does not know is a plain line.
  assert.deepEqual(noticeOfItem(status({ text: 'Odd', tone: 'loud' })), { look: 'line', tone: null, text: 'Odd' });
  const failed = noticeOfItem(
    status({ text: 'Claude could not start.', tone: 'error', failure: { kind: 'startFailed', detail: { text: 'spawn ENOENT', audience: 'log' } } }),
  );
  assert.deepEqual(failed, { look: 'line', tone: 'error', text: 'Claude could not start.', detail: 'spawn ENOENT' });
  // Orca's own stop reads as a notice, in its original words.
  assert.deepEqual(noticeOfItem(status({ text: 'Orca stopped this reply.', tone: 'error', presentation: 'orca-stop', orcaStop: { cause: 'quit' } })), {
    look: 'line', tone: 'notice', text: 'Orca stopped this reply.',
  });
});

test('a usage limit is its own sentence, with the reset in the reader’s clock and no action', () => {
  const now = Date.UTC(2026, 10, 16, 9, 0);
  const resetsAt = now + 2 * 3_600_000;
  const notice = noticeOfItem(
    status({ text: 'Usage limit reached.', tone: 'warning', failure: { kind: 'usageLimitReached', usageLimit: { window: 'weekly', resetsAt } } }),
    { agentName: 'Claude', now, locale: 'en-US' },
  );
  assert.equal(notice?.look, 'line');
  assert.equal(notice?.tone, 'warning');
  assert.equal(notice?.text, `Claude hit its weekly limit. It resets at ${formatUsageLimitResetClock(resetsAt, now, 'en-US')}.`);
  assert.equal(
    noticeOfItem(status({ text: 'x', tone: 'error', failure: { kind: 'usageLimitReached' } }))?.text,
    'The agent hit its usage limit.',
  );
  const renderer = render(<OrcaNoticeRow notice={notice!} />);
  assert.equal(renderer.root.findAll((node: Node) => node.type === 'button').length, 0);
  assert.match(textOf(renderer), /^Claude hit its weekly limit\. It resets at /);
});

test('Codex usage-limit Details show one linked provider message without the error envelope', () => {
  const message = 'You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits or try again later.';
  const frame = { error: { message, codexErrorInfo: 'usageLimitExceeded' }, threadId: 'private-thread', turnId: 'private-turn' };
  const notice = noticeOfItem(status({
    text: 'Codex hit its usage limit.', tone: 'warning', presentation: 'turn-notice',
    failure: { kind: 'usageLimitReached', detail: { text: message, audience: 'person' } },
    providerFrame: { provider: 'codex', kind: 'notification:error', payload: { head: JSON.stringify(frame) } },
  }));
  const renderer = render(<OrcaNoticeRow notice={notice!} />);
  assert.equal(textOf(renderer).split('You’ve hit your usage limit.').length - 1, 1);
  assert.doesNotMatch(textOf(renderer), /private-|codexErrorInfo|https:\/\//);
  assert.deepEqual(renderer.root.findAllByType('a').map((node: Node) => [node.props.href, node.children.join('')]), [
    ['https://chatgpt.com/explore/pro', 'Upgrade to Pro'],
    ['https://chatgpt.com/settings/usage', 'chatgpt.com/settings/usage'],
  ]);
});

test('a failure card keeps the provider message from a JSON-only detail', () => {
  const detail = JSON.stringify({ error: { message: 'Please retry the request.' }, threadId: 'private-thread' });
  const notice = noticeOfItem(status({ text: 'The turn failed.', tone: 'error',
    failure: { kind: 'providerExited', detail: { text: detail, audience: 'log' } },
  }));
  const renderer = render(<OrcaNoticeRow notice={notice!} />);
  assert.match(textOf(renderer), /Please retry the request\./);
  assert.doesNotMatch(textOf(renderer), /private-thread|threadId|\{"error"/);
});

test('a truncated failure payload leaves its human summary and drops the incomplete disclosure', () => {
  const notice = noticeOfItem(status({
    text: 'Provider failed. {"threadId":"private-thread', tone: 'error',
    providerFrame: { provider: 'codex', kind: 'notification:error', payload: { head: '{"error":{', truncated: true } },
  }));
  assert.deepEqual(notice, { look: 'line', tone: 'error', text: 'Provider failed.' });
});

test('"Conversation interrupted" and other system rows are faint asides; host status uses Orca’s copy', () => {
  const interrupted = noticeOfItem(system([{ type: 'text', text: 'Conversation interrupted' }]));
  assert.deepEqual(interrupted, { look: 'aside', tone: null, text: 'Conversation interrupted' });
  assert.equal(isInterruptedNotice(interrupted), true);
  assert.deepEqual(noticeOfItem(status({ text: 'old words', presentation: 'continued-outside' })), {
    look: 'aside', tone: null, text: 'Continued outside this chat.',
  });
  assert.deepEqual(noticeOfItem(status({ text: 'Stopped manually', presentation: 'stopped-before-start' })), {
    look: 'aside', tone: null, text: 'Stopped manually',
  });
  assert.equal(noticeOfItem(status({ text: 'ls -l', presentation: 'command-output' }))?.look, 'command-output');
  assert.equal(noticeOfItem(status({ text: '# Plan', presentation: 'plan-document' }))?.look, 'plan');
  // A server without `orca` still gets its status words, as an aside.
  assert.deepEqual(noticeOfItem({ itemId: 'old', kind: 'status', text: 'Conversation interrupted' }), {
    look: 'aside', tone: null, text: 'Conversation interrupted',
  });
});

test('a settled permission and a bare provider frame are disclosures', () => {
  const notice = noticeOfItem(
    status({ text: 'raw', tone: 'error', providerFrame: { provider: 'claude', kind: 'message:system:permission_denied', payload: { head: '{"x":1}', byteLength: 7, digest: 'd', truncated: false } } }),
  );
  assert.deepEqual(notice, { look: 'details', tone: 'error', text: 'Claude denied permission. View details.', detail: 'raw\n\n{"x":1}' });
  // A frame on a row with no notice of its own is Orca's provider-frame disclosure.
  assert.deepEqual(
    noticeOfItem(status({ text: 'hook said', providerFrame: { provider: 'claude', kind: 'hook', payload: { head: 'body', byteLength: 4, truncated: true } } })),
    { look: 'details', tone: null, text: 'hook said', detail: 'body\n…' },
  );
});

test('what is not a notice: turn records, empty rows, people’s and agents’ messages', () => {
  assert.equal(noticeOfItem(status({ text: 'turn', turnLifecycle: { turnId: 't', state: 'completed' } })), null);
  assert.equal(noticeOfItem(status({ text: '   ' })), null);
  assert.equal(noticeOfItem(item({ kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'hi' }] })), null);
  assert.equal(noticeOfItem(item({ kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'hi' }] })), null);
  assert.equal(noticeOfItem(item({ kind: 'tool-call', name: 'Bash' })), null);
  assert.equal(noticeOfItem({ itemId: 'x', kind: 'tool-call' }), null);
});

// ─── Background-task rows ───────────────────────────────────────────────

const WATCH = 'Watch layout chat until active-pane changes finish';
const WATCH_SENTENCE = `Background command "${WATCH}" completed (exit code 0)`;

test('a system row with a background-task block draws Orca’s task row, its plain-text twin dropped', () => {
  const notice = noticeOfItem(
    system([
      { type: 'text', text: WATCH_SENTENCE },
      { type: 'background-task', taskId: 'b1', kind: 'command', label: WATCH, state: 'done', summary: WATCH_SENTENCE, startedAt: 1_000, settledAt: 193_000, tokens: 18_234, outputFile: '/tmp/b1.output' },
    ]),
  );
  assert.equal(notice?.look, 'background-task');
  assert.equal(notice?.text, '');
  assert.deepEqual(notice?.tasks, [
    { taskId: 'b1', kind: 'command', state: 'done', label: WATCH, status: 'done · 18.2k · 3m 12s', sentence: WATCH_SENTENCE, output: 'Output: /tmp/b1.output' },
  ]);

  // Real prose beside the block stays; a live task has no fixed duration; an unknown state is unverifiable.
  const live = noticeOfItem(
    system([
      { type: 'text', text: 'Watching.' },
      { type: 'text', text: 'Started background monitor "logs"' },
      { type: 'background-task', taskId: 'm1', kind: 'monitor', label: 'logs', state: 'working', startedAt: 1_000 },
      { type: 'background-task', taskId: 'x1', kind: 'mystery', label: 'task', state: 'exploded' },
    ]),
  );
  assert.equal(live?.text, 'Watching.');
  assert.deepEqual(live?.tasks?.map((task) => [task.kind, task.state, task.label, task.status]), [
    ['monitor', 'working', 'logs', 'working'],
    ['unknown', 'unverifiable', 'Background task', 'status unavailable'],
  ]);

  const renderer = render(<OrcaNoticeRow notice={notice!} />);
  assert.equal(byClass(renderer, 'fm-notice-task-label')[0]!.props.children, WATCH);
  assert.equal(byClass(renderer, 'fm-notice-task-status')[0]!.props.children, 'done · 18.2k · 3m 12s');
  assert.equal(byClass(renderer, 'fm-notice-task-sentence')[0]!.props.children, WATCH_SENTENCE);
  assert.equal(byClass(renderer, 'fm-notice-state')[0]!.props['aria-label'], 'Done');
  // The twin sentence is said once, by the task row.
  assert.equal(textOf(renderer).split(WATCH_SENTENCE).length - 1, 1);
});

test("Orca 1.4.309: a working command's row holds a still dot; other working tasks keep the spinner", () => {
  const notice = noticeOfItem(
    system([
      { type: 'background-task', taskId: 'c1', kind: 'command', label: 'npm test', state: 'working', startedAt: 1_000 },
      { type: 'background-task', taskId: 'a1', kind: 'agent', label: 'Explore', state: 'working', startedAt: 1_000 },
      { type: 'background-task', taskId: 'm1', kind: 'monitor', label: 'logs', state: 'working', startedAt: 1_000 },
      { type: 'background-task', taskId: 'c2', kind: 'command', label: 'npm run build', state: 'done', startedAt: 1_000, settledAt: 2_000 },
    ]),
  );
  const renderer = render(<OrcaNoticeRow notice={notice!} />);
  const rows = byClass(renderer, 'fm-notice-task');
  const mark = (row: Node) => row.findAll((node: Node) => typeof node.type === 'string' && String(node.props.className ?? '').split(' ').includes('fm-notice-state'))[0]!;
  const spins = (row: Node) => row.findAll((node: Node) => String(node.props.className ?? '').includes('fm-notice-state-spin')).length > 0;
  const dot = (row: Node) => row.findAll((node: Node) => node.props.className === 'fm-notice-state-dot').length === 1;
  assert.deepEqual(rows.map((row) => [row.props['data-state'], spins(row), dot(row)]), [
    ['working', false, true],
    ['working', true, false],
    ['working', true, false],
    ['done', false, false],
  ]);
  assert.equal(mark(rows[0]!).props['aria-label'], mark(rows[1]!).props['aria-label'], 'the same state words');
});

// ─── Notice rendering ───────────────────────────────────────────────────

test('OrcaNoticeRow draws each look', () => {
  const divider = render(<OrcaNoticeRow notice={{ look: 'divider', tone: null, text: 'Context compacted' }} />);
  const separator = divider.root.findByProps({ role: 'separator' });
  assert.equal(separator.props['aria-label'], 'Context compacted');
  assert.equal(byClass(divider, 'fm-notice-divider-rule').length, 2);

  const forked = render(
    <OrcaNoticeRow notice={{ look: 'divider', tone: null, text: 'Forked from A', forkedFrom: { sessionId: 's', sourceName: 'A' } }} />,
  );
  assert.equal(forked.root.findAll((node: Node) => node.props.role === 'separator').length, 0);
  assert.equal(textOf(forked), 'Forked from A');

  const warning = render(<OrcaNoticeRow notice={{ look: 'line', tone: 'warning', text: 'Careful', detail: 'stack' }} />);
  const line = byClass(warning, 'fm-notice-line')[0]!;
  assert.equal(line.props['data-tone'], 'warning');
  assert.equal(line.props['data-boxed'], '');
  assert.equal(byClass(warning, 'fm-notice-line-icon').length, 1);
  assert.equal(byClass(warning, 'fm-notice-details-body')[0]!.props.children, 'stack');

  const plain = render(<OrcaNoticeRow notice={{ look: 'line', tone: null, text: 'Plain' }} />);
  assert.equal(byClass(plain, 'fm-notice-line')[0]!.props['data-boxed'], undefined);
  assert.equal(byClass(plain, 'fm-notice-line-icon').length, 0);

  const aside = render(<OrcaNoticeRow notice={{ look: 'aside', tone: null, text: 'Conversation interrupted' }} />);
  assert.equal(byClass(aside, 'fm-notice-aside').length, 1);
  assert.equal(textOf(aside), 'Conversation interrupted');

  const plan = render(
    <OrcaNoticeRow notice={{ look: 'plan', tone: null, text: '1. Do it' }} renderBody={(text) => <em>{text.toUpperCase()}</em>} />,
  );
  assert.equal(textOf(plan), 'Plan1. DO IT');

  const command = render(<OrcaNoticeRow notice={{ look: 'command-output', tone: null, text: 'a  b\nc  d' } as OrcaNotice} />);
  assert.equal(command.root.findByType('pre').props.children, 'a  b\nc  d');

  const details = render(<OrcaNoticeRow notice={{ look: 'details', tone: 'error', text: 'Claude denied permission. View details.', detail: 'raw' }} />);
  assert.equal(details.root.findByType('details').findByType('summary').findAll((node: Node) => node.props.className === 'fm-notice-details-label')[0]!.props.children, 'Claude denied permission. View details.');
});

// ─── Inter-agent messages ───────────────────────────────────────────────

const sender = (name: string | null, extra: Record<string, unknown> = {}) => ({
  party: { address: `term_${name ?? 'anon'}`, terminalHandle: `term_${name ?? 'anon'}`, orcaSessionId: null },
  name,
  ...extra,
});
const mail = { message: 'mail-notice', mailbox: 'term_me', dispatchId: null, messages: [] };
const fromAgents = (senders: unknown[], orchestration: unknown = mail) => ({ kind: 'agent', senders, orchestration });
const agentMessage = (from: unknown, text = 'All checks passed.', role = 'user') =>
  item({ kind: 'message', role, blocks: [{ type: 'text', text }], from });

test('agent-message headings follow Orca: creation facts, tasks, coordinator, worker, generic', () => {
  const heading = (view: ItemView) => agentMessageOfItem(view)?.headingText;
  assert.equal(heading(item({ kind: 'agent-start', dispatchId: 'd1', task: 'Parse it', worker: sender('Parser worker', { agent: 'codex' }) })), 'Started worker');
  assert.equal(heading(item({ kind: 'agent-handoff', launchId: 'l1', task: 'Take this over', agent: sender('Helper') })), 'Handed off to agent');
  assert.equal(heading(item({ kind: 'agent-handoff', launchId: 'l2', task: '', agent: sender('Helper') })), 'Started agent');
  assert.equal(heading(agentMessage(fromAgents([sender('Lead')], { message: 'task', runId: 'r', taskId: 't', dispatchId: 'd' }))), 'Task from coordinator');
  assert.equal(heading(agentMessage(fromAgents([sender('Lead', { relation: 'coordinator' })]))), 'Message from coordinator');
  assert.equal(heading(agentMessage(fromAgents([sender('A', { relation: 'worker' }), sender('B', { relation: 'worker' })]))), 'Update from worker');
  assert.equal(heading(agentMessage(fromAgents([sender('A', { relation: 'worker' }), sender('B', { relation: 'coordinator' })]))), 'Message from');
  assert.equal(heading(agentMessage(fromAgents([sender('A', { relation: 'worker' })], null))), 'Message from');
  // A newer orchestration kind reads as null; the senders still stand.
  assert.equal(heading(agentMessage(fromAgents([sender('A', { relation: 'worker' })], { message: 'future' }))), 'Message from');

  const from = readAgentMessageSource(fromAgents([sender('Lead', { relation: 'coordinator' })]))!;
  assert.equal(agentMessageHeading(from, { blocks: [] }), 'coordinator');
  assert.equal(agentMessageHeadingText('worker'), 'Update from worker');
});

test('detection is only by from (on a person-role message) and the creation items', () => {
  assert.equal(agentMessageOfItem(item({ kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Hi' }] })), null);
  assert.equal(agentMessageOfItem(agentMessage({ senders: [] })), null, 'a from with no kind is the person’s');
  assert.equal(agentMessageOfItem(agentMessage(fromAgents([sender('A')]), 'x', 'system')), null);
  assert.equal(agentMessageOfItem(status({ text: 'Message from coordinator' })), null);
  assert.equal(agentMessageOfItem({ itemId: 'old', kind: 'message', role: 'user', text: 'Hi' }), null);

  // Malformed senders are dropped, not the message; names are flattened.
  const message = agentMessageOfItem(agentMessage(fromAgents([sender('  Lead\n  chat '), { party: {} }, 'junk'])))!;
  assert.deepEqual(message.from.senders.map((s) => s.name), ['Lead chat']);

  const started = agentMessageOfItem(item({ kind: 'agent-start', dispatchId: 'd1', task: 'Parse it', worker: sender('Parser', { agent: 'codex' }) }))!;
  assert.equal(started.agentStart, true);
  assert.equal(started.dispatchId, 'd1');
  assert.equal(started.text, 'Parse it');
  assert.equal(started.from.senders[0]!.agent, 'codex');
});

test('the body: a Dispatch task without its preamble, a mail notice by its ranges', () => {
  const task = 'You are working inside Orca, a multi-agent IDE.\nYour task ID is: t1\n\n=== TASK ===\nPort the notices.';
  const fromTask = fromAgents([sender('Lead')], { message: 'task', runId: 'r', taskId: 't1', dispatchId: 'd' });
  assert.equal(agentMessageOfItem(agentMessage(fromTask, task))!.text, 'Port the notices.');

  const text = 'Build green\n\nAll checks passed.';
  const fromMail = fromAgents([sender('W', { relation: 'worker' })], {
    ...mail,
    messages: [{ messageId: 'm1', runId: 'r', from: 'term_W', content: { subject: [0, 11], body: [13, text.length] } }],
  });
  assert.equal(agentMessageOfItem(agentMessage(fromMail, text))!.text, 'Build green\n\nAll checks passed.');
  // Anything else is its prose.
  assert.equal(agentMessageOfItem(agentMessage(fromAgents([sender('A')]), 'Plain words'))!.text, 'Plain words');
});

test('OrcaAgentMessageCard: avatar, heading, senders, a folded body that opens', () => {
  const message = agentMessageOfItem(
    agentMessage(
      fromAgents([
        sender('Parser worker', { relation: 'worker', agent: 'codex' }),
        sender(null, { relation: 'worker' }),
        sender('Third', { relation: 'worker' }),
        sender('Fourth', { relation: 'worker' }),
      ]),
      'The **result** is in.',
    ),
  )!;
  const renderer = render(<OrcaAgentMessageCard message={message} />);
  const card = byClass(renderer, 'fm-agent-card')[0]!;
  assert.equal(card.props['data-state'], 'closed');
  // The avatar is Orca's provider logo for the sender's agent. Compare strings only: a React element handed to
  // assert makes a failure render its whole fiber graph (util.inspect, depth 1000).
  assert.equal(String(byClass(renderer, 'fm-agent-card-avatar')[0]!.props.children?.props?.agent), 'codex');
  assert.equal(byClass(renderer, 'fm-agent-card-heading')[0]!.props.children, 'Update from worker');
  assert.deepEqual(byClass(renderer, 'fm-agent-card-sender').map((node: Node) => node.props.children), ['Parser worker', 'an agent', 'Third']);
  assert.equal(byClass(renderer, 'fm-agent-card-more')[0]!.props.children.join(''), '+1');
  const toggle = renderer.root.findByType('button');
  assert.equal(toggle.props['aria-expanded'], false);
  assert.equal(byClass(renderer, 'fm-agent-card-prose').length, 0);

  act(() => toggle.props.onClick());
  assert.equal(renderer.root.findByType('button').props['aria-expanded'], true);
  assert.equal(byClass(renderer, 'fm-agent-card')[0]!.props['data-state'], 'open');
  assert.equal(byClass(renderer, 'fm-agent-card-prose')[0]!.props.children, 'The **result** is in.');

  // The integrator's renderer draws the body.
  const rendered = render(<OrcaAgentMessageCard message={message} defaultOpen renderBody={(text) => <strong>{text.length}</strong>} />);
  assert.equal(rendered.root.findByType('strong').props.children, message.text.length);

  // Nothing to open: no toggle, no caret.
  const empty = agentMessageOfItem(item({ kind: 'agent-handoff', launchId: 'l', task: '', agent: sender('Helper') }))!;
  const bare = render(<OrcaAgentMessageCard message={empty} />);
  assert.equal(bare.root.findAll((node: Node) => node.type === 'button').length, 0);
  assert.equal(byClass(bare, 'fm-agent-card-caret').length, 0);
  // No saved kind: Orca's letter mark ('?'), drawn by AgentIcon with no agent. Strings only in asserts.
  const bareIcon = byClass(bare, 'fm-agent-card-avatar')[0]!.props.children;
  assert.equal(bareIcon && typeof bareIcon === 'object' && 'props' in bareIcon ? String(bareIcon.props.agent) : 'not an element', 'null');
  assert.equal(textOf(bare), '?Started agentHelper');
});

test('live child state updates the existing task row without duplicating its fallback sentence', () => {
  const item = system([
    { type: 'text', text: 'Started background command "Watch"' },
    { type: 'background-task', taskId: 'cmd', kind: 'command', label: 'Watch', state: 'working', startedAt: 1_000 },
    { type: 'background-task', taskId: 'cmd', kind: 'command', label: 'Previous run', state: 'done', startedAt: 10, settledAt: 900 },
  ]);
  const notice = noticeOfItem(item, { childWork: {
    state: 'monitoring', settledTasks: [{ id: 'cmd', kind: 'command', state: 'done', startedAt: 1_000, totalTokens: 2100 }],
  } });
  assert.equal(notice?.text, '');
  assert.equal(notice?.tasks?.[0]?.status, 'done · 2.1k');
  assert.equal(notice?.tasks?.[1]?.status, 'done · 0s');
  assert.equal(noticeOfItem(item)?.tasks?.[0]?.state, 'working');
});

test('arrival labels and sender status follow the related live Crew party', () => {
  const artifact = agentMessage(fromAgents([sender('Recorded name', { agent: 'claude', relation: 'worker' })]));
  const live = { status: 'ok' as const, sections: { managedBy: [], managing: [
    { partyKey: 'worker', sendAddress: 'term_Recorded name', role: 'worker' as const, label: 'Live name', agentKind: 'codex', status: 'working' },
    { partyKey: 'unrelated', sendAddress: 'dispatch:other', role: 'worker' as const, label: 'Recorded name', agentKind: 'codex', status: 'done' },
  ], talkingWith: [] } };
  const message = agentMessageOfItem(artifact, live)!;
  const card = render(<OrcaAgentMessageCard message={message} />);
  assert.equal(byClass(card, 'fm-agent-card-sender')[0]?.props.children, 'Live name');
  assert.equal(byClass(card, 'fm-agent-card-sender')[0]?.props.title, 'Live name · Working');
  assert.equal(agentMessageOfItem(artifact)?.from.senders[0]?.name, 'Recorded name');
});

test('child aliases match the journal invocation even when Orca timestamps the roster later', () => {
  const artifact = {
    ...system([{ type: 'background-task', taskId: 'cmd', kind: 'command', label: 'Watch', state: 'working', startedAt: 1_000 }]),
    itemId: 'orca:claude-background-task%3Acmd',
  };
  const child = { id: 'local-child', providerId: 'cmd', kind: 'command', state: 'waiting', firstObservedAt: 1_007,
    invocation: { invocationId: 'cmd', generation: 1 } };
  const context = { childWork: { state: 'monitoring' as const, children: [child] } };
  assert.equal(noticeOfItem(artifact, context)?.tasks?.[0]?.state, 'waiting');
  assert.equal(noticeOfItem({ ...artifact, itemId: 'orca:claude-background-task%3Acmd%232' }, context)?.tasks?.[0]?.state, 'working');
});

test('Codex retry words keep the latest count and a human cause on one line', () => {
  const cause = 'unexpected status 401 Unauthorized: Missing bearer or basic authentication in header, url: wss://api.openai.com/v1/responses, cf-ray: private-trace';
  const notice = noticeOfItem(status({
    text: `Codex is retrying: Reconnecting... 3/5.\n${cause}`,
    tone: 'warning',
    failure: { kind: 'providerRetrying', detail: { text: 'Reconnecting... 3/5', audience: 'person' }, retry: { status: 401, cause } },
    providerFrame: { provider: 'codex', kind: 'notification:error', payload: { head: JSON.stringify({ threadId: 'private-thread' }) } },
  }));
  assert.deepEqual(notice, {
    look: 'line', tone: 'warning', text: 'Codex is retrying (3/5). The provider could not authenticate the request.',
  });
  const renderer = render(<OrcaNoticeRow notice={notice!} />);
  assert.equal(renderer.root.findAllByType('details').length, 0);
  assert.doesNotMatch(textOf(renderer), /private-|api.openai.com|cf-ray/);
});


test('retry copy uses the provider’s reason without the HTTP diagnostic prefix', () => {
  const notice = noticeOfItem(status({
    text: 'Codex hit a temporary problem.', tone: 'warning',
    failure: { kind: 'providerRetrying', retry: { attempt: 2, maxRetries: 5, status: 503,
      cause: 'unexpected status 503 Service Unavailable: The service is temporarily unavailable., url: https://example.invalid/api, cf-ray: private-trace' } },
    providerFrame: { provider: 'codex', kind: 'notification:error', payload: {} },
  }));
  assert.equal(notice?.text, 'Codex is retrying (2/5). The service is temporarily unavailable.');
});


test('retry copy says what the app waits for, in its own words', () => {
  const retrying = (words: string, retry: object) => noticeOfItem(status({
    text: words, tone: 'warning', failure: { kind: 'providerRetrying', app: 'Codex', detail: { text: words, audience: 'person' }, retry },
  }))?.text;
  const cause = 'Connection failed: error sending request';
  assert.equal(retrying('Reconnecting... waiting for network', { cause }), 'Codex is retrying. Waiting for network.');
  assert.equal(retrying('Reconnecting... 2/5', { cause }), 'Codex is retrying (2/5). Connection failed: error sending request.');
  assert.equal(retrying('Unable to connect. Is the address right?', { attempt: 2 }), 'Codex is retrying (2). Unable to connect. Is the address right?');
  assert.equal(noticeOfItem(status({ text: 'Retrying.', tone: 'warning',
    failure: { kind: 'providerRetrying', app: 'Claude Code', retry: { attempt: 3, maxRetries: 10 } } }))?.text,
  'Claude Code is retrying (3/10).');
});


test('a saved Crew card keeps the message prose and drops the routing payload', () => {
  const mail = item({
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'Done\nThe task is ready.\n{"taskId":"internal-id"}' }],
    from: {
      kind: 'agent', senders: [],
      orchestration: {
        message: 'mail-notice', mailbox: 'scratch', dispatchId: null,
        messages: [{ messageId: 'scratch', runId: 'scratch', from: 'scratch',
          content: { subject: [0, 4], body: [5, 23], payload: [24, 48] } }],
      },
    },
  });
  const preview = agentMessageOfItem(mail, undefined, { includeOrchestrationPayload: false });
  assert.equal(preview?.text, 'Done\n\nThe task is ready.');
  assert.match(agentMessageOfItem(mail)?.text ?? '', /internal-id/);
});

test("Orca's item mail (sender orca:items) is an Item update with the to-do mark, not an unnamed agent", () => {
  // As Orca writes it into a bot's Home Chat (the journal of a real bot chat).
  const text = '──── From: ORCA:ITEMS (orca:items) (status) ────\nSubject: Your owner commented\nYour owner changed item 2.';
  const from = {
    kind: 'agent',
    senders: [{ party: { address: 'orca:items', terminalHandle: 'orca:items', orcaSessionId: null }, name: null }],
    orchestration: {
      message: 'mail-notice', mailbox: 'orca_session_id:s', dispatchId: null,
      messages: [{ messageId: 'msg_item_e41', runId: 'run_unbound', from: 'orca:items' }],
    },
  };
  const message = agentMessageOfItem(item({ kind: 'message', role: 'user', blocks: [{ type: 'text', text }], from }))!;
  assert.equal(message.heading, 'item-update');
  assert.equal(message.headingText, 'Item update');
  const card = render(<OrcaAgentMessageCard message={message} />);
  assert.equal(textOf(card).includes('an agent'), false);
  assert.equal(textOf(card).includes('?'), false);
  assert.equal(byClass(card, 'fm-agent-card-senders').length, 0);
  assert.equal(byClass(card, 'fm-agent-card-avatar')[0]!.props['data-item-mail'], '');
  // Naming its bot: "Item update, for <bot>".
  const owned = agentMessageOfItem(item({ kind: 'message', role: 'user', blocks: [{ type: 'text', text }],
    from: { ...from, orchestration: { ...from.orchestration, itemOwner: { botId: 'b1', name: 'Jobby' } } } }))!;
  assert.equal(owned.headingText, 'Item update, for Jobby');
  // Mail from an agent alongside it is not item mail.
  const mixed = readAgentMessageSource({ ...from, orchestration: { ...from.orchestration,
    messages: [...from.orchestration.messages, { messageId: 'm2', runId: 'r', from: 'term_worker' }] } })!;
  assert.equal(agentMessageHeading(mixed, { blocks: [] }), 'generic');
});

// ─── The user's words beside an answer ──────────────────────────────────

test("the words that went with a no stay under what they were about; an answer without words draws no row", () => {
  const options = [{ id: 'allow', label: 'Approve plan', intent: 'allow_once' }, { id: 'deny', label: 'Keep planning', intent: 'reject_once' }];
  const approval = (fields: Record<string, unknown>, resolution: Record<string, unknown> = {}) => item({ kind: 'approval', title: 'Run a command?', options,
    resolution: { state: 'resolved', selectedOptionId: 'deny', feedback: 'Move it\nto old', ...resolution }, ...fields });
  const command = noticeOfItem(approval({ toolName: 'Bash', detail: JSON.stringify({ command: 'rm notes.md' }) }))!;
  assert.deepEqual(command.request, { heading: 'You denied', recipient: 'Bash', subject: 'rm notes.md', icon: 'refused' });
  const drawn = render(<OrcaNoticeRow notice={command} />);
  assert.equal(byClass(drawn, 'fm-notice-answer-words')[0]!.children.join(''), 'Move it\nto old');
  assert.equal(noticeOfItem(approval({ detail: 'rm notes.md\nls' }))!.request!.subject, 'rm notes.md');
  assert.equal(noticeOfItem(approval({ detail: 'rm notes.md' }))!.request!.recipient, 'Run a command?');
  const plan = noticeOfItem(approval({ subject: { kind: 'plan', text: 'Dig.' }, detail: 'Dig.' }))!;
  assert.deepEqual(plan.request, { heading: 'You answered', recipient: 'Keep planning', subject: '', icon: 'refused' });
  assert.equal(noticeOfItem(approval({}, { feedback: undefined })), null);
  assert.equal(noticeOfItem(approval({}, { state: 'pending' })), null);
});

test('a page the user opened says when they are through with it, and nothing before', () => {
  const page = (subject: object, resolution: object = { state: 'resolved', selectedOptionId: 'open' }, description = 'Sign in to Notes') =>
    noticeOfItem(item({ kind: 'approval', title: 'Sign-in requested', description, subject: { kind: 'url', url: 'https://notes.example/', ...subject },
      options: [{ id: 'open', label: 'Open sign-in page' }, { id: 'decline', label: 'Decline' }], resolution }));
  const done = page({ completedAt: 1 })!;
  assert.deepEqual(done.request, { heading: 'Sign-in finished', recipient: '', subject: 'Sign in to Notes', icon: 'done' });
  const drawn = render(<OrcaNoticeRow notice={done} />);
  assert.equal(textOf(drawn).replace(/\s+/g, ' ').trim().replace('finished·', 'finished ·'), 'Sign-in finished · Sign in to Notes');
  assert.equal(byClass(drawn, 'fm-notice-task-label').length, 0, 'no empty name between the two');
  assert.equal(page({ completedAt: 1 }, undefined, '')!.text, 'Sign-in finished');
  assert.equal(page({}), null, "an app that doesn't tell gets no row");
  assert.equal(page({ completedAt: 1 }, { state: 'resolved', selectedOptionId: 'decline' }), null);
  assert.equal(page({ completedAt: 1 }, { state: 'cancelled' }), null);
});
