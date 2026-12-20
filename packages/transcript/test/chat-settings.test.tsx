// Companion tests: Orca's chat settings behind Fire's model slot, the "where" line
// and the width modes (packages/orca-client/src/chat-settings.ts, packages/transcript/src/orca/...).
import assert from 'node:assert/strict';
import test from 'node:test';

import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import {
  readChatWidth,
  setChatOption,
  writeChatWidth,
  fetchChatWhere,
  type ChatSettingsOptions,
  type ChatWhere,
} from '@elmo/orca-client/chat-settings.ts';
import {
  getChatWidthOptions,
  nativeChatContentMaxWidth,
  normalizeNativeChatWidth,
  NATIVE_CHAT_WIDTH_STORAGE_KEY,
} from '@elmo/orca-client/orca/shared/native-chat-appearance-width.ts';
import {
  AGENT_CHAT_PERMISSION_MODES_BY_AGENT,
  nativeChatPermissionCurrentLabel,
  nativeChatPermissionModeDescription,
  nativeChatPermissionModeLabel,
} from '../src/orca/shared/native-chat-permission-mode-labels.ts';
import {
  ChatComposerPickers,
  ModelPanel,
  modelMatches,
  modelTriggerFacts,
  PermissionModeList,
} from '../src/orca/components/native-chat/ChatSettingsPicker.tsx';
import { ContextUsageCard, contextUsageLabel } from '../src/orca/components/native-chat/ChatContextUsage.tsx';
import { popoverPlace } from '@elmo/ui/orca/components/native-chat/NativeChatPopover.tsx';
import {
  chatContextUsage,
  contextUsageRingReadout,
  formatContextTokenCount,
  keyContextUsageRows,
} from '@elmo/orca-chat/generated/chat.js';
import { nativeChatLevelLabel, nativeChatLevelShortLabel } from '@elmo/ui/orca/shared/native-chat-session-option-labels.ts';
import { ChatWorkspaceLine, workspaceIdentity, workspaceLineParts } from '../src/orca/components/native-chat/ChatWorkspaceLine.tsx';

const CLAUDE: ChatSettingsOptions = {
  sessionId: 'claude_test',
  agent: 'claude',
  model: 'claude-opus-5-5',
  effort: 'xhigh',
  fastMode: false,
  permissionMode: 'full-access',
  reportedPermissionMode: null,
  permissionModes: ['ask', 'accept-edits', 'auto', 'full-access'],
  interactionMode: 'default',
  planSupported: true,
  models: [
    { id: 'claude-opus-5-5', label: 'Opus 5.5', isDefault: false, efforts: ['low', 'high', 'xhigh'],
      effortOptions: [{ value: 'low', label: 'Low' }, { value: 'high', label: 'High' }, { value: 'xhigh', label: 'Extra high' }],
      description: 'Most capable for ambitious work', supportsFastMode: true },
    { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', isDefault: true, efforts: [], description: 'Fast everyday work' },
  ],
  context: null,
};
const OPENCODE: ChatSettingsOptions = {
  ...CLAUDE, sessionId: 'opencode_test', agent: 'opencode', permissionMode: 'own', reportedPermissionMode: 'ask',
  permissionModes: ['ask', 'full-access'], planSupported: false, interactionMode: null, effort: null,
  model: 'omlx/a', models: [{ id: 'omlx/a', label: 'Local A', isDefault: false, efforts: [] }],
};

function texts(node: TestRenderer.ReactTestInstance): string {
  return node.findAll((n) => typeof n.type === 'string').map((n) => n.children.filter((c) => typeof c === 'string').join('')).join(' ');
}

function buttonWith(root: TestRenderer.ReactTestInstance, text: string): TestRenderer.ReactTestInstance {
  const found = root.findAll((n) => n.type === 'button' && texts(n).includes(text));
  assert.ok(found.length > 0, `no button with ${text}`);
  return found[0]!;
}

for (const [agentLabel, model, label, editable] of [
  ['OpenCode', 'ollama/harbour-model', 'ollama/Harbour Model', true],
  ['Pi', 'scratch/local-preview', 'Local preview', false],
] as const) {
  test(`the ${agentLabel} composer shows the selected model when its options arrive`, async (t) => {
    const sessionId = `${agentLabel.toLowerCase()}~session`;
    const options: ChatSettingsOptions = {
      sessionId, model, modelEditable: editable, models: [{ id: model, label, isDefault: true, efforts: [] }],
      context: null, effort: null, fastMode: null,
    };
    const response = Promise.withResolvers<Response>();
    const fetchOptions = t.mock.method(globalThis, 'fetch', () => response.promise);
    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(<ChatComposerPickers sessionId={sessionId} agentLabel={agentLabel} />);
    });
    t.after(() => { act(() => renderer.unmount()); });
    assert.equal(fetchOptions.mock.calls[0].arguments[0], `/api/chats/${sessionId}/options`);
    assert.equal(renderer.toJSON(), null);

    await act(async () => response.resolve(Response.json(options)));
    const trigger = renderer.root.findByProps({ 'aria-label': `Model and reasoning effort for ${agentLabel}` });
    assert.equal(trigger.props.title, model);
    assert.ok(texts(trigger).includes(label));
  });
}

test('a read-only chat shows its current model and keeps default pins available', () => {
  const options = { ...OPENCODE, modelEditable: false, pinsDefault: true };
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(<ModelPanel options={options} pending={null} onSet={() => {}} onClose={() => {}} />);
  });
  const current = renderer.root.findByProps({ role: 'radio', 'aria-checked': true });
  assert.equal(current.props.disabled, true);
  assert.equal(renderer.root.findByProps({ 'aria-pressed': false }).props.disabled, false);
  act(() => renderer.unmount());
});

// ── width ──────────────────────────────────────────────────────────────────

test('width: Orca normalising, labels and token widths', () => {
  assert.equal(normalizeNativeChatWidth('wide'), 'wide');
  assert.equal(normalizeNativeChatWidth('full'), 'full');
  assert.equal(normalizeNativeChatWidth('huge'), 'comfortable');
  assert.equal(normalizeNativeChatWidth(undefined), 'comfortable');
  assert.deepEqual(getChatWidthOptions().map((o) => o.label), ['Comfortable', 'Wide', 'Full']);
  assert.equal(nativeChatContentMaxWidth('comfortable'), 'var(--size-chat-comfortable)');
  assert.equal(nativeChatContentMaxWidth('wide'), 'var(--size-chat-wide)');
  assert.equal(nativeChatContentMaxWidth('full'), 'none');
});

test('width: one global setting in localStorage; Comfortable is stored as nothing', () => {
  const store = new Map<string, string>();
  const previous = (globalThis as { localStorage?: unknown }).localStorage;
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
  try {
    assert.equal(readChatWidth(), 'comfortable');
    writeChatWidth('wide');
    assert.equal(store.get(NATIVE_CHAT_WIDTH_STORAGE_KEY), 'wide');
    assert.equal(readChatWidth(), 'wide');
    writeChatWidth('comfortable');
    assert.equal(store.has(NATIVE_CHAT_WIDTH_STORAGE_KEY), false);
    store.set(NATIVE_CHAT_WIDTH_STORAGE_KEY, 'nonsense');
    assert.equal(readChatWidth(), 'comfortable');
  } finally {
    (globalThis as { localStorage?: unknown }).localStorage = previous;
  }
});

// ── permission copy (Orca's labels and table) ──────────────────────────────

test('permission copy follows Orca', () => {
  assert.deepEqual(AGENT_CHAT_PERMISSION_MODES_BY_AGENT.opencode, ['ask', 'full-access']);
  assert.equal(nativeChatPermissionModeLabel('auto'), 'Approve for me');
  assert.equal(nativeChatPermissionCurrentLabel('own'), "Agent's own settings");
  assert.equal(nativeChatPermissionModeDescription('full-access', 'codex'), 'Never asks; can edit any file and use the network');
  assert.equal(nativeChatPermissionModeDescription('ask', 'claude'), "Asks before edits and commands your settings don't allow");
  assert.equal(nativeChatPermissionModeDescription('ask', 'opencode'), "Asks before edits or commands it isn't already allowed to make");
});

test('model search: every typed word, anywhere in the id, label or description', () => {
  const model = { id: 'claude-opus-5-5', label: 'Opus 5.5', description: 'Most capable for ambitious work' };
  assert.equal(modelMatches(model, 'opus 5.5'), true);
  assert.equal(modelMatches(model, 'claude 5'), true);
  assert.equal(modelMatches(model, 'ambitious'), true);
  assert.equal(modelMatches(model, 'sonnet'), false);
  assert.equal(modelMatches(model, ''), true);
});

test('levels: Orca names and short forms; Fire\'s trigger shows the effort rung and fast', () => {
  assert.equal(nativeChatLevelLabel('xhigh'), 'Extra high');
  assert.equal(nativeChatLevelShortLabel('xhigh'), 'XHigh');
  assert.equal(nativeChatLevelShortLabel('medium'), 'Med');
  assert.equal(nativeChatLevelShortLabel('high'), 'High');
  assert.equal(nativeChatLevelShortLabel('turbo', 'Turbo!'), 'Turbo!');
  assert.deepEqual(modelTriggerFacts(CLAUDE), ['xhigh']);
  assert.deepEqual(modelTriggerFacts({ ...CLAUDE, fastMode: true }), ['xhigh', 'fast']);
  assert.deepEqual(modelTriggerFacts(OPENCODE), []);
});

// ── the permission picker ──────────────────────────────────────────────────

test('permissions: Claude has four modes with a line each, the current marked; a pick reports the mode', () => {
  const picked: string[] = [];
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(
      <PermissionModeList modes={['ask', 'accept-edits', 'auto', 'full-access']} agent="claude" current="full-access" disabled={false} onSelect={(m) => picked.push(m)} />,
    );
  });
  const root = renderer.root;
  const rows = root.findAll((n) => n.type === 'button' && n.props.role === 'radio');
  assert.deepEqual(rows.map((r) => r.props['data-mode']), ['ask', 'accept-edits', 'auto', 'full-access']);
  assert.deepEqual(rows.map((r) => r.props['aria-checked']), [false, false, false, true]);
  act(() => buttonWith(root, 'Accept edits').props.onClick());
  assert.deepEqual(picked, ['accept-edits']);
});

test('permissions: OpenCode has two modes; a write in flight disables them', () => {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(
      <PermissionModeList modes={['ask', 'full-access']} agent="opencode" current="own" disabled onSelect={() => {}} />,
    );
  });
  const rows = renderer.root.findAll((n) => n.type === 'button' && n.props.role === 'radio');
  assert.deepEqual(rows.map((r) => r.props['data-mode']), ['ask', 'full-access']);
  assert.ok(rows.every((r) => r.props.disabled === true && r.props['aria-checked'] === false));
});

// ── the context card ───────────────────────────────────────────────────────

// Orca's facts as agentSession.options and the journal carry them (AgentSessionContextUsage).
const REPORT_USED = {
  kind: 'report', model: 'claude-opus-5-5', usedTokens: 470_100, windowTokens: 1_000_000, percentage: 47, capturedAt: 10,
  categories: [
    { name: 'Messages', tokens: 37_111 },
    { name: 'MCP tools', tokens: 531_738, deferred: true },
    { name: 'Free space', tokens: 896_292 },
    { name: 'Empty', tokens: 0 },
    { name: 'Skills', tokens: 9_934 },
    { name: 'Skills', tokens: 10 },
  ],
};
const report = () => chatContextUsage({ current: { used: REPORT_USED } })!;
const ESTIMATE = { used: { kind: 'estimate', capturedAt: 20, usage: { inputTokens: 1_000, cacheReadInputTokens: 35_000, cacheCreationInputTokens: 797, outputTokens: 50 } },
  window: { tokens: 262_144, capturedAt: 20 } };

test('context: Orca counts, rows largest first as a share of the window, repeats keyed, empties dropped', () => {
  assert.equal(formatContextTokenCount(470_100), '470.1k');
  assert.equal(formatContextTokenCount(1_000_000), '1M');
  assert.equal(formatContextTokenCount(999_960), '1M');
  assert.equal(formatContextTokenCount(18_000), '18k');
  assert.equal(formatContextTokenCount(812), '812');
  const usage = report();
  assert.deepEqual(usage.rows.map((r) => [r.name, r.percentage]), [
    ['Free space', 89.6], ['MCP tools', 53.2], ['Messages', 3.7], ['Skills', 1], ['Skills', 0],
  ]);
  assert.deepEqual(keyContextUsageRows(usage.rows).map((r) => r.key).slice(-2), ['0:Skills', '1:Skills']);
  assert.deepEqual(contextUsageRingReadout({ ...usage, percentage: 120 }), { filled: 100, critical: true, tokens: { used: '470.1k', window: '1M' } });
  assert.equal(contextUsageLabel(usage), 'Context 470.1k of 1M tokens, 47% used');
  // The latest turn's estimate is newer than the host's report, so it wins, with no breakdown.
  const estimate = chatContextUsage({ current: { used: REPORT_USED } }, ESTIMATE)!;
  assert.equal(estimate.estimated, true);
  assert.equal(estimate.usedTokens, 36_797);
  assert.deepEqual(estimate.rows, [], 'an estimate has no breakdown');
  // A percentage alone: no tokens, the ring's label says only the share.
  const share = chatContextUsage(null, { used: { kind: 'percentage', percentage: 41.26, capturedAt: 1 } })!;
  assert.equal(contextUsageLabel(share), 'Context 41% used');
  assert.equal(chatContextUsage(null, { used: { kind: 'unknown', capturedAt: 1 } }), null);
});

test("context: the card shows Orca's head, the bar, the counted rows, the deferred rows in tokens; an estimate says so", () => {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(<ContextUsageCard usage={report()} />);
  });
  const text = texts(renderer.root);
  assert.match(text, /Context/);
  assert.match(text, /470\.1k\/1M \(47%\)/);
  assert.match(text, /Free space 89\.6%/);
  assert.match(text, /Loaded on demand\. Not counted in the used total\.\s+MCP tools 531\.7k/);
  assert.doesNotMatch(text, /MCP tools 53\.2%/);
  assert.equal(renderer.root.findByProps({ role: 'progressbar' }).props['aria-valuenow'], 47);
  act(() => renderer.update(<ContextUsageCard usage={chatContextUsage(null, ESTIMATE)!} />));
  assert.match(texts(renderer.root), /36\.8k\/262\.1k \(14%\)/);
  assert.match(texts(renderer.root), /Estimated from the last response/);
});

test('popover: above the trigger, aligned start, centre or end, kept 8px inside the window', () => {
  const view = { width: 1280, height: 800 };
  const rect = { left: 600, right: 700, top: 740 };
  assert.deepEqual(popoverPlace(rect, view, 'center', 288, 8), { left: 506, bottom: 68, width: 288, maxHeight: 724 });
  assert.equal(popoverPlace(rect, view, 'start', 288).left, 600);
  assert.equal(popoverPlace(rect, view, 'end', 384).left, 316);
  assert.equal(popoverPlace({ left: 1250, right: 1270, top: 740 }, view, 'start', 288).left, 1280 - 288 - 8);
});

// ── the model picker ───────────────────────────────────────────────────────

test('model: search, the models, the current one with its Effort and Speed on its row; picks write, the current value does not', () => {
  const sets: [string, string][] = [];
  let closed = 0;
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(<ModelPanel options={CLAUDE} pending={null} onSet={(k, v) => sets.push([k, v])} onClose={() => closed++} />);
  });
  const root = renderer.root;
  assert.ok(root.findByProps({ type: 'search' }));
  const row = root.find((n) => n.props.className === 'fm-model-row' && n.props['data-current'] === 'true');
  assert.match(texts(row), /Opus 5\.5/);
  const effort = row.findByProps({ 'aria-label': 'Effort' });
  const speed = row.findByProps({ 'aria-label': 'Speed' });
  assert.deepEqual(effort.findAllByType('option').map((o) => texts(o)), ['Low', 'High', 'Extra high']);
  assert.deepEqual(speed.findAllByType('option').map((o) => texts(o)), ['Standard', 'Fast']);
  assert.deepEqual([effort.props.value, speed.props.value], ['xhigh', 'false']);
  assert.equal(root.findAll((n) => n.props.className === 'fm-option-rows').length, 0, 'no rows under the list');
  act(() => buttonWith(root, 'Opus 5.5').props.onClick()); // current: nothing written
  act(() => buttonWith(root, 'Sonnet 5.5').props.onClick());
  assert.equal(closed, 0, 'a model pick keeps the list open');
  act(() => effort.props.onChange({ target: { value: 'xhigh' } })); // current: nothing written, closes
  act(() => effort.props.onChange({ target: { value: 'high' } }));
  act(() => speed.props.onChange({ target: { value: 'true' } }));
  assert.deepEqual(sets, [['model', 'claude-sonnet-5-5'], ['effort', 'high'], ['fastMode', 'true']]);
  assert.equal(closed, 2, 'an effort pick closes the picker');
  // Only the current model's row carries its settings.
  assert.equal(root.findAllByType('select').length, 2);
});

test('model: a write in flight disables its select; a level the model does not offer shows as a dash', () => {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(<ModelPanel options={{ ...CLAUDE, effort: 'max' }} pending="effort" onSet={() => {}} onClose={() => {}} />);
  });
  const effort = renderer.root.findByProps({ 'aria-label': 'Effort' });
  assert.equal(effort.props.disabled, true);
  assert.equal(effort.props.value, '');
  assert.equal(texts(effort.findAllByType('option')[0]!), '—');
  assert.equal(renderer.root.findByProps({ 'aria-label': 'Speed' }).props.disabled, false);
});

test('model: no Effort or Speed rows for a model without them; search filters; a write in flight disables', () => {
  const many = { ...OPENCODE, models: Array.from({ length: 12 }, (_, i) => ({ id: `m${i}`, label: `Model ${i}`, isDefault: false, efforts: [] })) };
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(<ModelPanel options={many} pending="model" onSet={() => {}} onClose={() => {}} />);
  });
  assert.doesNotMatch(texts(renderer.root), /Effort|Speed/);
  act(() => renderer.root.findByProps({ type: 'search' }).props.onChange({ target: { value: 'model 1' } }));
  const rows = renderer.root.findAll((n) => n.type === 'button' && n.props.role === 'radio');
  assert.deepEqual(rows.map((r) => r.props.title), ['m1', 'm10', 'm11']);
  assert.ok(rows.every((r) => r.props.disabled === true));
  act(() => renderer.root.findByProps({ type: 'search' }).props.onChange({ target: { value: 'nothing here' } }));
  assert.match(texts(renderer.root), /No matches/);
});

// ── the "where" line ───────────────────────────────────────────────────────

const WHERE: ChatWhere = {
  sessionId: 'claude_test', machine: 'Studio Mac', worktreeId: 'r1::/x/Fire', checkout: 'Fire',
  kind: 'main', path: '/x/Fire', branch: 'wave-2', head: '0123456',
};

test('where: Orca git identity and widths', () => {
  assert.deepEqual(workspaceIdentity({ branch: 'refs/heads/main', head: null })?.label, 'main');
  assert.equal(workspaceIdentity({ branch: '', head: 'abcdef1234' })?.label, 'Commit abcdef1 (not a branch)');
  assert.equal(workspaceIdentity({ branch: null, head: null }), null);
  const wide = workspaceLineParts(WHERE, 600);
  assert.deepEqual([wide.machine, wide.checkout, wide.kind, wide.identity?.label], ['Studio Mac', 'Fire', 'Main checkout', 'wave-2']);
  const mid = workspaceLineParts(WHERE, 420);
  assert.deepEqual([mid.machine, mid.checkout], [null, 'Fire']);
  const narrow = workspaceLineParts(WHERE, 300);
  assert.deepEqual([narrow.machine, narrow.checkout, narrow.identity?.label], [null, null, 'wave-2']);
  const folder = workspaceLineParts({ ...WHERE, kind: 'folder', branch: null, head: null }, 420);
  assert.deepEqual([folder.machine, folder.checkout, folder.kind, folder.identity], ['Studio Mac', 'Fire', 'Folder', null]);
});

test('where: the line renders machine, checkout · kind and the branch in mono', () => {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(<ChatWorkspaceLine where={WHERE} widthPx={640} />);
  });
  const text = texts(renderer.root);
  assert.match(text, /Studio Mac/);
  assert.match(text, /Fire/);
  assert.match(text, /· Main checkout/);
  assert.ok(renderer.root.findAll((n) => String(n.props.className ?? '').includes('fm-where-mono')).length === 1);
});

// ── the API client ─────────────────────────────────────────────────────────

test('api: setChatOption posts the key and value and answers the new options', async () => {
  const calls: [string, RequestInit | undefined][] = [];
  const ok = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const fetcher = async (url: string, init?: RequestInit) => {
    calls.push([url, init]);
    return url.endsWith('/where') ? ok(WHERE) : ok({ ok: true, key: 'effort', value: 'high', options: { ...CLAUDE, effort: 'high' } });
  };
  const next = await setChatOption('claude_test', 'effort', 'high', fetcher);
  assert.equal(next.effort, 'high');
  assert.equal(calls[0]![0], '/api/chats/claude_test/options');
  assert.equal(calls[0]![1]?.method, 'POST');
  assert.deepEqual(JSON.parse(String(calls[0]![1]?.body)), { key: 'effort', value: 'high' });
  assert.equal((await fetchChatWhere('claude_test', fetcher)).branch, 'wave-2');
  const refusing = async () => ok({ ok: false, error: "'turbo' is not an effort for this chat's model." }, 400);
  await assert.rejects(setChatOption('claude_test', 'effort', 'turbo', refusing), /not an effort/);
});

test('remember starts off and can save the already active model', () => {
  const sets: [string, string][] = [];
  const preference = { key: 'remember:model', title: 'Remember model for future sessions',
    value: 'previous', choices: [{ value: 'omlx/a', label: 'Local A' }], editable: true };
  const options = { ...OPENCODE, settings: [preference] };
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(<ModelPanel options={options} pending={null}
      onSet={(key, model) => sets.push([key, model])} onClose={() => {}} />);
  });
  const root = renderer.root;
  assert.match(texts(root), /Saved model.*previous/);
  assert.equal(buttonWith(root, 'Off').props['aria-checked'], true);
  act(() => buttonWith(root, 'Local A').props.onClick());
  act(() => buttonWith(root, 'On').props.onClick());
  assert.deepEqual(sets, []);
  act(() => buttonWith(root, 'Local A').props.onClick());
  assert.deepEqual(sets, [['remember:model', 'omlx/a']]);
  act(() => renderer.unmount());
});
