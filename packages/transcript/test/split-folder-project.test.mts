// A chat in a workspace of a folder project (a folder Orca opened as a project, not a git repository: its workspace's id
// is a worktree's, `repoId::path`, and the tree marks it a folder) opens beside a bot's chat and stays: the next tree
// keeps its group, so focus, and with it the voice and typing (lane-follows-pane.ts), stay on the chat clicked. Before,
// its group was keyed `folder:repoId::path`, which named no workspace the tree lists, so the next tree closed it as gone
// and focus went back to the chat open before: the chat flashed and disappeared.
import test from 'node:test';
import assert from 'node:assert/strict';

const saved = new Map<string, string>();
(globalThis as Record<string, unknown>).window = {
  localStorage: {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => void saved.set(key, value),
    removeItem: (key: string) => void saved.delete(key),
  },
};

const { useSplitStore, setWorkspaceLookup, setClaimLookup, setBotLookup } = await import('../src/orca/store/split-store.ts');
const { connectedTab } = await import('../src/orca/store/split-model.ts');
const { groupKeys, workspaceIn } = await import('../src/orca/store/window-groups.ts');
const { workspaceKeyOf } = await import('@elmo/orca-windows/generated/windows');

// The tree: a bot's home (a folder workspace), a git worktree, and two workspaces of a folder project.
const HOME = 'folder:bot-home';
const GIT = 'repo-git::/work/app';
const LAB = 'repo-folder::/docs/Local Lab';
const LAB2 = 'repo-folder::/docs/Other Lab';
const WORKSPACES: Record<string, { kind: 'folder' | 'worktree'; bot?: string }> = {
  [HOME]: { kind: 'folder', bot: 'bot-1' }, [GIT]: { kind: 'worktree' }, [LAB]: { kind: 'folder' }, [LAB2]: { kind: 'folder' },
};
const CHATS: Record<string, string> = {
  'bot-chat': HOME, 'git-chat': GIT, 'opencode_1a2b_3c4d': LAB, 'codex_5e6f_7a8b': LAB2, 'lab-uuid-chat': LAB,
};
setWorkspaceLookup((tab) => CHATS[tab] ?? null);
// As the floor builds its claims (CompanionFloor.tsx): a bot's home as its bot, any other workspace as itself.
setClaimLookup((id) => {
  const workspace = WORKSPACES[id];
  if (workspace?.bot) return { kind: 'bot', botId: workspace.bot, homeWorkspaceKey: workspaceKeyOf(id, true) };
  return { kind: 'workspace', workspaceKey: workspaceKeyOf(id, workspace?.kind === 'folder') };
});
const BOT = { bot: 'bot-1', home: 'bot-chat', open: ['bot-chat'] };
setBotLookup((tab) => (BOT.open.includes(tab) ? BOT : null));

const s = () => useSplitStore.getState();
const row = () => groupKeys(s().windowGroups).map((key) => workspaceIn(s().windowGroups, key));
/** What the floor does when a tree lands (CompanionFloor.tsx): drop gone workspaces, one group per workspace, Orca's
 *  bot tabs, and the prune against the chats listed. */
const treeLands = () => {
  s().keepWorkspaces((id) => id in WORKSPACES);
  s().reclaimBots();
  s().separateWorkspaces();
  s().syncBots(new Map([[BOT.bot, BOT]]));
  s().prune(new Set(Object.keys(CHATS)));
};
/** A press on a chat's row in the sidebar: its workspace is activated (Orca's row), then the chat opens. */
const press = (chat: string) => {
  s().pressWorkspace(CHATS[chat]!);
  s().openChat(chat);
};

test("the bot's chat is open", () => {
  s().openBot(BOT);
  treeLands();
  assert.equal(connectedTab(s()), 'bot-chat');
});

for (const chat of ['opencode_1a2b_3c4d', 'codex_5e6f_7a8b', 'lab-uuid-chat']) {
  test(`a folder project's chat (${chat}) clicked while the bot's chat is open stays selected through the next tree`, () => {
    s().focusGroup(groupKeys(s().windowGroups)[0]!);
    press(chat);
    assert.equal(connectedTab(s()), chat);
    treeLands();
    assert.equal(connectedTab(s()), chat, 'focus stays on the chat clicked; the voice follows it, not the bot chat');
    assert.ok(row().includes(CHATS[chat]!), 'its group is the workspace the tree lists');
    treeLands();
    assert.equal(connectedTab(s()), chat, 'and on the tree after');
  });
}

test("a git worktree's chat stays too, as before", () => {
  press('git-chat');
  treeLands();
  assert.equal(connectedTab(s()), 'git-chat');
});

test("a folder project's workspace keys its group by the tree's own id; a bare folder workspace id still takes the prefix", () => {
  assert.equal(workspaceKeyOf(LAB, true), LAB);
  assert.equal(workspaceKeyOf(HOME, true), HOME);
  assert.equal(workspaceKeyOf('bot-home', true), 'folder:bot-home');
  assert.equal(workspaceKeyOf(GIT, false), GIT);
});
