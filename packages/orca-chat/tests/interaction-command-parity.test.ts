// `/plan <prompt>` as Fire reads it (src/interaction-command.ts) against Orca 1.4.309:
//   - the parser on the cases of Orca's structured-agent-session-composer.test.ts :186-205 ("interaction mode prefix
//     parsing"), the parser itself lifted verbatim;
//   - interactionSend against Orca's own split of a send (native-chat-structured-composer-dispatch.ts :53-74 with
//     structured-agent-session-composer.ts :204-213): the exact command sets the mode only (Orca's host command),
//     a prompt after it is an interaction prefix (mode first, then the prompt), and nothing on a chat that does not
//     offer interactionMode.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  agentSessionInteractionCommand,
  parseAgentSessionInteractionCommand
} from '../lift/src/shared/agent-session/options/permissions/agent-session-interaction-mode'
import { interactionSend } from '../src/interaction-command'

const PARSE_CASES: [string, string, ReturnType<typeof parseAgentSessionInteractionCommand>][] = [
  ['claude', '/plan', { mode: 'plan', token: '/plan', prompt: '' }],
  ['claude', '/PLAN   ', { mode: 'plan', token: '/plan', prompt: '' }],
  ['claude', '/plan describe it', { mode: 'plan', token: '/plan', prompt: 'describe it' }],
  ['claude', '/plan\n  line 1\n  line 2  ', { mode: 'plan', token: '/plan', prompt: '  line 1\n  line 2' }],
  ['codex', '/DEFAULT ship it', { mode: 'default', token: '/default', prompt: 'ship it' }],
  ['claude', '/default ship it', null]
]

test("Orca's parser cases", () => {
  for (const [agent, draft, expected] of PARSE_CASES) {
    assert.deepEqual(parseAgentSessionInteractionCommand(agent, draft), expected, draft)
  }
  for (const draft of [' /plan foo', '/planning foo', '/plan/foo', 'hello /plan foo']) {
    assert.equal(parseAgentSessionInteractionCommand('codex', draft), null, draft)
  }
  assert.equal(agentSessionInteractionCommand('claude', '/plan foo'), null)
})

/** Orca's split, restated from its two call sites: the host command first, then the prefix. */
function orcaSplit(agent: string, text: string, offers: boolean) {
  if (!offers) return null
  const exact = agentSessionInteractionCommand(agent, text)
  if (exact !== null) return { mode: exact, prompt: null }
  const parsed = parseAgentSessionInteractionCommand(agent, text)
  return parsed !== null && parsed.prompt !== '' ? { mode: parsed.mode, prompt: parsed.prompt } : null
}

test('a send: the exact command sets the mode, a prompt after it goes once the mode is set', () => {
  const drafts = [...PARSE_CASES.map(([, draft]) => draft), ' /plan foo', '/planning foo', 'hello', '/compact', '/plan /ship']
  for (const agent of ['claude', 'codex', 'opencode']) {
    for (const draft of drafts) {
      for (const offers of [true, false]) {
        assert.deepEqual(interactionSend(agent, draft, offers), orcaSplit(agent, draft, offers), `${agent} ${draft} ${offers}`)
      }
    }
  }
  assert.deepEqual(interactionSend('claude', '/plan why blue?', true), { mode: 'plan', prompt: 'why blue?' })
  assert.deepEqual(interactionSend('claude', '/plan', true), { mode: 'plan', prompt: null })
  assert.deepEqual(interactionSend('claude', '/plan /ship', true), { mode: 'plan', prompt: '/ship' })
  assert.equal(interactionSend('claude', '/plan why blue?', false), null, 'a chat without the mode sends the words')
})
