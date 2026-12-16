// Companion tests: the hand-off's ported prompt builder, the
// fallback context, the agent choice, the request the dialog gets, and the two routes' client.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAgentSessionContinuationPrompt,
  hasFullAgentSessionContext,
} from '../src/orca/lib/agent-session-continuation.ts';
import { buildAgentSessionHandoffContext } from '../src/orca/shared/agent-session-handoff-context.ts';
import {
  chooseInitialContinuationAgent,
  isContinuationAgentAllowed,
} from '../src/orca/components/agent-session-continuation/agent-session-continuation-selection.ts';
import { tuiAgentDisplayName } from '@elmo/ui/orca/shared/agent-launch/catalog/tui-agent-display-names.ts';
import { handoffRequest } from '../src/orca/components/native-chat/pane/actions/native-chat-hand-off-request.ts';
import { fetchHandoff, launchHandoff } from '@elmo/orca-client/handoff-api.ts';
import type { ItemView } from '@elmo/orca-client/companion-api.ts';
import { homedir } from 'node:os';

// Any home folder will do; nothing here depends on whose.
const H = homedir();

const saved = {
  sourceKind: 'chat' as const,
  sourceAgent: 'opencode',
  sourceTitle: 'What Is a Mutex?',
  sourceWorkingDirectory: `${H}/projects/Fire`,
  transcriptPath: '/tmp/orca-handoff/abc.txt',
  capturedText: '[user] fix the sidebar\n\n[assistant] done',
};

test("Orca's prompt: preamble, source lines, recent context, the transcript path, the closing instructions", () => {
  const prompt = buildAgentSessionContinuationPrompt(saved, 'focused')!;
  assert.match(prompt, /^Continue work from the prior Orca session using the context below\./);
  assert.ok(prompt.includes(`Original agent: opencode\nSession: What Is a Mutex?\nOriginal working directory: ${H}/projects/Fire`));
  assert.match(prompt, /Recent saved chat context \(earlier messages may be omitted below\):\n```text\n\[user\] fix the sidebar/);
  assert.match(prompt, /The complete saved chat record is at this path\. Read it to recover details omitted above:\n```text\n\/tmp\/orca-handoff\/abc\.txt\n```/);
  assert.match(prompt, /Inspect the current repository state, including git status/);
  assert.ok(hasFullAgentSessionContext(saved));
  assert.match(buildAgentSessionContinuationPrompt(saved, 'full')!, /Read the complete saved chat record from this path before continuing:/);
});

test('without a saved transcript only the focused hand-off exists, built from loaded messages', () => {
  const loaded = { ...saved, transcriptPath: undefined, capturedText: '[user] hello' };
  assert.equal(hasFullAgentSessionContext(loaded), false);
  assert.equal(buildAgentSessionContinuationPrompt(loaded, 'full'), null);
  assert.match(buildAgentSessionContinuationPrompt(loaded, 'focused')!, /A saved session transcript was unavailable, so use these recent chat messages:/);
  assert.equal(buildAgentSessionContinuationPrompt({ ...loaded, capturedText: '   ' }, 'focused'), null);
});

test("an OpenCode SQLite row reference is never treated as a transcript path (Orca's rule)", () => {
  const sqlite = { ...saved, transcriptPath: `${H}/.local/share/opencode/opencode.db#ses_123` };
  assert.equal(hasFullAgentSessionContext(sqlite), false);
});

const item = (sequence: number, kind: string, role: string | null, text: string, extra: Partial<ItemView> = {}): ItemView =>
  ({ itemId: `i${sequence}`, sequence, kind, role, text, ...extra });

test('the fallback context: messages and tool calls in order, reasoning left out', () => {
  const context = buildAgentSessionHandoffContext([
    item(3, 'message', 'assistant', 'The build passes.'),
    item(1, 'message', 'user', 'Run the build.'),
    item(2, 'tool-call', null, '', { tool: { name: 'bash', state: 'completed', summary: 'npm run build' } }),
    item(4, 'message', 'reasoning', 'thinking…'),
  ]);
  assert.equal(context, '[user] Run the build.\n\n[tool bash completed input preview] npm run build\n\n[assistant] The build passes.');
});

test('the fallback context keeps the latest exchange and marks what it had to leave out', () => {
  const long = 'x'.repeat(7_900);
  const items = Array.from({ length: 12 }, (_, i) => item(i, 'message', i % 2 ? 'assistant' : 'user', `${i} ${long}`));
  const context = buildAgentSessionHandoffContext(items);
  assert.ok(context.length <= 36_000, `${context.length}`);
  assert.ok(context.startsWith('[Orca: some saved chat messages or tool details omitted from this excerpt]'));
  assert.ok(context.includes('[user] 10 ') && context.includes('[assistant] 11 '));
  assert.ok(!context.includes('[user] 0 '));
});

test("the agent picked first is the chat's own when it can take over, else the first offered", () => {
  assert.equal(chooseInitialContinuationAgent({ availableAgents: ['codex', 'claude', 'opencode'], automaticAgents: ['codex', 'claude', 'opencode'], sourceAgent: 'opencode', defaultAgent: undefined }), 'opencode');
  assert.equal(chooseInitialContinuationAgent({ availableAgents: ['codex', 'claude'], automaticAgents: ['codex', 'claude'], sourceAgent: 'pi', defaultAgent: undefined }), 'codex');
  assert.equal(isContinuationAgentAllowed('claude-agent-teams', 'claude', true), false);
  assert.equal(isContinuationAgentAllowed('codex', 'claude', true), true);
  assert.equal(tuiAgentDisplayName('opencode'), 'OpenCode');
});

const view = {
  sessionId: 'opencode_x', agent: 'opencode', title: 'What Is a Mutex?', worktreeId: 'repo::/w',
  workingDirectory: '/w', status: 'current', capturedText: '[user] hi', transcriptPath: '/tmp/t.txt',
  error: null, agents: ['codex', 'claude', 'opencode'],
};

test("the dialog's request: Orca's saved context when current, the loaded messages otherwise", () => {
  const current = handoffRequest(view, [])!;
  assert.equal(current.source.capturedText, '[user] hi');
  assert.equal(current.source.transcriptPath, '/tmp/t.txt');
  assert.equal(current.worktreeId, 'repo::/w');
  assert.equal(current.initialCwd, '/w');
  const fallback = handoffRequest({ ...view, status: 'unavailable', capturedText: null, transcriptPath: null }, [item(1, 'message', 'user', 'from the page')])!;
  assert.equal(fallback.source.capturedText, '[user] from the page');
  assert.equal(fallback.source.transcriptPath, undefined);
  assert.equal(handoffRequest({ ...view, status: 'unavailable', capturedText: null, transcriptPath: null }, []), null);
});

test('the client: GET reads, POST sends {agent, prompt} and returns the new chat', async () => {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fake = async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return init?.method === 'POST'
      ? new Response(JSON.stringify({ ok: true, sessionId: 'opencode_new', agent: 'opencode', warning: null }))
      : new Response(JSON.stringify(view));
  };
  assert.equal((await fetchHandoff('opencode_x', fake)).agents.length, 3);
  const launched = await launchHandoff('opencode_x', 'opencode', 'Continue…', fake);
  assert.equal(launched.sessionId, 'opencode_new');
  assert.equal(calls[1].url, '/api/chats/opencode_x/handoff');
  assert.deepEqual(JSON.parse(String(calls[1].init?.body)), { agent: 'opencode', prompt: 'Continue…' });
  const refused = async () => new Response(JSON.stringify({ ok: false, error: "'grok' cannot take over" }), { status: 400 });
  await assert.rejects(launchHandoff('opencode_x', 'grok', 'x', refused), /cannot take over/);
});
