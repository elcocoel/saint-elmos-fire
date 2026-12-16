// Fire's bridge runs Orca 1.4.310's own window ownership (lift/): a workspace, and a bot, is held by one window at a
// time; Open in New Window takes it from any other; a bot's claim takes a workspace claim on the bot's home (K1);
// Move Back releases it and the window closes; a gone workspace closes its windows; saved windows read back strictly.
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  assignGroup,
  claimOf,
  claimWorkspace,
  ownerOf,
  releaseGroup,
  restoreWindows,
  sameLayout,
  workspaceGone,
  workspaceKeyOf,
  type GroupClaim,
  type WindowClaims
} from '../src/index.ts'

const A: GroupClaim = { kind: 'workspace', workspaceKey: 'repo::/a' }
const B: GroupClaim = { kind: 'workspace', workspaceKey: 'repo::/b' }
const HOME = workspaceKeyOf('bot-home-1', true)
const BOT: GroupClaim = { kind: 'bot', botId: 'bot-1', homeWorkspaceKey: HOME }
const HOME_AS_WORKSPACE: GroupClaim = { kind: 'workspace', workspaceKey: HOME }

test('a workspace opened in a window is held there; opened in another, it moves and the first window closes', () => {
  let windows: readonly WindowClaims[] = []
  windows = assignGroup(windows, 'w2', A).windows
  assert.equal(ownerOf(windows, A), 'w2')
  const moved = assignGroup(windows, 'w3', A)
  assert.deepEqual(moved.closed, ['w2'])
  assert.equal(ownerOf(moved.windows, A), 'w3')
  assert.equal(moved.windows.length, 1)
})

test('a window shows one thing: assigning another releases what it held', () => {
  let windows = assignGroup([], 'w2', A).windows
  windows = assignGroup(windows, 'w2', B).windows
  assert.deepEqual(claimOf(windows, 'w2'), B)
  assert.equal(ownerOf(windows, A), null)
})

test("a bot's claim takes a workspace claim on its home (Orca's K1), and they are one layout", () => {
  let windows = assignGroup([], 'w2', HOME_AS_WORKSPACE).windows
  const change = assignGroup(windows, 'w3', BOT)
  windows = change.windows
  assert.deepEqual(change.closed, ['w2'])
  assert.equal(ownerOf(windows, BOT), 'w3')
  assert.equal(ownerOf(windows, HOME_AS_WORKSPACE), 'w3', 'the home is shown where its bot is')
  assert.ok(sameLayout(BOT, HOME_AS_WORKSPACE))
  assert.equal(claimWorkspace(BOT), 'folder:bot-home-1', "Fire's workspace id is Orca's key")
})

test('Move Back releases the claim and the window closes; the main window holds no claim', () => {
  const windows = assignGroup([], 'w2', A).windows
  const back = releaseGroup(windows, 'w2')
  assert.deepEqual(back.closed, ['w2'])
  assert.deepEqual(back.windows, [])
  assert.deepEqual(assignGroup([], 'main', A).windows, [], "Orca never assigns a claim to its main window")
})

test("a gone workspace drops its claims and closes its windows; a gone bot home closes the bot's", () => {
  let windows = assignGroup([], 'w2', A).windows
  windows = assignGroup(windows, 'w3', BOT).windows
  const gone = workspaceGone(windows, 'repo::/a')
  assert.deepEqual(gone.closed, ['w2'])
  assert.deepEqual(workspaceGone(gone.windows, HOME).closed, ['w3'])
})

test("saved windows read back by Orca's codec: a bad claim, a duplicate layout or the main key is left out", () => {
  const kept = assignGroup(assignGroup([], 'w2', A).windows, 'w3', BOT).windows
  const restored = restoreWindows(JSON.parse(JSON.stringify([
    ...kept,
    { windowKey: 'w4', claims: [{ kind: 'bot', hostId: 'local', homeWorkspaceKey: 'repo::/not-a-folder', botId: 'b' }] },
    { windowKey: 'w5', claims: [{ kind: 'workspace', hostId: 'local', workspaceKey: 'repo::/a' }] },
    { windowKey: 'main', claims: [{ kind: 'workspace', hostId: 'local', workspaceKey: 'repo::/b' }] },
    'junk'
  ])))
  assert.deepEqual(restored.map((entry) => entry.windowKey), ['w2', 'w3'])
  assert.deepEqual(claimOf(restored, 'w3'), BOT)
})
