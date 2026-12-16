// The layouts the spacing guard can't reach on the fixture engine, drawn by Fire's own components: a bot's page (its
// Home, Connectors and Chats) and a file list. The driver (spacing_rhythm_e2e.mjs) mounts one in a side-panel-wide
// column with Fire's built CSS.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { BotPagePanel } from '@elmo/side-pane/bot-page/BotPagePanel';
import { TreeNodes } from '@elmo/side-pane/TreeView';

const NOW = 1794785437832;
const bot = { id: 'b1', name: 'Scout', agent: 'claude', paused: false, homeChat: 'c0', folder: 'scout',
  avatar: { kind: 'initial', color: 'blue' }, dot: 'available', line: null } as never;
const chat = (id: string, title: string, extra = {}) => ({ id, title, origin: 'chat', home: id === 'c0', closed: false, tab: true,
  live: 'idle', unread: false, lastActiveAt: NOW - 3_600_000, line: 'Looked at the notes', running: 0, needsYou: 0, ...extra });
const page = {
  bot, line: 'Idle · next 8 PM · Look around', needsYou: 1,
  items: { count: 3, needsYou: 1, groups: [
    { id: 'needs', title: 'Needs you', folded: false, items: [
      { uid: 'i1', title: 'Approve the release notes', status: 'needs-you', updatedAt: NOW },
      { uid: 'i2', title: 'Check the invoice', status: 'working', updatedAt: NOW }] },
    { id: 'done', title: 'Done', folded: false, items: [{ uid: 'i3', title: 'Tidied the inbox', status: 'done', updatedAt: NOW }] }] },
  automations: [
    { kind: 'look-around', name: 'Look around', on: true, running: false, failed: false, nextAt: null, time: '8 PM' },
    { kind: 'tidy-up', name: 'Tidy up', on: true, running: true, failed: false, nextAt: null, time: null }],
  connectors: [{ kind: 'slack', title: 'Slack' }, { kind: 'github', title: 'GitHub' }], connectorsNeedingOwner: 0,
  emptyConnectorLogos: ['slack', 'github'],
  chats: [chat('c0', 'Home'), chat('c1', 'Release notes'), chat('c2', 'Invoice check', { live: 'needs-you' }), chat('c3', 'Inbox tidy')],
  readAt: NOW,
} as never;
const noop = () => {};

const files = [
  { key: 'src', depth: 0, branch: true, open: true, label: 'src' },
  { key: 'src/app.ts', depth: 1, branch: false, open: false, label: 'app.ts' },
  { key: 'src/notes.md', depth: 1, branch: false, open: false, label: 'notes.md' },
  { key: 'docs', depth: 0, branch: true, open: false, label: 'docs' },
  { key: 'README.md', depth: 0, branch: false, open: false, label: 'README.md' },
];

export const layouts: Record<string, () => React.ReactElement> = {
  'bot-home': () => <BotPage tab="home" />,
  'bot-connectors': () => <BotPage tab="connectors" />,
  'bot-chats': () => <BotPage tab="chats" />,
  'file-list': () => (
    <div className="fm-explorer"><div className="fm-explorer-list" aria-label="Workspace files">
      <TreeNodes legacy rows={files.map((f) => ({ node: f, key: f.key, parent: '', depth: f.depth, branch: f.branch, open: f.open }))}
        present={({ node }) => ({ label: node.label, icon: node.branch ? 'folder' : 'file' } as never)}
        states={{ emptyBranch: 'Empty' }} toggle={noop} choose={noop} />
    </div></div>
  ),
};

function BotPage({ tab }: { tab: string }) {
  return <BotPagePanel bot={bot} page={page} failed={false} retry={noop} tab={tab as never} onTab={noop} current="c1" now={NOW}
    files={<div />} onOpenChat={noop} onReopenChat={noop} onHistory={noop} onOpenInOrca={noop} />;
}

export function mount(el: HTMLElement, name: string) {
  flushSync(() => createRoot(el).render(layouts[name]()));
}
