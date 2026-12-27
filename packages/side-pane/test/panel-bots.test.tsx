// An Orca bot's rows in the side panel, as Orca 1.4.301's sidebar draws them (OrcaPanel.tsx's BotRow and botNode):
// a press opens the bot's pane (Orca's openBotFromSidebar), only the caret folds, no + on the row, Home and the open
// side chats only, settled day-old ones under "Show N older", and no closed fold (those chats are in the bot's Chats).
import assert from 'node:assert/strict';
import test from 'node:test';

import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import { OrcaPanel } from '../src/OrcaPanel.tsx';
import { BotOpenContext } from '../src/bot-page/bot-open.ts';
import type { OrcaTree, TreeChat } from '@elmo/orca-client/orca-tree.ts';

const NOW = 1_796_918_000_000;
const DAY = 86_400_000;
const chat = (sessionId: string, ago: number, extra: Partial<TreeChat> = {}): TreeChat => ({
  sessionId, title: `Chat ${sessionId}`, agent: 'codex', state: 'done', background: false, outcome: 'success',
  lastActiveAt: NOW - ago, selectable: true, ...extra,
});
const TREE: OrcaTree = {
  capturedAt: NOW,
  selected: null,
  projects: [{ id: 'bots', name: 'Bots', lastActiveAt: NOW, workspaces: [{
    id: 'folder:scout', name: 'Scout', status: null, lastActivityAt: null, unread: false, pinned: false, unregistered: false, keep: true,
    chats: [chat('home', 60_000, { botHome: true, title: 'Home Chat' }), chat('fresh', 120_000), chat('old-a', 2 * DAY), chat('old-b', 3 * DAY)],
    closed: [{ sessionId: 'ended', title: 'Claude Chat', agent: 'claude', model: null, lastActiveAt: NOW - DAY, messageCount: 1, selectable: true }],
    bot: { id: 'scout', name: 'Scout', agent: 'codex', paused: false, homeChat: 'home', avatar: { kind: 'initial', color: '#b3dbf4' },
      status: 'active', line: 'Here is a short answer.' },
  }] }],
} as unknown as OrcaTree;

function render(open: ((botId: string) => void) | null) {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(<BotOpenContext.Provider value={open}>
      <OrcaPanel tree={TREE} error={null} selectedId={null} onSelect={() => {}} />
    </BotOpenContext.Provider>);
  });
  const botRow = () => renderer.root.find((n) => n.type === 'button' && n.props['data-bot-id'] === 'scout');
  const chats = () => renderer.root.findAll((n) => n.type === 'button' && typeof n.props['data-session-id'] === 'string')
    .map((n) => n.props['data-session-id']);
  return { renderer, botRow, chats };
}

test("a press on the bot opens its pane; only the caret folds", () => {
  const opened: string[] = [];
  const { renderer, botRow, chats } = render((id) => opened.push(id));
  act(() => botRow().props.onClick({ detail: 1 }));
  assert.deepEqual(opened, ['scout']);
  assert.equal(botRow().props['aria-expanded'], true);
  const caret = renderer.root.find((n) => n.props['data-bot-fold'] === '');
  act(() => caret.props.onClick({ stopPropagation() {} }));
  assert.equal(botRow().props['aria-expanded'], false);
  assert.deepEqual(chats(), []);
  act(() => botRow().props.onKeyDown({ key: 'ArrowRight', preventDefault() {} }));
  assert.equal(botRow().props['aria-expanded'], true);
});

test('without a host that opens bots, a press folds as before', () => {
  const { botRow } = render(null);
  act(() => botRow().props.onClick({ detail: 1 }));
  assert.equal(botRow().props['aria-expanded'], false);
});

test("Home and the open side chats; day-old settled ones under Show N older; no + and no closed fold", () => {
  const { renderer, chats } = render(() => {});
  assert.deepEqual(chats(), ['home', 'fresh']);
  const older = renderer.root.find((n) => n.type === 'button' && n.props['data-bot-older'] === 'scout');
  const label = () => renderer.root.find((n) => n.type === 'button' && n.props['data-bot-older'] === 'scout').findByType('span').children.join('');
  assert.equal(label(), 'Show 2 older');
  act(() => older.props.onClick());
  assert.deepEqual(chats(), ['home', 'fresh', 'old-a', 'old-b']);
  assert.equal(label(), 'Hide older');
  assert.equal(renderer.root.findAll((n) => n.props['aria-label'] === 'New chat with Scout').length, 0);
  assert.equal(renderer.root.findAll((n) => typeof n.props.className === 'string' && n.props.className.includes('fm-row--closed-head')).length, 0);
});

test("a bot's chats show Orca's marks: a house for Home Chat, a speech bubble for a side chat", () => {
  const { renderer } = render(() => {});
  const marks = renderer.root.findAll((n) => n.props['data-bot-chat-glyph']).map((n) => n.props['data-bot-chat-glyph']);
  assert.deepEqual(marks, ['home', 'side']);
});

test("the caret sits in its own target inside the row, so the row's fold state turns it (bot-page.css)", async () => {
  const { renderer } = render(() => {});
  const fold = renderer.root.find((n) => n.props['data-bot-fold'] === '');
  assert.equal(fold.parent?.props['aria-expanded'], true);
  const css = await import('node:fs').then((fs) => fs.readFileSync(new URL('../src/bot-page/bot-page.css', import.meta.url), 'utf8'));
  assert.match(css, /\.fm-row\[aria-expanded='true'\] > \.fm-bot-fold > \.fm-caret \{ rotate: 0deg; \}/);
});

test("on a touch screen the Bots section's open menu stands over the rows' \"…\" below it (bot-page.css)", async () => {
  // Both stand over the panel's edge at one height, and the rows come later: the first bot's "…" showed through the
  // open menu and took the tap meant for the menu's row (iPhone, 27 December).
  const css = await import('node:fs').then((fs) => fs.readFileSync(new URL('../src/bot-page/bot-page.css', import.meta.url), 'utf8'));
  const touch = css.slice(css.lastIndexOf('@media (pointer: coarse) {'));
  const height = (selector: string) => Number(new RegExp(`${selector.replace(/[.[\]()>]/g, '\\$&')} \\{ z-index: (\\d+);`).exec(touch)?.[1]);
  const rows = height('.fm-row-wrap:has(> .fm-row[data-bot-id]) > .fm-ws-actions');
  assert.equal(height('.fm-ws-actions.fm-bots-add'), rows, 'closed, the + stands as the rows\' "…" do');
  assert.ok(height('.fm-ws-actions.fm-bots-add[data-open]') > rows, 'open, its menu stands over them');
});
