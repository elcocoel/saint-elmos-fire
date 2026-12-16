// New bot as Orca 1.4.310 makes one (src/new-bot.ts), on Orca's own code.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  NEW_BOT, agentPermissions, agentSetup, blocked, chatDefaultAgent, chatDefaultChosen, createErrorMessage, createWrite,
  colorName, firstPicture, hostLabel, outfitName, hostProjects, newBotBlocks, pictureTile, unsavedNewBot, type NewBotForm, type NewBotRead
} from '../src/settings'

const read: NewBotRead = {
  botsEnabled: true,
  agentChoices: { agents: ['claude', 'codex'], defaultAgent: 'codex', unavailable: {} },
  hostPlatform: 'darwin',
  projects: [{ id: 'repo:r1', displayName: 'repo', sourceRepoIds: ['r1'] }],
  repos: [{ id: 'r1' }],
  permissionSettings: {}
}
const picture = { mascot: 0, color: null, outfit: null, upload: null }
const form = (over: Partial<NewBotForm> = {}): NewBotForm => ({ name: 'Atlas', purpose: '', picture, pick: null, projectId: null, ...over })

test('it opens on a random mascot, sky blue, no outfit', () => {
  assert.deepEqual(firstPicture(() => 0.999), { mascot: NEW_BOT.mascots.length - 1, color: null, outfit: null, upload: null })
  assert.deepEqual(pictureTile(picture), { mascot: NEW_BOT.mascots[0], color: '#b3dbf4', rim: false })
  assert.equal(pictureTile({ ...picture, color: '#1f2126' }).rim, true)
})

test('Chat default is the host default agent; Claude when the host says nothing', () => {
  assert.equal(chatDefaultAgent(read), 'codex')
  assert.equal(chatDefaultAgent(null), 'claude')
  assert.equal(chatDefaultChosen(read, null), true)
  assert.equal(chatDefaultChosen(read, { agent: 'codex' }), true)
  assert.equal(chatDefaultChosen(read, { agent: 'claude' }), false)
  assert.deepEqual(agentSetup(read, { agent: 'gemini' }), { agent: 'codex' }) // not on this host: followed back
})

test('a pick keeps only what was chosen', () => {
  assert.deepEqual(agentSetup(read, { agent: 'claude', model: 'claude-opus-5-5', effort: 'high', fastMode: true, permissionMode: 'auto' }),
    { agent: 'claude', launch: { model: 'claude-opus-5-5', options: { effort: 'high', fastMode: 'true' } }, permissionMode: 'auto' })
  assert.deepEqual(agentSetup(read, { agent: 'claude' }), { agent: 'claude' })
})

test("the blank form sends Orca's own params", () => {
  assert.deepEqual(createWrite(form(), read), {
    write: { method: 'bots.create', params: { name: 'Atlas', agent: 'codex', avatar: `mascot:${NEW_BOT.mascots[0]}` } },
    upload: null
  })
})

test('a purpose seeds SOUL.md; color, outfit and project go with it', () => {
  const { write } = createWrite(form({
    name: '  Atlas ', purpose: ' Triage bugs. ', picture: { mascot: 1, color: '#c9b8e8', outfit: 'tie', upload: null },
    pick: { agent: 'claude', model: 'claude-opus-5-5' }, projectId: 'repo:r1'
  }), read)
  assert.deepEqual(write.params, {
    name: 'Atlas', agent: 'claude', seed: { purpose: 'Triage bugs.' }, launch: { model: 'claude-opus-5-5' },
    avatar: `mascot:${NEW_BOT.mascots[1]}`, avatarColor: '#c9b8e8', avatarOutfit: 'tie', projectId: 'repo:r1'
  })
})

test('an upload drops the color and outfit and is saved after', () => {
  const made = createWrite(form({ picture: { mascot: 2, color: '#c9b8e8', outfit: 'tie', upload: 'iVBOR' } }), read)
  assert.deepEqual(made.write.params, { name: 'Atlas', agent: 'codex', avatar: `mascot:${NEW_BOT.mascots[2]}` })
  assert.equal(made.upload, 'iVBOR')
})

test("Create's checks, as Orca's dialog says them", () => {
  assert.deepEqual(newBotBlocks(form({ name: ' ' }), read), { name: true, purposeTooLong: false, agents: null })
  assert.equal(newBotBlocks(form({ purpose: 'x'.repeat(1001) }), read).purposeTooLong, true)
  assert.equal(newBotBlocks(form(), { ...read, agentChoices: { agents: [] } }).agents, 'none')
  assert.equal(newBotBlocks(form(), { ...read, agentChoices: null }).agents, 'finding')
  assert.equal(blocked(newBotBlocks(form(), read)), false)
  assert.throws(() => createWrite(form({ name: 'x'.repeat(200) }), read))
})

test('the host, the permissions and the words', () => {
  assert.equal(hostLabel(read), 'Local Mac')
  assert.equal(hostLabel({ ...read, hostPlatform: 'linux' }), 'Local Linux')
  assert.equal(hostLabel({ ...read, hostPlatform: 'win32' }), 'Local Windows')
  assert.equal(hostLabel(null), 'This computer')
  const claude = agentPermissions(read, 'claude')
  assert.deepEqual(claude.modes, ['ask', 'accept-edits', 'auto', 'full-access'])
  assert.equal(createErrorMessage('bot_name_taken'), 'Another bot already has that name.')
  assert.equal(unsavedNewBot(form({ name: '' }), picture), false)
  assert.equal(unsavedNewBot(form(), picture), true)
})

test('Link to a project lists this host\'s projects by name, as useBotHostProjects does', () => {
  const many: NewBotRead = {
    ...read,
    projects: [
      { id: 'repo:z', displayName: 'zeta', sourceRepoIds: ['z'] },
      { id: 'repo:far', displayName: 'far', sourceRepoIds: ['far'] },
      { id: 'repo:a', displayName: 'alpha', sourceRepoIds: ['a'] },
      { id: 'folder:none', displayName: 'beta' }
    ],
    repos: [{ id: 'z' }, { id: 'a', executionHostId: 'local' }, { id: 'far', connectionId: 'box' }]
  }
  assert.deepEqual(hostProjects(many).map((project) => project.id), ['repo:a', 'folder:none', 'repo:z'])
  assert.equal(createWrite(form({ projectId: 'repo:far' }), many).write.params.projectId, undefined)
  assert.equal(createWrite(form({ projectId: 'repo:a' }), many).write.params.projectId, 'repo:a')
})

test('every swatch and outfit has Orca\'s name', () => {
  assert.deepEqual(NEW_BOT.colors.map(colorName), ['Sky', 'White', 'Lavender', 'Pink', 'Peach', 'Butter', 'Sage', 'Mint', 'Slate', 'Graphite', 'Ink'])
  assert.equal(outfitName(null), 'No outfit')
  assert.ok(NEW_BOT.outfits.every((outfit) => outfitName(outfit) !== outfit))
})
