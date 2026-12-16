// An Orca bot's right panel as Orca 1.4.301 draws its bot page (packages/side-pane/src/bot-page/BotPagePanel.tsx):
// labelled tabs with counts, Home's empty state and Automations, Connectors' empty state, Chats' rows and their
// actions, and the hover card's state words.
import assert from 'node:assert/strict';
import test from 'node:test';

import { register } from 'node:module';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import type { BotPageTab } from '../src/bot-page/BotPagePanel.tsx';
import type { BotPage } from '@elmo/orca-client/bot-page.ts';
import type { TreeBot } from '@elmo/orca-client/orca-tree.ts';

// The panel imports its stylesheet: stub .css for this ESM import (register-css.cjs covers require only).
register('data:text/javascript,' + encodeURIComponent(
  "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
));
const { BotPagePanel, compactTabs } = await import('../src/bot-page/BotPagePanel.tsx');
const { BotItemView, QuestionCard } = await import('../src/bot-page/BotItemView.tsx');
const { openBotItemLink } = await import('../src/bot-page/BotPageFrame.tsx');
const { BotHoverCard, botHoverState } = await import('../src/bot-page/BotHoverCard.tsx');

const NOW = 1_796_918_000_000;
const BOT: TreeBot = { id: 'scout', name: 'Scout', agent: 'codex', paused: false, homeChat: 'home',
  avatar: { kind: 'initial', color: '#b3dbf4' }, status: 'active', line: null };
const chat = (id: string, extra: Partial<BotPage['chats'][number]> = {}) => ({ id, title: id, origin: 'side', home: false,
  closed: false, tab: true, live: 'idle', unread: false, lastActiveAt: NOW - 60_000, line: 'Here is a short answer.',
  running: 0, needsYou: 0, ...extra });
const PAGE: BotPage = {
  bot: { id: 'scout', name: 'Scout', agent: 'codex', paused: false, homeChat: 'home' },
  line: 'Idle · next 8:00 PM · Look around', needsYou: 0,
  items: { groups: [], count: 0, needsYou: 0 },
  automations: [
    { kind: 'look-around', name: 'Look around', on: true, running: false, failed: false, nextAt: NOW + 1, time: '8 PM' },
    { kind: 'tidy-up', name: 'Tidy memory', on: true, running: false, failed: false, nextAt: NOW + 2, time: null },
  ],
  connectors: [], connectorsNeedingOwner: 0, emptyConnectorLogos: ['slack', 'google', 'linear', 'github'],
  chats: [chat('home', { home: true, title: 'Home Chat' }), chat('draft', { tab: false }), chat('ended', { closed: true, tab: false })],
  readAt: NOW,
};

function render(tab: BotPageTab, page: BotPage | null = PAGE, calls: string[] = [],
  stopWorker?: (chat: string, dispatch: string) => Promise<unknown>) {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(<BotPagePanel bot={BOT} page={page} failed={false} retry={() => {}} tab={tab} stopWorker={stopWorker}
      onTab={(next) => calls.push(`tab:${next}`)} current="home" now={NOW} files={<p>files</p>}
      onOpenChat={(id) => calls.push(`open:${id}`)} onReopenChat={(id) => calls.push(`reopen:${id}`)}
      onHistory={(id) => calls.push(`history:${id}`)} onOpenInOrca={() => calls.push('orca')} onSettings={() => calls.push('settings')} onClose={() => calls.push('close')} />);
  });
  return renderer;
}
/** The rendered words, as a reader sees them (JSX splits "When {name} takes…" into pieces). */
function text(renderer: TestRenderer.ReactTestRenderer): string {
  const walk = (node: unknown): string => typeof node === 'string' ? node
    : Array.isArray(node) ? node.map(walk).join('')
      : node && typeof node === 'object' && 'children' in node ? walk((node as { children: unknown }).children) + ' ' : '';
  return walk(renderer.toJSON());
}

test("Home: the bot's header with its quiet line, Orca's empty items, and Automations with their next run", () => {
  const out = text(render('home'));
  for (const words of ['Scout', 'Idle · next 8:00 PM · Look around', 'No items yet',
    'When Scout takes on something for you, it shows up here with what it is doing and what it needs from you.',
    'Automations', 'Look around', '8 PM', 'Tidy memory', 'Ask Scout in chat to run something on a schedule or when something happens.']) {
    assert.ok(out.includes(words), words);
  }
});

test('the tabs are Home, Connectors, Chats and Files; Home shows its needs-you count', () => {
  const renderer = render('home', { ...PAGE, needsYou: 2 });
  const tabs = renderer.root.findAll((node) => node.props['data-bot-tab'] && node.type === 'button');
  assert.deepEqual(tabs.map((node) => node.props['data-bot-tab']), ['home', 'connectors', 'chats', 'files']);
  assert.equal(tabs[0]!.props['aria-label'], 'Home, 2 need you');
  assert.equal(tabs[0]!.props['aria-selected'], true);
});

test('in a narrow strip only the open tab keeps its title (getTopActivityBarLayout)', () => {
  assert.deepEqual([...compactTabs(1000, 'home', {})], []);
  assert.deepEqual([...compactTabs(330, 'chats', {})].sort(), ['connectors', 'files', 'home']);
});

test("Connectors with none: the logos, Orca's words, and Add a connector opens Orca on the bot", () => {
  const calls: string[] = [];
  const renderer = render('connectors', PAGE, calls);
  assert.ok(text(renderer).includes('Let people reach Scout in Slack, GitHub and Linear, and let it work in your Google and other apps.'));
  const add = renderer.root.find((node) => node.type === 'button' && node.props.className === 'fm-bot-button');
  act(() => add.props.onClick());
  assert.deepEqual(calls, ['orca']);
  const logos = renderer.root.findAll((node) => node.props['data-connector']).map((node) => node.props['data-connector']);
  assert.deepEqual(logos, ['slack', 'google', 'linear', 'github']); // Orca's logos, in its order
});

test('Chats: Home and an open chat open, a closed tab opens again, an ended chat opens its history', () => {
  const calls: string[] = [];
  const renderer = render('chats', PAGE, calls);
  const rows = renderer.root.findAll((node) => node.type === 'button' && node.props['data-bot-chat']);
  assert.deepEqual(rows.map((row) => row.props['data-bot-chat']), ['home', 'draft', 'ended']);
  assert.equal(rows[0]!.props['aria-current'], 'true');
  for (const row of rows) act(() => row.props.onClick());
  assert.deepEqual(calls, ['open:home', 'reopen:draft', 'history:ended']);
});

test("Chats: a worker under its chat opens the worker's own chat; one without a chat stays a line", () => {
  const calls: string[] = [];
  const page: BotPage = { ...PAGE, chats: [chat('home', { home: true, title: 'Home Chat', workers: [
    { key: 'worker:ctx_a', title: 'Weekly plan', state: 'running', dispatchId: 'ctx_a', chat: 'worker-a' },
    { key: 'worker:ctx_b', title: 'In a terminal', state: 'running', dispatchId: 'ctx_b' },
  ] })] };
  const renderer = render('chats', page, calls);
  const opens = renderer.root.findAll((node) => node.type === 'button' && node.props['data-worker-open']);
  assert.deepEqual(opens.map((button) => button.props['data-worker-open']), ['worker:ctx_a']);
  act(() => opens[0]!.props.onClick());
  assert.deepEqual(calls, ['open:worker-a']);
  assert.match(text(renderer), /In a terminal/);
  act(() => renderer.unmount()); // a running worker's time counts each second
});

test("Chats: a terminal worker and a terminal-only run open their terminal; the hover card says agent, result, chat, workspace, branch", async () => {
  const { BotFolderContext } = await import('../src/bot-page/bot-folder.ts');
  const calls: string[] = [];
  const ws = 'repo::/w/sofa';
  const page: BotPage = { ...PAGE, chats: [
    chat('home', { home: true, title: 'Home Chat', workers: [
      { key: 'worker:ctx_t', title: 'Resize photos', state: 'running', dispatchId: 'ctx_t', worktreeId: ws, terminal: 'term_1',
        agent: 'claude', summary: 'Resized 12 photos.', workspace: 'sofa-listing-draft', branch: 'sofa-listing' },
      { key: 'worker:ctx_x', title: 'Nowhere to open', state: 'running', dispatchId: 'ctx_x', worktreeId: ws },
    ] }),
    chat('run-1', { title: 'Nightly photos', origin: 'automation', run: { automationId: 'a1', runId: 'r1', worktreeId: ws }, terminal: 'term_2' }),
  ] };
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(
      <BotFolderContext.Provider value={{ workspace: 'folder:scout', path: '/bots/scout',
        openTerminal: (workspace, handle, title) => calls.push(`terminal:${workspace}:${handle}:${title}`) }}>
        <BotPagePanel bot={BOT} page={page} failed={false} retry={() => {}} tab="chats" onTab={() => {}} current="home" now={NOW}
          files={null} onOpenChat={(id) => calls.push(`open:${id}`)} onReopenChat={() => {}} onHistory={() => {}}
          onOpenInOrca={() => {}} onSettings={() => {}} />
      </BotFolderContext.Provider>);
  });
  const opens = renderer.root.findAll((node) => node.type === 'button' && node.props['data-worker-open']);
  assert.deepEqual(opens.map((button) => button.props['data-worker-terminal']), ['term_1'], 'only the worker Orca lists a terminal for opens');
  act(() => opens[0]!.props.onClick());
  act(() => renderer.root.find((node) => node.type === 'button' && node.props['data-bot-chat'] === 'run-1').props.onClick());
  assert.deepEqual(calls, [`terminal:${ws}:term_1:Resize photos`, `terminal:${ws}:term_2:Nightly photos`]);
  const { WorkerCardForTest } = await import('../src/bot-page/BotPagePanel.tsx');
  const card = TestRenderer.create(<WorkerCardForTest worker={page.chats[0]!.workers![0]!} chat="Home Chat" />);
  assert.equal(text(card).replace(/\s+/g, ' ').trim(),
    'Agent Claude Result Resized 12 photos. Chat Home Chat Workspace sofa-listing-draft Branch sofa-listing');
  act(() => renderer.unmount());
});

test("Chats: a worker's row says what Orca's does: the time it ran, Needs you, Idle, Asking the bot, Status unknown", () => {
  const page: BotPage = { ...PAGE, chats: [chat('home', { home: true, title: 'Home Chat', workers: [
    { key: 'done', title: 'Wrote the plan', state: 'done', startedAt: NOW - 125_000, settledAt: NOW - 1_000, dispatchId: 'd1' },
    { key: 'ask', title: 'Pick a venue', state: 'needs-you', startedAt: NOW, dispatchId: 'd2' },
    { key: 'idle', title: 'Resting', state: 'running', idle: true, startedAt: NOW, dispatchId: 'd3' },
    { key: 'bot', title: 'Checking in', state: 'asking-bot', startedAt: NOW, dispatchId: 'd4' },
    { key: 'gone', title: 'Far away', state: 'unreachable', startedAt: NOW, dispatchId: 'd5' },
    { key: 'bg', title: 'Building', state: 'running', waitsOnBackground: true, startedAt: NOW, dispatchId: 'd6' },
    { key: 'fail', title: 'Broke', state: 'failed', startedAt: NOW - 3_000, settledAt: NOW },
  ] })] };
  const renderer = render('chats', page);
  const slot = (key: string) => {
    const row = renderer.root.find((node) => node.props['data-worker'] === key);
    const meta = row.findAll((node) => node.type === 'span' && (node.props['data-worker-meta'] !== undefined || node.props['data-worker-time'] !== undefined));
    return meta.length ? meta[0]!.children.join('') : null;
  };
  assert.equal(slot('done'), '2m 4s');
  assert.equal(slot('ask'), 'Needs you');
  assert.equal(slot('idle'), 'Idle');
  assert.equal(slot('bot'), 'Asking Scout');
  assert.equal(slot('gone'), 'Status unknown');
  assert.equal(slot('bg'), 'Waiting on its background task');
  assert.equal(slot('fail'), '3s');
  // Stop is offered while a worker is open and has a Dispatch; a settled one has none.
  const stops = renderer.root.findAll((node) => node.type === 'button' && node.props['data-worker-stop']);
  assert.deepEqual(stops.map((button) => button.props['data-worker-stop']), ['ask', 'idle', 'bot', 'gone', 'bg']);
  assert.equal(stops[0]!.props['aria-label'], 'Stop Pick a venue');
  act(() => renderer.unmount());
});

test("Chats: Stop stops the worker as the user, through the chat that started it; a stop Orca can't confirm says so", async () => {
  const sent: string[] = [];
  let receipt: unknown = { state: 'stopping', warning: 'Its terminal is still closing.' };
  const page: BotPage = { ...PAGE, chats: [chat('side-1', { title: 'Trip', workers: [
    { key: 'w', title: 'Booking', state: 'running', startedAt: NOW, dispatchId: 'ctx_w' }] })] };
  const renderer = render('chats', page, [], async (chatId, dispatch) => { sent.push(`${chatId}:${dispatch}`); return receipt; });
  const stop = () => renderer.root.find((node) => node.type === 'button' && node.props['data-worker-stop'] === 'w');
  await act(async () => { stop().props.onClick(); });
  assert.deepEqual(sent, ['side-1:ctx_w']);
  const problem = () => renderer.root.findAll((node) => node.props['data-worker-stop-problem'] !== undefined && node.type === 'span');
  assert.equal(problem()[0]!.children.join(''), 'Orca couldn’t confirm the worker stopped. Its terminal is still closing.');
  receipt = { state: 'stopped', alreadySettled: false };
  await act(async () => { stop().props.onClick(); });
  assert.equal(problem().length, 0);
  act(() => renderer.unmount());
});

test("Chats: a search lists the workers it found apart from their chats, each naming its chat on line 2", () => {
  const page: BotPage = { ...PAGE, chats: [chat('home', { home: true, title: 'Home Chat', workers: [
    { key: 'w1', title: 'Draft the listing', state: 'done', startedAt: NOW - 5_000, settledAt: NOW, branch: 'sofa',
      note: 'from-closed-chat' }] }), chat('other', { title: 'Other' })] };
  const renderer = render('chats', page);
  const search = renderer.root.find((node) => node.type === 'input');
  act(() => search.props.onChange({ target: { value: 'listing' } }));
  const heads = renderer.root.findAll((node) => node.type === 'div' && node.props.className === 'fm-bot-section-title');
  assert.deepEqual(heads.map((head) => head.children.join('')), ['Workers']);
  const line = renderer.root.find((node) => node.type === 'span' && node.props['data-worker-line'] !== undefined);
  assert.equal(line.children.join(''), 'Home Chat · From closed chat · sofa');
});

test('Files is the Explorer it is given; a page not read yet says so', () => {
  assert.ok(text(render('files')).includes('files'));
  assert.ok(text(render('home', null)).includes('Loading…'));
});

test("the hover card says the bot's state and opens its Home", () => {
  assert.equal(botHoverState({ paused: true, status: 'active' }), 'Paused');
  assert.equal(botHoverState({ paused: false, status: 'permission' }), 'Needs you');
  assert.equal(botHoverState({ paused: false, status: 'working' }), 'Working');
  assert.equal(botHoverState({ paused: false, status: 'active' }), 'Idle');
  const opened: string[] = [];
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => { renderer = TestRenderer.create(<BotHoverCard bot={{ ...BOT, line: 'Here is a short answer.' }} age="1m" onOpenHome={() => opened.push('home')} />); });
  assert.ok(text(renderer).includes('Here is a short answer.'));
  const home = renderer.root.find((node) => node.type === 'button' && node.props['aria-label'] === 'Open Scout’s Home');
  act(() => home.props.onClick({ stopPropagation() {} }));
  assert.deepEqual(opened, ['home']);
});

test("Home: rows others wrote on since the user last looked carry a dot, and showing the list marks it opened once", async () => {
  const row = (uid: string, others: string) => ({ uid, number: 1, title: uid, status: 'working', updatedAt: NOW, othersLastEventId: others });
  const page: BotPage = { ...PAGE, items: { count: 2, needsYou: 0, seenEventId: 'e41', groups: [{ id: 'working', title: 'In progress',
    folded: false, items: [row('fresh', 'e42'), row('read', 'e40')] }] } };
  const sent: string[] = [];
  const was = globalThis.fetch;
  globalThis.fetch = (async (_url: string, init?: RequestInit) => { sent.push(String(init?.body ?? '')); return new Response(JSON.stringify({ ok: true, result: {} }), { status: 200 }); }) as typeof fetch;
  try {
    const renderer = render('home', page);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    const dots = renderer.root.findAll((node) => node.props['data-unseen'] !== undefined && typeof node.type === 'string');
    assert.equal(dots.length, 1, 'one new row');
    assert.ok(renderer.root.findByProps({ 'data-item': 'fresh' }).findAll((node) => node.props['data-unseen'] !== undefined).length === 1);
    // The mark moved in Orca: the open list keeps its dots (useBotItemsSeenMark), and nothing is sent again.
    act(() => renderer.update(<BotPagePanel bot={BOT} page={{ ...page, items: { ...page.items, seenEventId: 'e42' } }} failed={false}
      retry={() => {}} tab="home" onTab={() => {}} current="home" now={NOW} files={null} onOpenChat={() => {}} onReopenChat={() => {}}
      onHistory={() => {}} onOpenInOrca={() => {}} onSettings={() => {}} />));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    assert.equal(renderer.root.findAll((node) => node.props['data-unseen'] !== undefined && typeof node.type === 'string').length, 1);
    const opened = sent.filter((body) => body.includes('bots.items.owner.opened'));
    assert.equal(opened.length, 1, 'marked opened once');
    assert.ok(opened[0]!.includes('scout'));
  } finally {
    globalThis.fetch = was;
  }
});

test("an item opens in Home's place with its question and quick replies, the suggested one first; Home brings the list back", async () => {
  const question = { eventId: 'e5', text: 'Two buyers asked.\n\nLowest price?', gist: 'Two buyers asked.',
    decisions: [{ question: 'Lowest price?', replies: [{ label: '200', recommended: false }, { label: '250', detail: 'firm', recommended: true }] }] };
  const page: BotPage = { ...PAGE, needsYou: 1, items: { count: 1, needsYou: 1, groups: [{ id: 'needs_you', title: 'Needs you', folded: false,
    items: [{ uid: 'u2', number: 2, title: 'Price the sofa', status: 'needs_you', updatedAt: NOW, question }] }] } };
  const item = { uid: 'u2', number: 2, title: 'Price the sofa', status: 'needs_you', description: 'Two offers came in.', doneMeans: null,
    chat: { home: true, title: 'Home' }, createdAt: NOW, question, owner: { botId: 'scout', name: 'Scout' }, madeBy: null,
    events: [{ id: 'e4', kind: 'made', at: NOW, actor: { kind: 'bot', botId: 'scout' }, data: { status: 'planned' } },
      { id: 'e5', kind: 'commented', at: NOW, actor: { kind: 'bot', botId: 'scout' }, data: { text: question.text }, ask: { context: 'Two buyers asked.', questions: [{ prompt: 'Lowest price?', options: [{ label: '200' }, { label: '250', detail: 'firm' }], recommended: 1 }] } }] };
  const asked: string[] = [];
  const was = globalThis.fetch;
  globalThis.fetch = (async (url: string) => { asked.push(String(url)); return new Response(JSON.stringify(item), { status: 200 }); }) as typeof fetch;
  try {
    const renderer = render('home', page);
    await act(async () => { renderer.root.findByProps({ 'data-item-open': 'u2' }).props.onClick(); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    assert.deepEqual(asked, ['/api/bots/scout/items/u2']);
    const words = text(renderer);
    for (const said of ['Home', '#2', 'Price the sofa', 'Needs you', 'Item 2 · Home Chat', 'Two offers came in.', 'Activity',
      'Scout', 'added this item', 'Lowest price?', 'Suggested', 'firm']) assert.ok(words.includes(said), `says ${said}`);
    const replies = renderer.root.findAll((node) => node.type === 'button' && node.props['data-quick-reply'] !== undefined);
    assert.deepEqual(replies.map((node) => node.props['data-quick-reply']), ['250', '200'], 'the suggested reply first');
    act(() => { renderer.root.findByProps({ 'data-item-back': '' }).props.onClick(); });
    assert.ok(renderer.root.findAllByProps({ 'data-item-open': 'u2' }).length === 1, 'Home lists the item again');
  } finally {
    globalThis.fetch = was;
  }
});

test("an item's header: the status menu moves it (Waiting asks what it waits on), snoozes it; Assignee reassigns; Chat opens", async () => {
  const page: BotPage = { ...PAGE, items: { count: 1, needsYou: 0, groups: [{ id: 'working', title: 'In progress', folded: false,
    items: [{ uid: 'u3', number: 3, title: 'List the sofa', status: 'working', updatedAt: NOW, othersLastEventId: 'e9' }] }] } };
  const item = { uid: 'u3', number: 3, title: 'List the sofa', status: 'working', description: null, doneMeans: 'Listed on two sites',
    chat: { home: true, title: 'Home', id: 'home', gone: false }, createdAt: NOW, question: null, owner: { botId: 'scout', name: 'Scout' },
    madeBy: null, assignee: null, wait: null, closeNote: null, snoozedUntil: null, lastEventId: 'e9', othersLastEventId: 'e9', links: [],
    bots: [{ id: 'scout', name: 'Scout', paused: false }, { id: 'seller', name: 'Seller', paused: true }],
    events: [{ id: 'e8', kind: 'made', at: NOW, actor: { kind: 'bot', botId: 'scout' }, data: { status: 'planned' } }] };
  const writes: string[] = [];
  const was = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (init?.body) { writes.push(String(init.body)); return new Response(JSON.stringify({ ok: true, result: {} }), { status: 200 }); }
    return new Response(JSON.stringify(item), { status: 200 });
  }) as typeof fetch;
  const calls: string[] = [];
  const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  try {
    const renderer = render('home', page, calls);
    await act(async () => { renderer.root.findByProps({ 'data-item-open': 'u3' }).props.onClick(); });
    await settle();
    const words = text(renderer);
    for (const said of ['In progress', 'Item 3 · Home Chat', 'Assignee', 'Scout', 'Chat', 'Done means', 'Listed on two sites']) {
      assert.ok(words.includes(said), `says ${said}`);
    }
    const menu = (data: string) => act(() => { renderer.root.findByProps({ 'data-item-menu': data }).props.onClick(); });
    const pick = (id: string) => act(() => { renderer.root.findByProps({ 'data-item-menu-pick': id }).props.onClick(); });
    // Waiting asks first; Set Waiting sends the status with its note.
    menu('status');
    const picks = renderer.root.findAll((node) => node.type === 'button' && node.props['data-item-menu-pick'] !== undefined)
      .map((node) => node.props['data-item-menu-pick']);
    assert.deepEqual(picks.slice(0, 6), ['planned', 'working', 'waiting', 'needs_you', 'done', 'canceled']);
    assert.ok(picks.some((id: string) => id.startsWith('snooze-')), 'Snooze presets');
    pick('waiting');
    assert.ok(text(renderer).includes('What is List the sofa waiting on?'));
    act(() => { renderer.root.findByProps({ id: 'wait-u3' }).props.onChange({ target: { value: 'The buyer' } }); });
    await act(async () => { renderer.root.findByProps({ 'data-item-wait': '' }).props.onSubmit({ preventDefault() {} }); });
    await settle();
    assert.ok(writes.some((body) => body.includes('bots.items.owner.status') && body.includes('waiting') && body.includes('The buyer')));
    // A snooze preset.
    menu('status');
    const snooze = renderer.root.findAll((node) => node.type === 'button' && String(node.props['data-item-menu-pick'] ?? '').startsWith('snooze-'))[0]!;
    await act(async () => { snooze.props.onClick(); });
    assert.ok(writes.some((body) => body.includes('bots.items.owner.snooze') && body.includes('e9')));
    // Assignee: the user takes it.
    menu('assignee');
    await act(async () => { pick('owner'); });
    assert.ok(writes.some((body) => body.includes('bots.items.owner.reassign') && body.includes('owner')));
    // Chat opens the Home Chat.
    act(() => { renderer.root.findByProps({ 'data-item-chat': 'home' }).props.onClick(); });
    assert.ok(calls.includes('open:home'));
  } finally {
    globalThis.fetch = was;
  }
});

test("an item's links are chips under its header: a worker opens its chat; ↑ ↓ step through the group it opened from", async () => {
  const row = (uid: string, number: number) => ({ uid, number, title: `Item ${number}`, status: 'working', updatedAt: NOW });
  const page: BotPage = { ...PAGE, items: { count: 3, needsYou: 0, groups: [{ id: 'working', title: 'In progress', folded: false,
    items: [row('u1', 1), row('u2', 2), row('u3', 3)] }] } };
  const item = (uid: string, number: number) => ({ uid, number, title: `Item ${number}`, status: 'working', description: null,
    doneMeans: null, chat: { home: true, title: 'Home' }, createdAt: NOW, question: null, owner: { botId: 'scout', name: 'Scout' },
    madeBy: null, events: [],
    links: [{ kind: 'dispatch', ref: 'ctx_1', latest: null, title: 'Draft the listing', state: 'working', host: null, startedAt: NOW,
      settledAt: null, report: null, pr: null, chat: 'w-1' }, { kind: 'file', ref: 'notes/sofa.md' }] });
  const asked: string[] = [];
  const was = globalThis.fetch;
  globalThis.fetch = (async (url: string) => {
    asked.push(String(url));
    const uid = String(url).split('/').pop()!;
    return new Response(JSON.stringify(item(uid, Number(uid.slice(1)))), { status: 200 });
  }) as typeof fetch;
  const calls: string[] = [];
  const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  try {
    const renderer = render('home', page, calls);
    await act(async () => { renderer.root.findByProps({ 'data-item-open': 'u2' }).props.onClick(); });
    await settle();
    const chips = renderer.root.findAll((node) => node.type === 'button' && node.props['data-item-chip'] !== undefined);
    assert.deepEqual(chips.map((node) => node.props['data-item-chip']), ['worker', 'file']);
    assert.equal(chips[1]!.props.disabled, true, 'a file chip says what it is');
    act(() => { chips[0]!.props.onClick(); });
    assert.ok(calls.includes('open:w-1'), "the worker's chat opens");
    assert.ok(text(renderer).includes('2 / 3'));
    const arrow = (direction: string) => renderer.root.findByProps({ 'data-item-step': direction });
    await act(async () => { arrow('next').props.onClick(); });
    await settle();
    assert.equal(asked.at(-1), '/api/bots/scout/items/u3');
    assert.ok(text(renderer).includes('3 / 3'));
    assert.equal(arrow('next').props.disabled, true, 'no wrap-around');
    await act(async () => { arrow('previous').props.onClick(); });
    await settle();
    assert.equal(asked.at(-1), '/api/bots/scout/items/u2');
  } finally {
    globalThis.fetch = was;
  }
});

test("an ask of several questions is steps: a pick folds its line, the box replies to the next, the last pick sends both", async () => {
  const decisions = [
    { question: 'Which goal first?', replies: [{ label: 'Sofa', recommended: false }, { label: 'Grants', recommended: false }] },
    { question: 'Who reviews it?', replies: [{ label: 'You', recommended: false }, { label: 'Scout', recommended: false }] }];
  const question = { eventId: 'e2', text: 'Plan the week.', gist: 'Plan the week.', decisions };
  const page: BotPage = { ...PAGE, needsYou: 1, items: { count: 1, needsYou: 1, groups: [{ id: 'needs_you', title: 'Needs you', folded: false,
    items: [{ uid: 'u4', number: 4, title: 'Plan the week', status: 'needs_you', updatedAt: NOW, question }] }] } };
  const item = { uid: 'u4', number: 4, title: 'Plan the week', status: 'needs_you', description: null, doneMeans: null,
    chat: { home: true, title: 'Home' }, createdAt: NOW, question, owner: { botId: 'scout', name: 'Scout' }, madeBy: null, links: [],
    events: [{ id: 'e2', kind: 'commented', at: NOW, actor: { kind: 'bot', botId: 'scout' }, data: { text: 'Plan the week.' },
      ask: { context: 'Plan the week.', questions: [{ prompt: 'Which goal first?', options: [{ label: 'Sofa' }, { label: 'Grants' }] },
        { prompt: 'Who reviews it?', options: [{ label: 'You' }, { label: 'Scout' }] }] } }] };
  const writes: string[] = [];
  const was = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (init?.body) { writes.push(String(init.body)); return new Response(JSON.stringify({ ok: true, result: {} }), { status: 200 }); }
    return new Response(JSON.stringify(item), { status: 200 });
  }) as typeof fetch;
  const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  try {
    const renderer = render('home', page);
    await act(async () => { renderer.root.findByProps({ 'data-item-open': 'u4' }).props.onClick(); });
    await settle();
    const replies = () => renderer.root.findAll((node) => node.type === 'button' && node.props['data-quick-reply'] !== undefined)
      .map((node) => node.props['data-quick-reply']);
    assert.deepEqual(replies(), ['Sofa', 'Grants'], 'only the first open line shows');
    assert.ok(text(renderer).includes('0 of 2 answered'));
    assert.ok(text(renderer).includes('Replying to: Which goal first?'));
    act(() => { renderer.root.findByProps({ 'data-quick-reply': 'Grants' }).props.onClick(); });
    assert.deepEqual(replies(), ['You', 'Scout'], 'the next line opens');
    assert.ok(text(renderer).includes('1 of 2 answered'));
    assert.ok(text(renderer).includes('Replying to: Who reviews it?'));
    assert.equal(writes.length, 0, 'held, not sent');
    // Change reopens a picked line.
    act(() => { renderer.root.findByProps({ 'data-item-change': 'Which goal first?' }).props.onClick(); });
    assert.deepEqual(replies(), ['Sofa', 'Grants']);
    act(() => { renderer.root.findByProps({ 'data-quick-reply': 'Grants' }).props.onClick(); });
    assert.deepEqual(replies(), ['Sofa', 'Grants'], 'the same reply again clears the pick');
    act(() => { renderer.root.findByProps({ 'data-quick-reply': 'Grants' }).props.onClick(); });
    assert.deepEqual(replies(), ['You', 'Scout']);
    // The box's Enter answers the line it replies to: the last one, so both go as one comment.
    act(() => { renderer.root.findByProps({ 'data-item-comment-box': '' }).props.onChange({ target: { value: 'Scout, by Friday' } }); });
    await act(async () => { renderer.root.findByProps({ 'data-item-comment-box': '' }).props.onKeyDown({ key: 'Enter', shiftKey: false, preventDefault() {} }); });
    await settle();
    assert.equal(writes.length, 1);
    const sent = JSON.parse(writes[0]!);
    assert.equal(sent.params.text, 'Which goal first? → Grants\nWho reviews it? → Scout, by Friday');
    assert.equal(sent.params.questionId, 'e2');
  } finally {
    globalThis.fetch = was;
  }
});

test("a Waiting item's Activity ends with its Waiting card, what it waits on, in place of the move", async () => {
  const page: BotPage = { ...PAGE, items: { count: 1, needsYou: 0, groups: [{ id: 'waiting', title: 'Waiting', folded: false,
    items: [{ uid: 'u5', number: 5, title: 'Ship it', status: 'waiting', updatedAt: NOW }] }] } };
  const item = { uid: 'u5', number: 5, title: 'Ship it', status: 'waiting', description: null, doneMeans: null,
    chat: { home: true, title: 'Home' }, createdAt: NOW, question: null, owner: { botId: 'scout', name: 'Scout' }, madeBy: null, links: [],
    wait: { text: 'CI on the release', at: NOW },
    events: [{ id: 'e1', kind: 'status', at: NOW, actor: { kind: 'bot', botId: 'scout' }, data: { from: 'working', to: 'waiting' } }] };
  const was = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify(item), { status: 200 })) as typeof fetch;
  try {
    const renderer = render('home', page);
    await act(async () => { renderer.root.findByProps({ 'data-item-open': 'u5' }).props.onClick(); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    assert.equal(renderer.root.findAllByProps({ 'data-item-wait-card': '' }).length, 1);
    assert.ok(text(renderer).includes('CI on the release'));
    assert.ok(text(renderer).includes('Waiting on'));
    assert.equal(renderer.root.findAll((node) => node.props['data-item-event'] === 'e1').length, 0, 'the move shows as the card');
    assert.equal(renderer.root.findAllByProps({ 'data-item-replying': '' }).length, 0, 'nothing to reply to');
  } finally {
    globalThis.fetch = was;
  }
});

/** Reads answered by hand: each request waits in `asked` until the test answers it. */
function heldReads() {
  const asked: { url: string; answer: (body: unknown, status?: number) => Promise<void> }[] = [];
  const was = globalThis.fetch;
  globalThis.fetch = ((url: string) => new Promise((resolve) => {
    asked.push({ url: String(url), answer: async (body, status = 200) => {
      await act(async () => { resolve(new Response(JSON.stringify(body), { status })); await new Promise((done) => setTimeout(done, 0)); });
    } });
  })) as typeof fetch;
  return { asked, restore: () => { globalThis.fetch = was; } };
}
// Its own bot: the tests above leave Scout's page mounted, which would take Scout's links.
const BUSY = { uid: 'u4', number: 4, title: 'First release', status: 'working', description: null, doneMeans: null, chat: { home: true, title: 'Home' },
  createdAt: NOW, question: null, owner: { botId: 'busy', name: 'Scout' }, madeBy: null,
  events: Array.from({ length: 40 }, (_, n) => ({ id: `e${n + 1}`, kind: 'commented', at: NOW, actor: { kind: 'bot', botId: 'busy' }, data: { text: `Note ${n + 1}.` } })) };
const panel = (page: BotPage | null) => <BotPagePanel bot={{ ...BOT, id: 'busy' }} page={page} failed={false} retry={() => {}} tab="home" onTab={() => {}}
  current="home" now={NOW} files={null} onOpenChat={() => {}} onReopenChat={() => {}} onHistory={() => {}} onOpenInOrca={() => {}} onSettings={() => {}} />;

test("an item link says at once that the item is loading, and a busy bot's changes never throw its slow read away", async () => {
  const reads = heldReads();
  try {
    openBotItemLink('busy', 4);
    let renderer!: TestRenderer.ReactTestRenderer;
    // The bot's page isn't read yet: the item doesn't wait for it.
    act(() => { renderer = TestRenderer.create(panel(null)); });
    assert.ok(text(renderer).includes('Loading item'), 'never the plain page');
    assert.deepEqual(reads.asked.map((read) => read.url), ['/api/bots/busy/items/4']);
    // The bot changes three times before the read answers (a change must not drop the read under way).
    for (const n of [1, 2, 3]) act(() => { renderer.update(panel({ ...PAGE, readAt: NOW + n })); });
    assert.equal(reads.asked.length, 1, 'one read at a time');
    await reads.asked[0]!.answer(BUSY);
    assert.ok(text(renderer).includes('First release'), 'the answer shows');
    assert.equal(reads.asked.length, 2, 'and the item is read once more for what changed meanwhile');
    assert.ok(text(renderer).includes('Note 40.') && !text(renderer).includes('Note 9.'), 'a long item shows its newest events');
    act(() => { renderer.root.findByProps({ 'data-item-earlier': '' }).props.onClick(); });
    assert.ok(text(renderer).includes('Note 9.') && !renderer.root.findAllByProps({ 'data-item-earlier': '' }).length, 'Show earlier brings the rest');
    act(() => { renderer.unmount(); });
  } finally { reads.restore(); }
});

test("an item link whose item can't be read says so: a failed read offers Try again, one Orca doesn't have is not on this computer", async () => {
  const reads = heldReads();
  try {
    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => { renderer = TestRenderer.create(panel(PAGE)); });
    act(() => { openBotItemLink('busy', 4); });
    await reads.asked[0]!.answer({ error: 'Orca did not answer.' }, 503);
    assert.ok(text(renderer).includes("Couldn't read this item."));
    act(() => { renderer.root.findByProps({ 'data-item-retry': '' }).props.onClick(); });
    await reads.asked[1]!.answer(BUSY);
    assert.ok(text(renderer).includes('First release'), 'Try again opens it');
    act(() => { openBotItemLink('busy', 99); });
    await reads.asked[2]!.answer({ error: 'Orca has no such item.' }, 404);
    assert.ok(text(renderer).includes("That item isn't on this computer."));
    act(() => { renderer.unmount(); });
  } finally { reads.restore(); }
});

test("what starts a bot's work or answers it is the user's: an agent's controls never press it", () => {
  const group = { id: 'needs-you', items: [{ uid: 'i1', title: 'Pick a venue', status: 'needs_you' }] };
  const page = { ...PAGE, items: { groups: [group], count: 1, needsYou: 1 },
    automations: [{ id: 'a1', kind: 'automation', name: 'Daily', on: false, running: false, failed: false, nextAt: null, time: null }],
    upNext: { newCount: 0, items: [{ id: 's1', title: 'Plan the week', new: false }] } } as unknown as BotPage;
  const renderer = render('home', page);
  const marked = (key: string, value: string) => renderer.root.find((node) => typeof node.type === 'string' && node.props[key] === value).props['data-surface-human-only'];
  const menu = (id: string) => act(() => renderer.root.find((node) => node.type === 'button' && node.props['data-row-menu'] === id).props.onClick());
  menu('a1');
  assert.deepEqual(['run-now', 'resume', 'delete'].map((id) => marked('data-row-menu-item', id)), ['', '', undefined]);
  assert.equal(marked('data-suggestion-start', 's1'), '');
  assert.equal(marked('data-suggestion-dismiss', 's1'), undefined);
  menu('a1'); menu('i1');
  act(() => renderer.root.find((node) => node.props['data-row-menu-item'] === 'comment').props.onClick());
  assert.equal(marked('data-item-comment', ''), '');
  act(() => renderer.unmount());
});

test("a bot's question and an item's comment box speak for the user: an agent's controls never press them", (t) => {
  t.mock.method(globalThis, 'fetch', () => new Promise(() => {}));
  const root = (element: React.ReactElement) => {
    let r!: TestRenderer.ReactTestRenderer;
    act(() => { r = TestRenderer.create(element, { createNodeMock: () => ({ closest: () => null, addEventListener() {}, removeEventListener() {} }) }); });
    t.after(() => act(() => r.unmount()));
    return r.root;
  };
  const question = { eventId: 'e1', gist: null, decisions: [{ question: 'Which?', multi: false, replies: [{ label: 'One' }] }] } as never;
  assert.equal(root(<QuestionCard question={question} onAnswer={() => {}} />).find((n) => n.props['data-item-question'] === 'e1').props['data-surface-human-only'], '');
  const box = root(<BotItemView bot={BOT} uid="i1" revision={0} walk={{ place: null, previous: null, next: null }} onBack={() => {}} onOpenChat={() => {}} onStep={() => {}} />)
    .find((n) => n.type === 'form' && n.props.className === 'fm-bot-item-box');
  assert.equal(box.props['data-surface-human-only'], '');
});
