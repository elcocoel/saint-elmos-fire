// With Orca's organization on, the Orca panel draws Orca's rows (packages/orca-sidebar's planPanel over the
// engine's reads), in their order and at their depth, and nothing of its own. Fire's tree is given here in another
// order, newest activity first the other way round, flat where Orca nests, and with a workspace Orca does not list:
// the panel's order and nesting must still be the plan's, so a sort or filter of its own fails this test.
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';

import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import { OrcaPanel } from '../src/OrcaPanel.tsx';
import { loadOrganizer } from '../src/orca-organizer.ts';
import { GroupWorkspacesContext, type GroupWorkspaces } from '../src/open-beside.tsx';
import type { OrcaTree, TreeChat, TreeWorkspace } from '@elmo/orca-client/orca-tree.ts';

const reads = JSON.parse(fs.readFileSync(
  new URL('../../orca-sidebar/tests/fixtures/scratch-1.4.308.reads.json', import.meta.url), 'utf8')) as {
    repos: { id: string; displayName: string }[];
    worktrees: { id: string; repoId: string; displayName: string }[];
    ui: Record<string, unknown>;
  };
const NOW = 1794785437832;
const FEAT_A = reads.worktrees.find((w) => w.displayName === 'feat-a')!.id;
const STRAY = 'stray::/scratch/not-in-orca';

const chat = (sessionId: string, lastActiveAt: number): TreeChat => ({
  sessionId, title: `Title ${sessionId}`, agent: 'codex', state: 'done', background: false, outcome: 'success',
  lastActiveAt, selectable: true,
});
// Fire's tree: projects and workspaces in the reverse of Orca's order, newest activity on the ones Orca puts last.
const workspaces: TreeWorkspace[] = [...reads.worktrees].reverse().map((w, i) => ({
  id: w.id, name: w.displayName, status: null, lastActivityAt: NOW - i * 1000, unread: false, pinned: false,
  unregistered: false, repo: w.repoId,
  chats: w.id === FEAT_A ? [chat('codex_new', NOW), chat('codex_old', NOW - 50_000)] : [chat(`codex_${i}`, NOW - i * 1000)],
}));
const TREE: OrcaTree = {
  capturedAt: NOW, selected: null, live: true,
  sidebar: { activeWorkspace: null, preferences: {}, statuses: [] },
  projects: [...reads.repos].reverse().map((repo) => ({
    id: repo.id, name: repo.displayName, lastActiveAt: NOW,
    workspaces: workspaces.filter((w) => w.repo === repo.id),
  })).concat([{ id: 'stray', name: 'Stray', lastActiveAt: NOW + 1, workspaces: [{
    id: STRAY, name: 'stray', status: null, lastActivityAt: NOW + 1, unread: false, pinned: false, unregistered: false,
    chats: [chat('codex_stray', NOW + 1)] }] }]),
};
// feat-a's agents as worktree.ps lists them: the card draws Orca's rows (its order: the session that started first
// first), with Orca's titles and dots, never Fire's newest first. The full layout lists them one row each.
const agent = (session: string, title: string, state: string, at: number) => ({
  paneKey: `structured-agent-session-${session}`, parentPaneKey: null, state, agentType: 'codex', prompt: title,
  taskTitle: null, displayName: null, conversationName: title, lastAssistantMessage: `${title} said this.`, toolName: null,
  toolInput: null, interrupted: false, stateStartedAt: at, updatedAt: at,
  mainAgent: { state, stateStartedAt: at, outcome: state === 'done' ? 'success' : null } });
const answer = {
  ...reads, ui: { ...reads.ui, agentActivityDisplayMode: 'full' }, chatOrder: { [FEAT_A]: ['codex_new', 'codex_old'] },
  window: { tabs: [], paneChats: {}, ps: { worktrees: [{ worktreeId: FEAT_A, liveTerminalCount: 1, agents: [
    agent('codex_new', 'The newer one', 'working', NOW - 60_000), agent('codex_old', 'The older one', 'done', NOW - 50 * 60_000)] }] } },
  version: 'v1',
};

const sent: [string, unknown][] = [];
function stubPage(context: test.TestContext, served: unknown = answer) {
  sent.length = 0;
  const scope = globalThis as Record<string, unknown>;
  const saved = ['window', 'document', 'fetch'].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  const page = new EventTarget();
  Object.defineProperty(globalThis, 'window', { configurable: true, value: page });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: Object.assign(new EventTarget(), { visibilityState: 'visible' }) });
  const asked: string[] = [];
  scope.fetch = async (url: string, init?: RequestInit) => {
    asked.push(url);
    if (typeof init?.body === 'string') sent.push([url, JSON.parse(init.body)]);
    return new Response(JSON.stringify(served), { status: 200 });
  };
  context.after(() => {
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
  return asked;
}

const workspacePanel = { refresh: async () => {}, visible: true, setVisible: () => {}, duplicatePins: false,
  preferences: {}, updatePrefs: () => {} };

async function draw(orcaOrder: boolean, extra: Partial<React.ComponentProps<typeof OrcaPanel>> = {},
  groups: GroupWorkspaces | null = null) {
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(<GroupWorkspacesContext.Provider value={groups}><OrcaPanel tree={TREE} error={null} selectedId={null} onSelect={() => {}}
      workspacePanel={workspacePanel} orcaOrder={orcaOrder} {...extra} /></GroupWorkspacesContext.Provider>);
  });
  // The organizer loads and the first read lands.
  await loadOrganizer();
  for (let i = 0; i < 5; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  return renderer;
}

// What the panel drew, top to bottom: section titles and workspace cards with how far in each sits.
function drawn(renderer: TestRenderer.ReactTestRenderer): string[] {
  return renderer.root.findAll((node) =>
    (typeof node.type === 'string' && node.props.className === 'fm-shead-title')
    || (typeof node.type !== 'string' && node.props.workspace && typeof node.props.depth === 'number' && 'listed' in node.props),
  ).map((node) => typeof node.type === 'string'
    ? `header ${node.children.join('')}`
    : `workspace ${node.props.workspace.id} ${node.props.depth}`)
    // A memoised row is found twice (the memo and the function inside it): one line per row.
    .filter((line, i, lines) => !(line.startsWith('workspace ') && lines[i - 1] === line));
}

test("Orca's organization: the panel draws the plan's rows in its order and nesting, and none of its own", async (context) => {
  const asked = stubPage(context);
  const renderer = await draw(true);
  try {
  const organizer = await loadOrganizer();
  const plan = organizer.planPanel(answer);
  const expected = plan.rows.flatMap((row) =>
    row.kind === 'header' ? [`header ${row.name}`] : row.kind === 'workspace' ? [`workspace ${row.id} ${row.depth}`] : []);
  const got = drawn(renderer).filter((line) => !line.startsWith('header ') || expected.includes(line));
  assert.deepEqual(got, expected);
  assert.ok(expected.some((line) => line.endsWith(' 1')), 'the world nests a workspace');
  assert.ok(!drawn(renderer).some((line) => line.includes(STRAY)), 'a workspace Orca does not list is not drawn');
  assert.ok(!drawn(renderer).includes('header Now'), 'no Now section');
  assert.ok(asked.some((url) => url.startsWith('/api/orca/organizer')));
  // The card draws Orca's agent rows for it: Orca's order, Orca's titles and a dot for every state, Orca's names.
  const card = organizer.planPanel(answer, undefined, { ...answer.window, now: Date.now() }).rows
    .find((row) => row.kind === 'workspace' && row.id === FEAT_A);
  assert.ok(card && card.kind === 'workspace' && card.agents === 'rows');
  const buttons = renderer.root.findAll((node) => node.type === 'button' && typeof node.props['data-session-id'] === 'string');
  assert.deepEqual(buttons.map((node) => node.props['data-session-id']),
    card.agentRows.map((row) => row.key.replace('structured-agent-session-', '')));
  const text = (node: TestRenderer.ReactTestInstance): string =>
    node.children.map((child) => typeof child === 'string' ? child : text(child)).join('');
  assert.deepEqual(buttons.map((node) => text(node.find((n) => n.props.className === 'fm-label'))), card.agentRows.map((row) => row.title));
  assert.deepEqual(buttons.map((node) => node.find((n) => n.props.className === 'fm-dot').props['data-s']), card.agentRows.map((row) => row.dot));
  assert.ok(card.agentRows.some((row) => row.dot === 'done'), 'a finished agent keeps its dot');
  } finally { act(() => renderer.unmount()); }
});

test("Fire's earlier one: the switch off asks nothing of the organizer and draws Fire's own order", async (context) => {
  const asked = stubPage(context);
  const renderer = await draw(false);
  try {
  assert.equal(asked.filter((url) => url.startsWith('/api/orca/organizer')).length, 0);
  assert.ok(drawn(renderer).some((line) => line.includes(STRAY)), "Fire's tree is drawn as it is");
  } finally { act(() => renderer.unmount()); }
});

test("an agent Fire lists no chat for presses as Orca's row does: its workspace first, then its terminal", async (context) => {
  // Orca's pane key for a terminal agent is <tab>:<leaf>; the engine names its live terminal (paneTerminals).
  const inTerminal = { ...agent('none', 'In a terminal', 'working', NOW - 1000), paneKey: 'tab1:leaf1', agentType: 'claude' };
  const [card] = answer.window.ps.worktrees;
  const served = { ...answer, window: { ...answer.window, paneTerminals: { 'tab1:leaf1': 'term_1' },
    ps: { worktrees: [{ ...card, agents: [...card.agents, inTerminal] }] } } };
  const asked = stubPage(context, served);
  const opened: [string, string, string][] = [];
  const renderer = await draw(true, { onOpenAgentTerminal: (workspace, handle, title) => { opened.push([workspace, handle, title]); } });
  try {
    const row = renderer.root.find((node) => node.type === 'button' && node.props['data-orca-agent-pane'] === 'tab1:leaf1');
    assert.equal(row.props['aria-disabled'], undefined, 'the row can be pressed, as in Orca');
    await act(async () => { row.props.onClick(); });
    for (let i = 0; i < 5; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    assert.ok(asked.includes('/api/orca/sidebar/activate'), 'its workspace is activated first');
    assert.deepEqual(opened.map(([workspace, handle]) => [workspace, handle]), [[FEAT_A, 'term_1']]);
  } finally { act(() => renderer.unmount()); }
});

test("a fold is Orca's own: pressing a header writes Orca's whole collapsedGroups through ui.set", async (context) => {
  stubPage(context);
  const renderer = await draw(true);
  try {
    const organizer = await loadOrganizer();
    const header = organizer.planPanel(answer).rows.find((row) => row.kind === 'header' && !row.collapsed);
    assert.ok(header && header.kind === 'header');
    const served = (answer.ui as { collapsedGroups?: string[] }).collapsedGroups ?? [];
    const button = renderer.root.find((node) => node.type === 'button' && node.props.className?.includes('fm-shead-button')
      && node.findAll((n) => n.props.className === 'fm-shead-title').some((n) => n.children.join('') === header.name));
    const headerButton = () => renderer.root.find((node) => node.type === 'button' && node.props.className?.includes('fm-shead-button')
      && node.findAll((n) => n.props.className === 'fm-shead-title').some((n) => n.children.join('') === header.name));
    act(() => { button.props.onClick(); });
    assert.equal(headerButton().props['aria-expanded'], false, 'the fold shows at once, before Orca answers');
    for (let i = 0; i < 5; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    assert.deepEqual(sent, [['/api/orca/sidebar/settings', { ui: { collapsedGroups: [...served, header.collapseKey] } }]]);
    // Orca's answer draws, whatever it is: this one did not keep the fold, so the header is open again.
    assert.equal(headerButton().props['aria-expanded'], true);
  } finally { act(() => renderer.unmount()); }
});

test("Orca's card has no drawer: no caret, no branch mark, a press selects, and workers sit under their coordinator", async (context) => {
  // A coordinator with three workers: one asking, two idle (Orca folds two or more idle children behind their count).
  // The panel's clock is the page's, so the states are fresh against it.
  const T = Date.now();
  const lead = agent('codex_new', 'The coordinator', 'working', T - 60_000);
  const worker = (session: string, title: string, state: string, at: number) =>
    ({ ...agent(session, title, state, at), parentPaneKey: lead.paneKey });
  const served = { ...answer, window: { ...answer.window, ps: { worktrees: [{ worktreeId: FEAT_A, liveTerminalCount: 1, agents: [
    lead, agent('codex_old', 'The older one', 'done', T - 50 * 60_000),
    worker('w_ask', 'A worker asking', 'blocked', T - 30_000),
    worker('w_idle1', 'An idle worker', 'idle', T - 20 * 60_000),
    worker('w_idle2', 'Another idle worker', 'idle', T - 25 * 60_000)] }] } } };
  const asked = stubPage(context, served);
  const renderer = await draw(true);
  try {
    const cardRow = () => renderer.root.find((node) => node.type === 'button' && node.props['data-workspace-key'] === FEAT_A);
    const shown = () => renderer.root.findAll((node) => node.type === 'button' && typeof node.props['data-session-id'] === 'string')
      .map((node) => node.props['data-session-id'] as string);
    // The title row is Orca's card's: no caret for its agents, no branch mark, nothing the row itself expands; the one fold is its nested workspaces'.
    assert.equal(cardRow().props['aria-expanded'], undefined);
    const own = cardRow().findAll((node) => node.type === 'svg' && ['fm-caret', 'fm-ws-icon'].includes(node.props.className));
    assert.deepEqual(own.map((node) => node.parent!.parent!.parent!.props['data-orca-part'] ?? null), ['ChildToggle']);
    // The agents sit at the card's own level, the workers folded under their coordinator's "+3".
    assert.deepEqual(shown(), ['codex_old', 'codex_new']);
    const coordinator = () => renderer.root.find((node) => node.type === 'button' && node.props['data-session-id'] === 'codex_new');
    assert.equal(coordinator().props['aria-expanded'], false);
    assert.equal(coordinator().find((node) => node.props['data-orca-children'] !== undefined && typeof node.type === 'string').props['data-orca-children'], 3);
    // The card's press selects its workspace and folds nothing, the second press too.
    act(() => { cardRow().props.onClick(); });
    for (let i = 0; i < 5; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    assert.ok(asked.includes('/api/orca/sidebar/activate'));
    act(() => { cardRow().props.onClick(); });
    assert.deepEqual(shown(), ['codex_old', 'codex_new']);
    // "+3" opens the workers: the one asking, then "2 idle", which opens the idle ones.
    const onPlus = { target: { closest: () => true }, preventDefault() {} };
    act(() => { coordinator().props.onClick(onPlus); });
    assert.equal(coordinator().props['aria-expanded'], true);
    assert.deepEqual(shown(), ['codex_old', 'codex_new', 'w_ask']);
    const idle = renderer.root.find((node) => node.type === 'button' && node.props['data-orca-idle-children'] !== undefined);
    assert.equal(idle.props['aria-expanded'], false);
    act(() => { idle.props.onClick(); });
    assert.deepEqual(new Set(shown()), new Set(['codex_old', 'codex_new', 'w_ask', 'w_idle1', 'w_idle2']));
    // The arrow folds them again, as on Orca's tree row.
    act(() => { coordinator().props.onKeyDown({ key: 'ArrowLeft', preventDefault() {} }); });
    assert.deepEqual(shown(), ['codex_old', 'codex_new']);
  } finally { act(() => renderer.unmount()); }
});

test("a family is one block: the parent and its nested workspace in one frame, tied by Orca's guides, banded while active", async (context) => {
  const asked = stubPage(context);
  const renderer = await draw(true);
  try {
    const organizer = await loadOrganizer();
    const rows = organizer.planPanel(answer).rows.flatMap((row) => (row.kind === 'workspace' ? [row] : []));
    const child = rows.find((row) => row.depth > 0)!;
    const parent = rows[rows.indexOf(child) - 1];
    const block = () => renderer.root.find((node) => node.type === 'div' && node.props['data-orca-family'] === parent.frame.root);
    // Both cards sit in the one block, the parent first; the child's frame draws Orca's connectors.
    const frames = block().findAll((node) => node.type === 'div' && typeof node.props['data-orca-card-frame'] === 'string')
      .map((node) => node.props['data-orca-card-frame']);
    assert.deepEqual(frames, [parent.id, child.id]);
    const childFrame = block().find((node) => node.type === 'div' && node.props['data-orca-card-frame'] === child.id);
    assert.ok(childFrame.findAll((node) => node.props['data-worktree-lineage-guides'] !== undefined).length > 0);
    // A workspace with no lineage is its own frame, outside any block.
    const alone = rows.find((row) => !row.frame.family)!;
    const aloneFrame = renderer.root.find((node) => node.type === 'div' && node.props['data-orca-card-frame'] === alone.id);
    assert.equal(aloneFrame.props['data-orca-family-root'], undefined);
    // Selecting the child bands its whole family, as Orca paints the active family.
    assert.equal(block().props['data-orca-family-active'], undefined);
    act(() => { childFrame.find((node) => node.type === 'button' && node.props['data-workspace-key'] === child.id).props.onClick(); });
    for (let i = 0; i < 5; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    assert.ok(asked.includes('/api/orca/sidebar/activate'));
    assert.equal(block().props['data-orca-family-active'], '');
    assert.equal(block().findAll((node) => node.props.className === 'fm-orca-family-band').length, 1);
  } finally { act(() => renderer.unmount()); }
});

test('the child workspaces fold from the title line, and a workspace another group shows carries a small mark', async (context) => {
  const asked = stubPage(context);
  const organizer = await loadOrganizer();
  const rows = organizer.planPanel(answer).rows.flatMap((row) => (row.kind === 'workspace' ? [row] : []));
  const child = rows.find((row) => row.depth > 0)!;
  const parent = rows[rows.indexOf(child) - 1];
  const renderer = await draw(true, {}, { focused: parent.id, others: [child.id] });
  try {
    const row = (id: string) => renderer.root.find((node) => node.type === 'button' && node.props['data-workspace-key'] === id);
    const marks = (id: string) => row(id).findAll((node) => node.type === 'span' && node.props.role === 'img').map((node) => node.props.title);
    // The drawn fold says what it does on hover; its button says it to a screen reader, with its state. No line holds
    // the count alone.
    const fold = () => row(parent.id).find((node) => node.type === 'span' && node.props['data-orca-part'] === 'ChildToggle');
    const button = () => renderer.root.find((node) => node.type === 'button' && node.props.className === 'fm-ws-fold');
    const says = () => [fold().props.title, button().props['aria-label'], button().props['aria-expanded']];
    assert.deepEqual(says(), ['Hide 1 child workspace', 'Hide 1 child workspace', true]);
    assert.equal(renderer.root.findAll((node) => node.props.className === 'fm-ws-detail'
      && node.findAll((part) => part.props['data-orca-part'] === 'ChildToggle').length > 0).length, 0);
    // The mark is on the other group's workspace alone.
    assert.deepEqual(marks(child.id).filter((title) => /^Open in/.test(title ?? '')), ['Open in the other group']);
    assert.deepEqual(marks(parent.id).filter((title) => /^Open in/.test(title ?? '')), []);
    // A press on either folds and does not select.
    let stopped = 0;
    act(() => { fold().props.onClick({ stopPropagation() { stopped += 1; } }); });
    assert.equal(stopped, 1);
    assert.deepEqual(says(), ['Show 1 child workspace', 'Show 1 child workspace', false]);
    act(() => { button().props.onClick(); });
    assert.deepEqual(says(), ['Hide 1 child workspace', 'Hide 1 child workspace', true]);
    assert.ok(!asked.includes('/api/orca/sidebar/activate'));
  } finally { act(() => renderer.unmount()); }
});

test("a project folds after one of its workspaces was opened: the press on its header ends that workspace's reveal", async (context) => {
  // Opening a workspace from its card reveals it: it shows through its project's fold. The project's header still folds
  // when pressed, and stays folded once Orca keeps the fold.
  const served = { ...answer, ui: { ...answer.ui, collapsedGroups: [] as string[] } };
  stubPage(context, served);
  const page = (globalThis as Record<string, unknown>).fetch as typeof fetch;
  (globalThis as Record<string, unknown>).fetch = async (url: string, init?: RequestInit) => {
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) as { ui?: { collapsedGroups?: string[] } } : null;
    if (url === '/api/orca/sidebar/settings' && body?.ui?.collapsedGroups) served.ui = { ...served.ui, collapsedGroups: body.ui.collapsedGroups };
    return page(url, init);
  };
  const renderer = await draw(true);
  try {
    const organizer = await loadOrganizer();
    const rows = organizer.planPanel(served).rows;
    const workspace = rows.find((row) => row.kind === 'workspace' && row.id === FEAT_A)!;
    const header = rows.slice(0, rows.indexOf(workspace)).reverse().find((row) => row.kind === 'header');
    assert.ok(header && header.kind === 'header');
    const headerButton = () => renderer.root.find((node) => node.type === 'button' && node.props.className?.includes('fm-shead-button')
      && node.findAll((n) => n.props.className === 'fm-shead-title').some((n) => n.children.join('') === header.name));
    act(() => { renderer.root.find((node) => node.type === 'button' && node.props['data-workspace-key'] === FEAT_A).props.onClick(); });
    for (let i = 0; i < 5; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    assert.equal(headerButton().props['aria-expanded'], true, 'the opened workspace shows, its project open');
    act(() => { headerButton().props.onClick(); });
    for (let i = 0; i < 5; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    assert.deepEqual(served.ui.collapsedGroups, [header.collapseKey], 'the fold went to Orca');
    assert.equal(headerButton().props['aria-expanded'], false, 'and the project is folded');
  } finally { act(() => renderer.unmount()); }
});
