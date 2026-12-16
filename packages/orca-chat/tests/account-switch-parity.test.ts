// The account-switch notes as Fire reads and words them (src/account-switch.ts) against Orca 1.4.309's own code:
//   - readAutomaticSwitchMove on the cases of Orca's automatic-switch-note.test.ts;
//   - the divider's words against the note Orca writes (automaticSwitchMovedToSentence, lifted; and the onward sentence
//     of src/main/providers/accounts/automatic-switch-reason.ts :223-229, quoted: that file pulls Orca's runtime): the
//     same words, without the note's closing period (NativeChatAutomaticSwitchRow);
//   - the saved-account line against agentAccountSwitchText, the sentence Orca writes for clients that predate it;
//   - the hold on the fixtures of Orca's native-chat-usage-limit-cut.test.ts: the cut while the status names its turn.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { agentSessionFailureWords } from '../lift/src/shared/agent-session/failures/agent-session-failure-words'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../lift/src/shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalRenderItem } from '../lift/src/shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionLatestTurn } from '../lift/src/shared/agent-session/agent-session-wire'
import {
  automaticSwitchMovedToSentence,
  automaticSwitchNoteClientMessageId
} from '../lift/src/shared/agent-session/journal/automatic-switch-note'
import {
  AGENT_ACCOUNT_SWITCH_FRAME_KIND,
  agentAccountSwitchText
} from '../lift/src/shared/native-chat/transcript/notices/agent-account-switch-notice'
import { latestUnresolvedNativeChatUsageLimitCut } from '../lift/src/shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import {
  accountSwitchNoticeText,
  automaticSwitchLabel,
  readAgentAccountSwitchFrame,
  readAutomaticSwitchMove,
  switchingAccountsLabel,
  usageLimitSwitchHold
} from '../src/account-switch'

const note = agentJournalItemKey({
  provider: 'orca',
  clientMessageId: automaticSwitchNoteClientMessageId('orca:turn-1')
})
const onward = agentJournalItemKey({
  provider: 'orca',
  clientMessageId: `${automaticSwitchNoteClientMessageId('orca:turn-1')}:2`
})
const other = agentJournalItemKey({ provider: 'orca', clientMessageId: 'note-1' })

// automatic-switch-reason.ts :223-229 (Orca's English).
const onwardMovedText = (from: string, to: string) => `${from} isn't signed in. Switched to ${to}.`

test("reads a move only from an automatic-switch note that reports one (Orca's cases)", () => {
  assert.deepEqual(readAutomaticSwitchMove(note, 'Moved to b@example.test.'), { to: 'b@example.test' })
  assert.deepEqual(readAutomaticSwitchMove(onward, "a@example.test isn't signed in. Switched to b@example.test."), {
    from: 'a@example.test',
    to: 'b@example.test'
  })
  assert.equal(
    readAutomaticSwitchMove(note, "Claude is out of usage. You only have one Claude account saved, so there's nothing to switch to."),
    null
  )
  assert.equal(readAutomaticSwitchMove(other, 'Moved to b@example.test.'), null)
  assert.equal(readAutomaticSwitchMove(undefined, 'Moved to b@example.test.'), null)
})

const ACCOUNTS = ['b@example.test', 'Work', 'Personal (team)', 'a $& b', "O'Brien", 'x.y@z']

test("the divider says the note Orca wrote, without its period (NativeChatAutomaticSwitchRow)", () => {
  for (const to of ACCOUNTS) {
    const moved = automaticSwitchMovedToSentence(to)
    assert.equal(automaticSwitchLabel(readAutomaticSwitchMove(note, moved)!), moved.slice(0, -1))
    for (const from of ACCOUNTS) {
      const text = onwardMovedText(from, to)
      const move = readAutomaticSwitchMove(onward, text)
      if (!move) continue // an account name with the sentence's own words in it reads as no move, in Orca too
      assert.equal(automaticSwitchLabel(move), text.slice(0, -1))
    }
  }
})

const frame = (payload: unknown, truncated = false) => ({
  provider: 'orca',
  kind: AGENT_ACCOUNT_SWITCH_FRAME_KIND,
  payload: { head: JSON.stringify(payload), truncated, byteLength: 0 }
})

test("the saved-account line is Orca's sentence (agentAccountSwitchText)", () => {
  const notices = [
    ...ACCOUNTS.flatMap((from) => ACCOUNTS.map((to) => ({ from, to }))),
    ...ACCOUNTS.map((to) => ({ to, reason: 'The account needs to sign in again.' })),
    { to: 'Work', reason: 'The native Antigravity account changed. Select the account again in Accounts before launching agy.' },
    { to: 'Work', reason: 'a $1 $& b' }
  ]
  for (const payload of notices) {
    const notice = readAgentAccountSwitchFrame(frame(payload) as never)
    assert.ok(notice, JSON.stringify(payload))
    assert.equal(accountSwitchNoticeText(notice), agentAccountSwitchText(notice))
  }
  assert.equal(
    accountSwitchNoticeText({ from: 'Work', to: 'Personal' }),
    'Finishing this turn on Work. Your next message uses Personal.'
  )
  // Not a note: another frame kind, a truncated payload, a missing account.
  assert.equal(readAgentAccountSwitchFrame({ ...frame({ from: 'a', to: 'b' }), kind: 'notice:other' } as never), null)
  assert.equal(readAgentAccountSwitchFrame(frame({ from: 'a', to: 'b' }, true) as never), null)
  assert.equal(readAgentAccountSwitchFrame(frame({ from: 'a' }) as never), null)
})

test("the switching line names the agent as Orca's label does", () => {
  assert.equal(switchingAccountsLabel('codex'), 'Codex hit its usage limit · switching accounts…')
  assert.equal(switchingAccountsLabel('claude'), 'Claude hit its usage limit · switching accounts…')
})

// Orca's native-chat-usage-limit-cut.test.ts fixtures.
const TURN = 'turn-long'
const latestTurn: AgentSessionLatestTurn = {
  itemId: TURN,
  observedAt: 1000,
  turn: { turnId: TURN, state: 'completed', outcome: 'failure', completedAt: 1500 }
} as AgentSessionLatestTurn
const toolRow = (sequence: number): AgentJournalRenderItem => ({
  itemId: `tool-${sequence}`,
  revision: 1,
  sequence,
  observedAt: 1000 + sequence,
  turnScope: { kind: 'turn', turnItemId: TURN },
  body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'working' }] }
}) as AgentJournalRenderItem
const usageLimitRow = {
  itemId: 'usage-limit',
  revision: 1,
  sequence: 200,
  observedAt: 1500,
  turnScope: { kind: 'turn', turnItemId: TURN },
  body: {
    kind: 'status',
    tone: 'warning',
    ...agentSessionFailureWords(
      { kind: 'usageLimitReached', usageLimit: { window: 'session', resetsAt: 9000 } },
      { surface: 'row', agentName: 'Claude' }
    )
  }
} as AgentJournalRenderItem
const sendRow = {
  itemId: agentJournalSubmissionKey('send-1'),
  revision: 1,
  sequence: 201,
  observedAt: 2000,
  body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'next' }] }
} as AgentJournalRenderItem
const items = [toolRow(198), toolRow(199), usageLimitRow]

test('the hold is the cut while Orca names its turn, as NativeChatInterruptedContinue reads it', () => {
  const cut = latestUnresolvedNativeChatUsageLimitCut(items, [], undefined, latestTurn)
  assert.deepEqual(cut, { turnItemId: TURN, resetsAt: 9000, turnEndedAt: 1500 })
  assert.deepEqual(usageLimitSwitchHold({ items, latestTurn, usageLimitSwitch: { turnItemId: TURN } }), cut)
  // No switch named, or another turn's: no hold.
  assert.equal(usageLimitSwitchHold({ items, latestTurn }), null)
  assert.equal(usageLimitSwitchHold({ items, latestTurn, usageLimitSwitch: null }), null)
  assert.equal(usageLimitSwitchHold({ items, latestTurn, usageLimitSwitch: { turnItemId: 'turn-older' } }), null)
  // A turn that ended without a usage limit has no cut to hold.
  assert.equal(usageLimitSwitchHold({ items: [toolRow(198)], latestTurn, usageLimitSwitch: { turnItemId: TURN } }), null)
  // A newer message in the journal ends the cut, as in Orca (whose page also knows the send it made).
  assert.equal(usageLimitSwitchHold({ items: [...items, sendRow], latestTurn, usageLimitSwitch: { turnItemId: TURN } }), null)
  assert.equal(
    usageLimitSwitchHold({ items: [...items, sendRow], latestTurn, usageLimitSwitch: { turnItemId: TURN } }),
    latestUnresolvedNativeChatUsageLimitCut(
      [...items, sendRow],
      [{ clientMessageId: 'send-1', dispatchState: 'accepted' }] as never,
      undefined,
      latestTurn
    )
  )
})
