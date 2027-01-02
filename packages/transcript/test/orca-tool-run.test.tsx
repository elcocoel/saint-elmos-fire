// Companion tests: Orca's grouped tool rows, ported from stablyai/orca @ ccd4592
// (packages/transcript/src/orca/shared/native-chat-tool-run.ts, packages/transcript/src/orca/components/native-chat/OrcaToolRun.tsx).
// This project installs no @types/node; tsx runs these under node:test all the same.
// @ts-ignore
import assert from 'node:assert/strict';
// @ts-ignore
import test from 'node:test';

import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import type { ItemView } from '@elmo/orca-client/companion-api.ts';
import {
  nativeChatToolIconName,
  nativeChatToolLineLabel,
  nativeChatToolRunHeader,
  nativeChatToolRunSentence,
  readOrcaToolInput,
  toolCallFromItem,
  workRunSegments,
  type OrcaToolCall,
  type WorkRunSegment,
} from '../src/orca/shared/native-chat-tool-run.ts';
import { register } from 'node:module';

// A call's file is a link, whose module imports a stylesheet; ESM has no CSS, so it loads
// as an empty module here (as the other pane tests do).
register(
  'data:text/javascript,' +
    encodeURIComponent(
      "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
    ),
);
const { OrcaToolLine, OrcaToolRun } = await import('../src/orca/components/native-chat/OrcaToolRun.tsx');

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

type Node = TestRenderer.ReactTestInstance;

// ── fixtures: ItemViews as the companion server sends them ─────────────────

let sequence = 0;
const TURN = 'turn-1';

type Extra = Record<string, unknown> & { turn?: string; agentId?: string };

function scoped(extra: Extra) {
  const { turn = TURN, agentId, ...rest } = extra;
  return {
    rest,
    view: { turnItemId: turn },
    orca: { turnScope: { kind: 'turn', turnItemId: turn }, ...(agentId ? { agentId } : {}) },
  };
}

/** A tool call; its input travels as a JSON string (capped at 2000 chars by the server). */
function tool(name: string, input: unknown, extra: Extra = {}): ItemView {
  sequence += 1;
  const { rest, view, orca } = scoped(extra);
  return {
    itemId: `tool-${sequence}`,
    sequence,
    kind: 'tool-call',
    ...view,
    tool: { name, state: (rest.state as string) ?? 'completed' },
    orca: {
      ...orca,
      body: {
        kind: 'tool-call',
        name,
        callId: `call-${sequence}`,
        input: typeof input === 'string' ? input : JSON.stringify(input),
        state: 'completed',
        outputChars: 120,
        ...rest,
      },
    },
  };
}

function message(role: string, text: string, extra: Extra = {}): ItemView {
  sequence += 1;
  const { rest, view, orca } = scoped(extra);
  return {
    itemId: `msg-${sequence}`,
    sequence,
    kind: 'message',
    role,
    text,
    ...view,
    orca: { ...orca, body: { kind: 'message', role, blocks: [{ type: 'text', text }], ...rest } },
  };
}

function other(kind: string, body: Record<string, unknown> = {}, extra: Extra = {}): ItemView {
  sequence += 1;
  const { view, orca } = scoped(extra);
  return { itemId: `${kind}-${sequence}`, sequence, kind, ...view, orca: { ...orca, body: { kind, ...body } } };
}

const calls = (...items: ItemView[]): OrcaToolCall[] => items.map((item) => toolCallFromItem(item)!);

/** Each segment as `run:<n>` or the item's kind/role, for readable assertions. */
function shape(segments: readonly WorkRunSegment[]): string[] {
  return segments.map((segment) =>
    segment.kind === 'run' ? `run:${segment.items.length}` : `${segment.item.kind}${segment.item.role ? `/${segment.item.role}` : ''}`,
  );
}

function texts(node: TestRenderer.ReactTestInstance): string {
  return node
    .findAll((n: Node) => typeof n.type === 'string')
    .map((n: Node) => n.children.filter((c: unknown) => typeof c === 'string').join(''))
    .join(' ');
}

const byClass = (root: TestRenderer.ReactTestInstance, name: string) =>
  root.findAll((n: Node) => typeof n.type === 'string' && typeof n.props.className === 'string' && n.props.className.split(' ').includes(name));

// ── reading a call ─────────────────────────────────────────────────────────

test('toolCallFromItem reads the Orca body: lifecycle, exit, duration, the output size, the parsed input', () => {
  const call = toolCallFromItem(
    tool('Bash', { command: 'npm test', description: 'Run tests' }, { exitCode: 1, durationMs: 1200, state: 'failed' }),
  )!;
  assert.equal(call.name, 'Bash');
  assert.equal(call.state, 'failed');
  assert.equal(call.exitCode, 1);
  assert.equal(call.durationMs, 1200);
  assert.equal(call.outputChars, 120);
  assert.deepEqual(call.input, { command: 'npm test', description: 'Run tests' });
  assert.equal(call.inputTruncated, false);
  assert.equal(toolCallFromItem(message('assistant', 'hi')), null);
});

test('an input cut at the server cap keeps its whole fields and the string it was cut in', () => {
  const full = JSON.stringify({ description: 'Long one', command: `echo ${'x'.repeat(3000)}` });
  const { input, truncated } = readOrcaToolInput(full.slice(0, 2000));
  assert.equal(truncated, true);
  const record = input as Record<string, string>;
  assert.equal(record.description, 'Long one');
  assert.ok(record.command!.startsWith('echo xxx') && record.command!.endsWith('…'));
  // Prose strings stay as they are; nothing becomes null.
  assert.deepEqual(readOrcaToolInput('ls -la'), { input: 'ls -la', truncated: false });
  assert.deepEqual(readOrcaToolInput(null), { input: null, truncated: false });
});

// ── the sentence ───────────────────────────────────────────────────────────

test('sentence: categories in first-use order, counted, joined the way Orca joins them', () => {
  const exploring = calls(
    tool('Read', { file_path: '/repo/src/a.ts' }),
    tool('Read', { file_path: '/repo/src/b.ts' }),
    tool('Grep', { pattern: 'workRun', path: '/repo/src' }),
    tool('Read', { file_path: '/repo/src/c.ts' }),
    tool('Bash', { command: 'npm test', description: 'Run tests' }),
    tool('Bash', { command: 'git status', description: 'Status' }),
  );
  assert.equal(nativeChatToolRunSentence(exploring), 'Read 3 files, searched 1 time, and ran 2 commands');
  assert.equal(
    nativeChatToolRunSentence(calls(tool('Glob', { pattern: '**/*.ts' }), tool('Edit', { file_path: '/a.ts' }))),
    'Searched 1 time and edited 1 file',
  );
  assert.equal(
    nativeChatToolRunSentence(
      calls(
        tool('mcp__claude_ai_Figma__get_screenshot', { nodeId: '1:2' }),
        tool('ToolSearch', { query: 'select:WebFetch' }),
        tool('Agent', { description: 'Explore the repo', prompt: '…' }),
        tool('Write', { file_path: '/b.ts', content: 'x' }),
        tool('WebFetch', { url: 'https://example.com', prompt: 'read it' }),
      ),
    ),
    'Used 1 integration, used 1 tool, ran 1 agent, edited 1 file, and searched the web 1 time',
  );
});

test('sentence: a settled lone command is the command itself; live, it keeps the clause; none is "0 tool calls"', () => {
  const lone = calls(tool('Bash', { command: 'pnpm   build --filter web', description: 'Build' }));
  assert.equal(nativeChatToolRunSentence(lone), 'pnpm build --filter web');
  assert.equal(nativeChatToolRunSentence(lone, { live: true }), 'Running 1 command');
  assert.equal(nativeChatToolRunSentence(calls(tool('Read', { file_path: '/x/y.md' }))), 'Read 1 file');
  assert.equal(nativeChatToolRunSentence([]), '0 tool calls');
  // Orca's browser CLI driven through a shell reads as the browser.
  const browsing = calls(tool('Bash', { command: 'orca goto https://a.dev --page 2' }), tool('Bash', { command: 'orca snapshot' }));
  assert.equal(nativeChatToolRunSentence(browsing), 'Used the browser 2 times');
});

test('header: live while a call runs, the newest call named, the failure counted, success marked once settled', () => {
  const running = nativeChatToolRunHeader(
    calls(tool('Read', { file_path: '/a.ts' }), tool('Bash', { command: 'sleep 5' }, { state: 'running', outputChars: undefined })),
  );
  assert.equal(running.live, true);
  assert.equal(running.sentence, 'Reading 1 file and running 1 command');
  assert.equal(running.latestCallLabel, 'sleep 5');
  assert.equal(running.succeeded, false);

  const settled = nativeChatToolRunHeader(
    calls(tool('Read', { file_path: '/a.ts' }), tool('Bash', { command: 'false' }, { state: 'failed', exitCode: 1 })),
  );
  assert.equal(settled.live, false);
  assert.equal(settled.failedCallCount, 1);
  assert.equal(settled.succeeded, false);
  assert.equal(settled.iconName, 'wrench'); // mixed categories share the generic glyph

  const stopped = nativeChatToolRunHeader(calls(tool('Bash', { command: 'sleep 9' }, { state: 'failed', endedAs: 'interrupted' })));
  assert.equal(stopped.failedCallCount, 0);
  assert.equal(stopped.interruptedCallCount, 1);

  const reads = nativeChatToolRunHeader(calls(tool('Read', { file_path: '/a.ts' }), tool('Read', { file_path: '/b.ts' })));
  assert.equal(reads.succeeded, true);
  assert.equal(reads.iconName, 'eye');
});

test('line words: verb by category and state, file targets by basename, commands alone, fetch without scheme', () => {
  const read = nativeChatToolLineLabel(toolCallFromItem(tool('Read', { file_path: '/repo/src/deep/file.ts' }))!);
  assert.deepEqual([read.verb, read.target, read.filePath], ['read', 'file.ts', '/repo/src/deep/file.ts']);
  const failedEdit = nativeChatToolLineLabel(toolCallFromItem(tool('Edit', { file_path: '/a.ts' }, { state: 'failed' }))!);
  assert.equal(failedEdit.verb, 'triedEdit');
  const grep = nativeChatToolLineLabel(toolCallFromItem(tool('Grep', { pattern: 'TODO', path: '/repo' }))!);
  assert.deepEqual([grep.verb, grep.target, grep.filePath], ['searched', 'TODO', null]);
  const bash = nativeChatToolLineLabel(toolCallFromItem(tool('Bash', { command: "bash -lc 'ls -la'" }))!);
  assert.deepEqual([bash.verb, bash.command, bash.target], ['ran', true, 'ls -la']);
  const windows = nativeChatToolLineLabel(toolCallFromItem(tool('Bash', {
    command: String.raw`"C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command 'ls -la'` }))!);
  assert.deepEqual([windows.verb, windows.command, windows.target], ['ran', true, 'ls -la']);
  const fetch = nativeChatToolLineLabel(toolCallFromItem(tool('WebFetch', { url: 'https://example.com/a', prompt: 'p' }))!);
  assert.deepEqual([fetch.verb, fetch.target, fetch.title], ['fetched', 'example.com/a', 'https://example.com/a']);
  const agent = nativeChatToolLineLabel(toolCallFromItem(tool('Agent', { description: 'Port the run', prompt: 'x' }))!);
  assert.deepEqual([agent.verb, agent.target], ['subagent', 'Port the run']);
  const search = nativeChatToolLineLabel(toolCallFromItem(tool('ToolSearch', { query: 'select:Read' }))!);
  assert.deepEqual([search.verb, search.target], [null, 'select:Read']);
});

// ── the grouping ───────────────────────────────────────────────────────────

test('grouping: consecutive calls fold into one run; prose ends it; a lone call is a run of one', () => {
  const items = [
    message('user', 'look around'),
    tool('Read', { file_path: '/a.ts' }),
    tool('Grep', { pattern: 'x' }),
    tool('Bash', { command: 'ls' }),
    message('assistant', 'Found it.'),
    tool('Edit', { file_path: '/a.ts' }),
  ];
  const segments = workRunSegments(items);
  assert.deepEqual(shape(segments), ['message/user', 'run:3', 'message/assistant', 'run:1']);
  assert.deepEqual(
    (segments[1] as { items: ItemView[] }).items.map((item) => item.itemId),
    items.slice(1, 4).map((item) => item.itemId),
  );
});

test('grouping: ended thoughts join a run (between and around calls); thoughts alone never make one', () => {
  const ended = { state: 'completed' };
  assert.deepEqual(
    shape(workRunSegments([tool('Read', { file_path: '/a' }), message('reasoning', 'hmm', ended), tool('Read', { file_path: '/b' })])),
    ['run:3'],
  );
  assert.deepEqual(shape(workRunSegments([message('reasoning', 'first', ended), tool('Bash', { command: 'ls' })])), ['run:2']);
  assert.deepEqual(
    shape(workRunSegments([message('reasoning', 'a', ended), message('reasoning', 'b', ended)])),
    ['message/reasoning', 'message/reasoning'],
  );
  // Live thinking stays separate while its turn works; once the turn is over it joins.
  const live = [tool('Read', { file_path: '/a' }), message('reasoning', 'still going', { state: 'running' }), tool('Read', { file_path: '/b' })];
  assert.deepEqual(shape(workRunSegments(live, { working: true })), ['run:1', 'message/reasoning', 'run:1']);
  assert.deepEqual(shape(workRunSegments(live, { working: false })), ['run:3']);
});

test('grouping: questions, notices, resolved prompts, other turns and subagents end a run', () => {
  assert.deepEqual(
    shape(workRunSegments([tool('Read', { file_path: '/a' }), tool('AskUserQuestion', { questions: [{ question: 'Which?' }] }), tool('Read', { file_path: '/b' })])),
    ['run:1', 'tool-call', 'run:1'],
  );
  assert.deepEqual(
    shape(workRunSegments([tool('Read', { file_path: '/a' }), other('status', { text: 'Compacted' }), tool('Read', { file_path: '/b' })])),
    ['run:1', 'status', 'run:1'],
  );
  assert.deepEqual(
    shape(
      workRunSegments([
        tool('Bash', { command: 'rm x' }),
        other('approval', { title: 'Run?', resolution: { state: 'approved' } }),
        tool('Bash', { command: 'ls' }),
      ]),
    ),
    ['run:1', 'approval', 'run:1'],
  );
  assert.deepEqual(
    shape(workRunSegments([tool('Read', { file_path: '/a' }), tool('Read', { file_path: '/b' }, { turn: 'turn-2' })])),
    ['run:1', 'run:1'],
  );
  assert.deepEqual(
    shape(workRunSegments([tool('Read', { file_path: '/a' }), tool('Read', { file_path: '/b' }, { agentId: 'sub-1' })])),
    ['run:1', 'run:1'],
  );
});

test('grouping: rows that draw nothing neither join nor end a run, and ride along inside it', () => {
  const items = [
    tool('Read', { file_path: '/a' }),
    other('turn', { state: 'running' }, { turn: '' }),
    other('approval', { title: 'Run?', resolution: { state: 'pending' } }),
    message('assistant', ''),
    other('status', { text: 'Working', turnLifecycle: { state: 'running' } }),
    tool('Read', { file_path: '/b' }),
  ];
  assert.deepEqual(shape(workRunSegments(items)), ['run:6']);
  // Outside a run they stay items, in place.
  assert.deepEqual(shape(workRunSegments([other('turn', {}), tool('Read', { file_path: '/a' })])), ['turn', 'run:1']);
});

// ── the rendering ──────────────────────────────────────────────────────────

test('OrcaToolRun: the sentence and a chevron, collapsed by default; opening shows one line per call', () => {
  const items = [
    tool('Read', { file_path: '/repo/src/a.ts' }),
    message('reasoning', 'Now the tests.', { state: 'completed' }),
    tool('Bash', { command: 'npm test', description: 'Run tests' }, { exitCode: 0, durationMs: 1200 }),
  ];
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(<OrcaToolRun items={items} />);
  });
  const root = renderer.root;
  const header = root.findByProps({ className: 'fm-tool-run-button' });
  assert.equal(header.props['aria-expanded'], false);
  assert.equal(texts(header).trim().startsWith('Read 1 file and ran 1 command'), true);
  assert.equal(byClass(root, 'fm-tool-disclosure-chevron').length, 1);
  assert.equal(byClass(root, 'fm-tool-run-check').length, 1); // settled and all succeeded
  assert.equal(byClass(root, 'fm-tool-line').length, 0);

  act(() => header.props.onClick());
  assert.equal(root.findByProps({ className: 'fm-tool-run-button' }).props['aria-expanded'], true);
  const lines = byClass(root, 'fm-tool-line');
  assert.equal(lines.length, 2);
  assert.match(texts(lines[0]!), /Read\s+a\.ts/);
  assert.match(texts(lines[1]!), /npm test/);
  assert.match(texts(lines[1]!), /exit 0/);
  assert.match(texts(lines[1]!), /1s/);
  // The thought sits among the calls.
  assert.equal(byClass(root, 'fm-tool-thought').length, 1);
  assert.match(texts(byClass(root, 'fm-tool-thought')[0]!), /Thought/);
});

test("OrcaToolRun: a thought's words are drawn with the host's markdown, and as they are without it", () => {
  const items = [tool('Read', { file_path: '/a.ts' }), message('reasoning', '**Looking**\nThe folder.', { state: 'completed' })];
  const open = (element: React.ReactElement) => {
    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => { renderer = TestRenderer.create(element); });
    act(() => renderer.root.findByProps({ className: 'fm-tool-thought-button' }).props.onClick());
    assert.doesNotMatch(texts(renderer.root.findByProps({ className: 'fm-tool-thought-headline' })), /\*/);
    return renderer.root.findByProps({ className: 'fm-tool-thought-body' });
  };
  const drawn = open(<OrcaToolRun items={items} defaultOpen renderMarkdown={(markdown) => <b data-markdown={markdown} />} />);
  assert.equal(drawn.findByType('b').props['data-markdown'], '**Looking**\nThe folder.');
  assert.match(texts(open(<OrcaToolRun items={items} defaultOpen />)), /\*\*Looking\*\*\nThe folder\./);
});

test('OrcaToolRun: a run of one command reads as the command, with failures counted', () => {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(
      <OrcaToolRun items={[tool('Bash', { command: 'npm run lint' }, { state: 'failed', exitCode: 2 })]} />,
    );
  });
  const header = renderer.root.findByProps({ className: 'fm-tool-run-button' });
  assert.match(texts(header), /npm run lint/);
  assert.match(texts(header), /1 failed/);
  assert.equal(byClass(renderer.root, 'fm-tool-run-check').length, 0);
});

test('OrcaToolRun: Claude Code’s "Run command" is a command, with how its tests went', () => {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(<OrcaToolRun items={[tool('Run command', 'pytest test_beds.py', { outcome: '2 passed' })]} />);
  });
  assert.match(texts(renderer.root.findByProps({ className: 'fm-tool-run-button' })), /Ran 1 command\s+2 passed/);
  assert.equal(nativeChatToolIconName('Run command'), 'square-terminal');
});

test('OrcaToolRun: a live run says what it is doing and names the newest call', () => {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(
      <OrcaToolRun
        items={[tool('Read', { file_path: '/a.ts' }), tool('Grep', { pattern: 'needle' }, { state: 'running', outputChars: undefined })]}
      />,
    );
  });
  const sentence = renderer.root.findByProps({ className: 'fm-tool-run-sentence' });
  assert.equal(sentence.props['data-live'], true);
  assert.equal(texts(sentence), 'Reading 1 file and searching 1 time');
  assert.equal(texts(renderer.root.findByProps({ className: 'fm-tool-run-latest' })), 'Grep needle');
});

test('OrcaToolLine: icon · faint verb · target, exit code red when nonzero, MCP names as Server / tool', () => {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(
      <div>
        <OrcaToolLine call={toolCallFromItem(tool('Read', { file_path: '/repo/README.md' }))!} />
        <OrcaToolLine call={toolCallFromItem(tool('Bash', { command: 'exit 3' }, { state: 'failed', exitCode: 3, durationMs: 40 }))!} />
        <OrcaToolLine call={toolCallFromItem(tool('mcp__claude_ai_Figma__get_screenshot', { nodeId: '1:2' }))!} />
      </div>,
    );
  });
  const [read, bash, mcp] = byClass(renderer.root, 'fm-tool-line');
  const verb = read!.findByProps({ className: 'fm-tool-line-verb' });
  assert.equal(texts(verb), 'Read');
  // The drawn span (the file target component carries the same className prop).
  const target = read!.find((n) => typeof n.type === 'string' && n.props.className === 'fm-tool-line-target');
  assert.equal(texts(target), 'README.md');
  assert.equal(target.props.title, '/repo/README.md');
  assert.equal(read!.findByProps({ className: 'fm-tool-glyph-slot' }).props['data-icon'], 'eye');

  assert.equal(bash!.props['data-failed'], true);
  assert.equal(bash!.findByProps({ className: 'fm-tool-line-exit' }).props['data-nonzero'], true);
  assert.equal(texts(bash!.findByProps({ className: 'fm-tool-line-exit' })), 'exit 3');
  assert.equal(texts(bash!.findByProps({ className: 'fm-tool-line-duration' })), '40ms');
  // A command row is the command itself; its verb is for screen readers only.
  assert.equal(bash!.findAll((n: Node) => n.props.className === 'fm-tool-line-verb').length, 0);
  assert.equal(texts(bash!.findByProps({ className: 'fm-tool-line-target' })), 'exit 3');

  assert.match(texts(mcp!), /Claude ai Figma\s+\/\s+get screenshot/);
  assert.equal(mcp!.findByProps({ className: 'fm-tool-glyph-slot' }).props['data-icon'], 'plug');
});

test('OrcaToolLine: a shortened plain command opens to the whole command', () => {
  const long = `node scripts/build.mjs ${'--flag '.repeat(30)}`.trim();
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(<OrcaToolLine call={toolCallFromItem(tool('exec_command', { cmd: long }))!} />);
  });
  const button = renderer.root.findByProps({ className: 'fm-tool-line-button' });
  assert.equal(button.props['aria-expanded'], false);
  act(() => button.props.onClick());
  assert.equal(texts(renderer.root.findByProps({ className: 'fm-tool-line-command' })), long);
});

test('OrcaToolRun: an ask draws its own row; a run with nothing to sum draws nothing', () => {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(
      <OrcaToolRun items={[tool('AskUserQuestion', { questions: [{ question: 'Ship it?' }] }, { state: 'running', outputChars: undefined })]} />,
    );
  });
  assert.equal(renderer.root.findAll((n: Node) => n.props.className === 'fm-tool-run-button').length, 0);
  assert.match(texts(renderer.root), /Awaiting user input:\s+Ship it\?/);
  act(() => renderer.update(<OrcaToolRun items={[message('reasoning', 'alone', { state: 'completed' })]} />));
  assert.equal(renderer.toJSON(), null);
});

test('a standalone thread’s recorded tool details open in the common tool line', () => {
  const item: ItemView = {
    itemId: 'recorded-command', kind: 'tool-call',
    tool: { name: 'Shell', state: 'completed', input: 'printf witness', output: 'witness' },
  };
  const call = toolCallFromItem(item);
  assert.ok(call);
  let line!: TestRenderer.ReactTestRenderer;
  act(() => { line = TestRenderer.create(<OrcaToolLine call={call} />); });
  const disclosure = line.root.findByType('button');
  assert.equal(disclosure.props['aria-expanded'], false);
  act(() => disclosure.props.onClick());
  assert.deepEqual(line.root.findAllByType('pre').map((node: Node) => node.props.children), ['printf witness', 'witness']);
  act(() => line.unmount());
});
