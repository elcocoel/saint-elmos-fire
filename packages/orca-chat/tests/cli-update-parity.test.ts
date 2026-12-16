// The CLI update section as Fire computes it (src/cli-update.ts, Orca's code) on the inputs Orca's own test uses,
// against what that test expects: Orca 1.4.309
// src/renderer/src/components/native-chat/session/options/controls/NativeChatModelCliUpdatePrompt.test.tsx
// (the heading, the rows and their order, Update / Updating… / Retry and the failure's button, Copy / Copied, Open,
// the Homebrew @latest switch, a channel's lag with no button, the search), plus NativeChatModelCombobox.tsx:91 (a
// model the CLI already lists is never gated) and native-chat-cli-update.ts:50-72 (a check answer to the section).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  cliUpdateFailure,
  cliUpdatePromptView,
  cliUpdateViewFor,
  resolveModelCliUpdatePrompt,
  sessionCliUpdateFromView,
  type SessionCliUpdate
} from '../src/cli-update'

const ASTRA = [{ id: 'gpt-6.3-astra', name: 'GPT-6.3-Astra', minVersion: '0.173.0' }]
const OPUS = [{ id: 'claude-opus-5-5', name: 'Opus 5.5', minVersion: '2.1.280' }]
const CODEX_LISTED = new Set(['gpt-6.1-sol'])
const mk = (patch: Partial<SessionCliUpdate>): SessionCliUpdate => ({
  agent: 'codex', models: [], runnable: true, manual: null, phase: 'idle', ...patch
})
const view = (cli: SessionCliUpdate, query = '', copied = false) => {
  const match = resolveModelCliUpdatePrompt(cli, CODEX_LISTED, query)
  return match && cliUpdatePromptView(match, cli, copied)
}

test('a section at the top of the list across idle, running and failed', () => {
  const base = mk({ models: [{ id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol', minVersion: '0.169.1' }, ...ASTRA] })
  const idle = view(base)!
  assert.ok(idle.heading.includes('Requires Codex CLI 0.173.0+'))
  assert.ok(!idle.heading.includes('+1'))
  assert.deepEqual(idle.models.map((m) => m.name), ['GPT-6.2-Sol', 'GPT-6.3-Astra'])
  assert.deepEqual([idle.action, idle.actionLabel, idle.busy, idle.failed], ['run', 'Update', false, false])
  const running = view({ ...base, phase: 'running' })!
  assert.deepEqual([running.actionLabel, running.busy], ['Updating…', true])
  const failed = view({ ...base, phase: 'failed' })!
  assert.deepEqual([failed.action, failed.actionLabel, failed.failed, failed.failedLabel], ['run', 'Retry', true, 'Update failed: view error'])
})

test('Copy and Copied, Open, the Homebrew @latest switch, and a lag with no button', () => {
  const cmd = 'npm i -g @openai/codex@latest'
  const manual = mk({ models: ASTRA, runnable: false, manual: { command: cmd } })
  assert.deepEqual([view(manual)!.action, view(manual)!.actionLabel, view(manual)!.copy], ['copy', 'Copy', cmd])
  assert.equal(view(manual, '', true)!.actionLabel, 'Copied')
  const url = 'https://example.com/dsh'
  const open = view(mk({ agent: 'dsh', models: ASTRA, runnable: false, manual: { url } }))!
  assert.deepEqual([open.action, open.actionLabel, open.url], ['open', 'Open', url])
  const switchCommand = 'brew uninstall --cask claude-code && brew install --cask claude-code@latest'
  const claudeLag = { agent: 'claude' as const, installedVersion: '2.1.275', channelLatestVersion: '2.1.275', models: OPUS, switchCommand }
  const lagged = resolveModelCliUpdatePrompt(mk({ agent: 'claude', runnable: false, channelLag: claudeLag }), new Set(['claude-sonnet-5']), '')!
  const claude = cliUpdatePromptView(lagged, mk({ agent: 'claude', runnable: false, channelLag: claudeLag }))
  assert.ok(claude.heading.includes('Switch to claude-code@latest'))
  assert.deepEqual(claude.models.map((m) => [m.id, m.name]), [['claude-opus-5-5', 'Opus 5.5']])
  assert.deepEqual([claude.action, claude.copy], ['copy', switchCommand])
  const codexLag = { agent: 'codex' as const, installedVersion: '0.172.0', channelLatestVersion: '0.172.0', models: ASTRA }
  const codex = view(mk({ runnable: false, channelLag: codexLag }))!
  assert.ok(codex.heading.includes('Requires Codex CLI 0.173.0+ (channel v0.172.0)'))
  assert.equal(codex.action, null)
})

test('the search filters the gated rows; a model the CLI lists is never gated', () => {
  const cli = mk({ models: ASTRA })
  assert.deepEqual(view(cli, 'gpt-6.3')!.models.map((m) => m.id), ['gpt-6.3-astra'])
  assert.equal(view(cli, 'totally-unknown-model'), null)
  assert.equal(resolveModelCliUpdatePrompt(cli, new Set(['gpt-6.3-astra']), ''), null)
})

test("a check answer becomes one agent's section; nothing to show without models", () => {
  const answer = {
    updates: [{ agent: 'codex', installedVersion: '0.150.0', latestVersion: '0.180.0', command: 'npm i -g @openai/codex@latest', runnable: false, models: ASTRA }],
    current: ['claude']
  }
  const codex = sessionCliUpdateFromView(cliUpdateViewFor(answer as never, 'codex'))!
  assert.deepEqual([codex.agent, codex.runnable, codex.manual, codex.phase], ['codex', false, { command: 'npm i -g @openai/codex@latest' }, 'idle'])
  assert.equal(sessionCliUpdateFromView(cliUpdateViewFor(answer as never, 'claude')), undefined)
  assert.equal(cliUpdateViewFor(answer as never, 'not-an-agent'), null)
  const queued = sessionCliUpdateFromView(cliUpdateViewFor({ ...answer, updates: [{ ...answer.updates[0], runnable: true }] } as never, 'codex', { phase: 'queued' }))!
  assert.equal(queued.phase, 'running')
})

test("the failure's words, with and without the command Orca ran", () => {
  const update = { agent: 'codex', installedVersion: '0.150.0', latestVersion: '0.180.0', command: 'codex update', runnable: true } as const
  const ran = cliUpdateFailure('codex', { phase: 'failed', output: 'EACCES', command: 'codex update <code>' }, update as never)
  assert.equal(ran.title, "Couldn't update Codex CLI")
  assert.equal(ran.description, 'Orca ran codex update <code> on this computer to update your Codex CLI from 0.150.0 to 0.180.0, and it failed.')
  assert.deepEqual([ran.error, ran.tryAgain], ['EACCES', 'Try again'])
  const none = cliUpdateFailure('codex', { phase: 'failed', output: '' }, null)
  assert.equal(none.description, "Orca couldn't update your Codex CLI on this computer.")
  assert.equal(none.error, 'The command printed nothing.')
})
