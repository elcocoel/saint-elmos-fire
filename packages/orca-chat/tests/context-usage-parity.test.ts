// The chat's context readout as Fire reads it (src/context-usage.ts) against Orca 1.4.309:
//   - the summary: Orca's own selectStructuredAgentSessionContextUsage and summarizeContextUsage (lifted verbatim), fed
//     the host's answer (agentSession.options contextUsage) and the live facts, as use-structured-agent-session-context-
//     usage.ts does, on reports, deferred rows, estimates, a percentage alone, unknown, a newer live fact, a floor;
//   - the words: a restatement of NativeChatContextUsageRing.tsx :103-112 (the percent to 0.1, the label with or without
//     tokens) and :199 (the card's head);
//   - Orca's formatContextTokenCount cases (native-chat-context-usage-summary.test.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { selectStructuredAgentSessionContextUsage } from '../lift/src/shared/agent-session/conversation-context/structured-agent-session-context-usage'
import {
  contextUsageRingReadout,
  formatContextTokenCount,
  summarizeContextUsage
} from '../lift/src/shared/native-chat/native-chat-context-usage-summary'
import { chatContextUsage, contextUsageRowGroups, contextUsageWords } from '../src/context-usage'

const REPORT = {
  kind: 'report' as const,
  model: 'claude-opus-5-5',
  usedTokens: 470_100,
  windowTokens: 1_000_000,
  percentage: 47,
  capturedAt: 10,
  categories: [
    { name: 'Messages', tokens: 37_111 },
    { name: 'MCP tools', tokens: 531_738, deferred: true as const },
    { name: 'Free space', tokens: 896_292 },
    { name: 'Empty', tokens: 0 },
    { name: 'Skills', tokens: 9_934 },
    { name: 'Skills', tokens: 10 }
  ]
}
const ESTIMATE = {
  kind: 'estimate' as const,
  capturedAt: 20,
  usage: { inputTokens: 1_000, cacheReadInputTokens: 35_000, cacheCreationInputTokens: 797, outputTokens: 50 }
}
const WINDOW = { tokens: 262_144, capturedAt: 20 }

// [name, host answer, live facts]
const CASES: [string, unknown, unknown][] = [
  ['nothing', undefined, null],
  ['a report from the host', { current: { used: REPORT } }, null],
  ['a report, over the limit', { current: { used: { ...REPORT, percentage: 104.6 } } }, null],
  ['an estimate with its window', { current: { used: ESTIMATE, window: WINDOW } }, null],
  ['an estimate without a window', { current: { used: ESTIMATE } }, null],
  ['a newer live estimate beats the host report', { current: { used: REPORT } }, { used: ESTIMATE, window: WINDOW }],
  ['an older live estimate loses to the host report', { current: { used: { ...REPORT, capturedAt: 30 } } }, { used: ESTIMATE, window: WINDOW }],
  ['the live window fills the host estimate', { current: { used: ESTIMATE } }, { window: WINDOW }],
  ['a percentage alone', undefined, { used: { kind: 'percentage', percentage: 41.26, capturedAt: 1 } }],
  ['unknown after compaction', { current: { used: REPORT } }, { used: { kind: 'unknown', capturedAt: 40 } }],
  ['a floor from the host', { current: { used: REPORT }, contextFloor: { epoch: 'e1', sequence: 5 } }, null]
]

function orcaSummary(support: unknown, live: unknown) {
  const usage = selectStructuredAgentSessionContextUsage([], support as never, null, live as never)
  return usage ? summarizeContextUsage(usage) : null
}

/** NativeChatContextUsageRing.tsx :103-112, :199, restated. */
function orcaWords(usage: NonNullable<ReturnType<typeof orcaSummary>>) {
  const { tokens } = contextUsageRingReadout(usage)
  const percent = String(Math.round(usage.percentage * 10) / 10)
  return {
    percent,
    label: tokens
      ? `Context ${tokens.used} of ${tokens.window} tokens, ${percent}% used`
      : `Context ${percent}% used`,
    head: tokens ? `${tokens.used}/${tokens.window} (${percent}%)` : `${percent}%`
  }
}

test("Fire's summary and words are Orca's on the same facts", () => {
  for (const [name, support, live] of CASES) {
    const orca = orcaSummary(support, live)
    const fire = chatContextUsage(support as never, live as never)
    assert.deepEqual(fire, orca, name)
    if (orca && fire) {
      assert.deepEqual(contextUsageWords(fire), orcaWords(orca), name)
      const rows = contextUsageRowGroups(fire)
      assert.deepEqual(
        [...rows.counted, ...rows.deferred].map(({ row }) => row.name).sort(),
        orca.rows.map((row) => row.name).sort(),
        name
      )
      assert.ok(rows.deferred.every(({ row }) => row.deferred) && rows.counted.every(({ row }) => !row.deferred), name)
    }
  }
})

test('the cases cover what the card draws', () => {
  const report = chatContextUsage({ current: { used: REPORT } } as never)!
  assert.equal(contextUsageWords(report).head, '470.1k/1M (47%)')
  assert.deepEqual(contextUsageRowGroups(report).deferred.map(({ row }) => row.name), ['MCP tools'])
  const estimate = chatContextUsage({ current: { used: REPORT } } as never, { used: ESTIMATE, window: WINDOW } as never)!
  assert.equal(estimate.estimated, true)
  assert.deepEqual(estimate.rows, [])
  const share = chatContextUsage(null, { used: { kind: 'percentage', percentage: 41.26, capturedAt: 1 } } as never)!
  assert.deepEqual(contextUsageWords(share), { percent: '41', label: 'Context 41% used', head: '41%' })
  assert.equal(chatContextUsage({ current: { used: ESTIMATE } } as never), null, 'an estimate needs a window')
})

test("Orca's token counts", () => {
  assert.equal(formatContextTokenCount(999), '999')
  assert.equal(formatContextTokenCount(18_640), '18.6k')
  assert.equal(formatContextTokenCount(999_949), '999.9k')
  assert.equal(formatContextTokenCount(999_950), '1M')
  assert.equal(formatContextTokenCount(1_000_000), '1M')
})

test("a fact Orca's schema refuses is dropped, as Orca drops it (agent-session-turn-record.ts :77)", () => {
  // A report without its categories, model or time: Orca never admits it, so there is no readout, and nothing throws.
  const partial = { used: { kind: 'report', usedTokens: 50_000, windowTokens: 200_000, percentage: 25 } }
  assert.equal(chatContextUsage({ current: partial as never }, null), null)
  assert.equal(chatContextUsage(null, partial as never), null)
  // Beside an admissible fact, the refused one is left out and the other stands.
  const good = chatContextUsage({ current: { used: REPORT } as never }, partial as never)
  assert.deepEqual(good, chatContextUsage({ current: { used: REPORT } as never }, null))
  assert.ok(good)
})
