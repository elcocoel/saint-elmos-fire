// Fire's model of a bot's settings view, on Orca 1.4.310's own code (src/settings.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { choices, label, rowMenu, SETTINGS_PAGES, pageTitle, settingsRoot, update, writes, type BotSettingsRead } from '../src/settings'

const bot = {
  id: 'b1', name: 'Scout', agent: 'codex', paused: false, folderWorkspaceId: 'fw1', folder: '/x/scout',
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true }
}
const read: BotSettingsRead = {
  bot, botsEnabled: true, homeKey: 'folder:fw1', muted: false, global: { botsEnabled: true },
  permissionSettings: {}, tidyUp: null, agentChoices: null, tools: { own: [], inherited: [1, 2] }, memoryHistory: null,
  share: null, access: []
}

test("the root's groups are Orca's, in its order", () => {
  assert.deepEqual(settingsRoot(read).map((g) => g.id),
    ['agent', 'project', 'schedule', 'items', 'soul-and-memory', 'access', 'sharing', 'notifications'])
  const schedule = settingsRoot(read).find((g) => g.id === 'schedule')!
  assert.deepEqual(schedule.rows.map((r) => [r.title, r.value, r.switch?.on]), [['Look around', '4h', true], ['Memory upkeep', 'Every day', true]])
  const access = settingsRoot(read).find((g) => g.id === 'access')!
  assert.deepEqual(access.rows.map((r) => r.value), [undefined, 'Only you', '2', 'None'])
})

test('Look around is only for the agents Orca looks around with', () => {
  const schedule = settingsRoot({ ...read, bot: { ...bot, agent: 'gemini' } }).find((g) => g.id === 'schedule')
  assert.deepEqual(schedule?.rows.map((r) => r.id), ['tidy-up'])
})

test("a switch's write is Orca's own bots.update", () => {
  const notify = settingsRoot(read).find((g) => g.id === 'notifications')!.rows
  assert.deepEqual(notify.map((r) => r.title), ['Mute notifications', 'Needs permission', 'Task complete', 'Couldn’t finish'])
  assert.deepEqual(notify[2].switch!.write, { method: 'bots.update', params: { updates: { notifications: {
    needsPermission: true, taskComplete: false, couldNotFinish: true } } } })
  assert.deepEqual(notify[0].switch!.write, { method: 'ui.setWorkspaceNotificationMuted', params: { worktreeId: 'folder:fw1', muted: true } })
})

test("Orca's strict schema refuses what Orca would", () => {
  assert.throws(() => update('b1', { bogus: 1 }), /Unrecognized key/)
  assert.throws(() => writes.name(bot, '   '), /Missing bot name|name/i)
  assert.throws(() => writes.tidyUp(bot, { at: '25:00' }))
  assert.deepEqual(writes.itemsStale(bot, 'never').params, { updates: { itemsStale: 'never' } })
})

test("the choices are Orca's", () => {
  assert.deepEqual(choices.lookAroundEvery.map((c) => c.id), ['every-4h', 'every-2h', 'twice-daily', 'mornings'])
  assert.deepEqual(choices.itemsStale.map((c) => c.title), ['3 days', '5 days', '7 days', '14 days', 'Never'])
  assert.deepEqual(choices.permissionModes, ['ask', 'accept-edits', 'auto', 'full-access'])
  assert.equal(choices.tidyAt('03:00').length, 48)
  assert.deepEqual(SETTINGS_PAGES.map(pageTitle).slice(0, 5), ['Agent and model', 'Permissions', 'Computer', 'Look around', 'Memory upkeep'])
  assert.equal(label('bots.row.copyPath'), 'Copy Path')
})

test("the row menu is Orca's eight items", () => {
  assert.deepEqual(rowMenu(read, false).map((i) => i.title),
    ['Rename', 'Mark Unread', 'Bot settings…', 'Share…', 'Pause bot', 'Copy Path', 'Mute Notifications', 'Delete bot'])
})
