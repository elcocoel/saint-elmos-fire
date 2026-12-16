// Orca's agent-switch rules (src/agent-switch.ts: the copied send wire, and the pick rules ported from Orca's hook) on
// the shared table, tests/fixtures/agent-switch-parity.json. The engine's port runs the same table
// (engine/tests/test_agent_pick.py), so the two give the same answer on the same input.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {
  harnessSwitchedLabel,
  livePick,
  pendingSwitchNotice,
  pickFor,
  pickIsStale,
  sendableTargetSelection,
  structuredAgentSessionSendDelivery,
  structuredAgentSessionSendWire,
  type AgentPick
} from '../src/agent-switch'

const table = JSON.parse(fs.readFileSync(new URL('./fixtures/agent-switch-parity.json', import.meta.url), 'utf8'))
const opt = <T,>(value: T | null): T | undefined => (value === null ? undefined : value)

test("a send's delivery: Orca's own cases", () => {
  for (const row of table.delivery) {
    const got = structuredAgentSessionSendDelivery({
      requested: opt(row.requested),
      targetAgent: opt(row.targetAgent),
      currentAgent: opt(row.currentAgent)
    })
    assert.equal(got, row.expected, JSON.stringify(row))
  }
})

test("what a send puts on the wire", () => {
  for (const row of table.wire) {
    const got = structuredAgentSessionSendWire({
      requested: opt(row.requested),
      queueSupported: row.queueSupported,
      targetSelection: opt(row.targetSelection),
      currentAgent: row.currentAgent
    })
    assert.deepEqual(got, row.expected, JSON.stringify(row))
  }
})

test('what a pick saves, which pick applies, what a send carries of it', () => {
  for (const row of table.pickFor) {
    assert.deepEqual(pickFor(row.agent, row.activeAgent, opt(row.options), opt(row.modelLabel)) ?? null, row.expected, JSON.stringify(row))
  }
  for (const row of table.live) {
    const picked = opt(row.picked) as AgentPick | undefined
    assert.equal(livePick(picked, row.activeAgent) !== undefined, row.expected, JSON.stringify(row))
    assert.equal(pickIsStale(picked, row.activeAgent), row.stale, JSON.stringify(row))
  }
  for (const row of table.sendable) {
    assert.deepEqual(sendableTargetSelection(row.picked), row.expected)
  }
})

test("the switcher's and the transcript's words", () => {
  for (const row of table.words) {
    assert.equal(row.pending ? pendingSwitchNotice(row.pending) : harnessSwitchedLabel(row.from, row.to), row.expected)
  }
})
