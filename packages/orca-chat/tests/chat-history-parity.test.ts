// Chat history size and cleanup as Fire reads it (src/chat-history.ts) against Orca 1.4.309:
//   - formatBytes on Orca's own cases (format-bytes.test.ts), and the ledger's once-only case (perf-notice-ledger.test.ts);
//   - the notice's reads in Orca's order (use-perf-notices.ts :93-132): eligible and allowed, the size past 5 GB, the
//     preview past 5 GB;
//   - each deletion answer against what Orca's deleteOldChats toasts (DeleteOldOrcaChatsDialog.tsx :57-176), written out
//     from Orca's source with i18next's plural rule (count 1 takes the _one default) and en-US number format;
//   - the confirm's and the notice's words (DeleteOldOrcaChatsDialog.tsx :189-235, perf-notice-toast.tsx :88-104).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { formatBytes } from '../lift/src/shared/text/format-bytes'
import { isOrcaChatHistoryNoticeEligible } from '../lift/src/shared/perf-notices/perf-notice-settings'
import {
  chatHistoryBadge,
  chatHistoryNotice,
  chatHistoryNoticeMayRead,
  chatHistoryNoticeWords,
  chatHistoryPastLine,
  canShowPerfNotice,
  deleteOldChatsParams,
  deleteOldChatsWords,
  deletionOutcome,
  recordPerfNoticeShown
} from '../src/chat-history'

const GB = 1024 ** 3
const DAY = 24 * 60 * 60_000
const AFTER_QUIET = 2_000_000_000_000

test("Orca's byte cases", () => {
  assert.equal(formatBytes(1023.6), '1.00 KB')
  assert.equal(formatBytes(1024 * 1024 - 1), '1.00 MB')
  assert.equal(formatBytes(1024 ** 3 - 1), '1.00 GB')
  assert.equal(formatBytes(10239), '10.0 KB')
  assert.equal(formatBytes(1536), '1.50 KB')
  assert.equal(formatBytes(512), '512 B')
})

test('the badge shows only a size above nothing', () => {
  assert.equal(chatHistoryBadge(null), null)
  assert.equal(chatHistoryBadge({ bytes: 0 }), null)
  assert.equal(chatHistoryBadge({ bytes: 6.2 * GB }), `Chat history: ${formatBytes(6.2 * GB)}`)
})

test("the notice's reads, in Orca's order", () => {
  // Orca's eligibility: an existing profile (frozen true) with the switch off.
  for (const settings of [
    null,
    {},
    { orcaChatHistoryNoticeEligible: true },
    { orcaChatHistoryNoticeEligible: true, deleteOrcaChatsWithWorkspace: true },
    { orcaChatHistoryNoticeEligible: false }
  ]) {
    assert.equal(chatHistoryNoticeMayRead(settings, AFTER_QUIET), isOrcaChatHistoryNoticeEligible(settings), JSON.stringify(settings))
  }
  // Turned off in Settings > Notifications.
  assert.equal(chatHistoryNoticeMayRead({ orcaChatHistoryNoticeEligible: true, perfNoticesOff: ['orca-chat-history'] }, AFTER_QUIET), false)
  // The size line, then the preview line, both 5 GB.
  assert.equal(chatHistoryPastLine(null), false)
  assert.equal(chatHistoryPastLine({ bytes: 5 * GB - 1 }), false)
  assert.equal(chatHistoryPastLine({ bytes: 5 * GB }), true)
  const preview = { previewId: 'p', chats: 12, bytes: 5 * GB, expiresAt: 1 }
  assert.deepEqual(chatHistoryNotice(preview), { id: 'orca-chat-history', ...preview })
  assert.equal(chatHistoryNotice({ ...preview, bytes: 5 * GB - 1 }), null)
  assert.equal(chatHistoryNotice(null), null)
})

test("Orca's once-only ledger case", () => {
  assert.equal(canShowPerfNotice('orca-chat-history', AFTER_QUIET), true)
  recordPerfNoticeShown('orca-chat-history', AFTER_QUIET)
  assert.equal(canShowPerfNotice('orca-chat-history', AFTER_QUIET + 30 * DAY), false)
  assert.equal(chatHistoryNoticeMayRead({ orcaChatHistoryNoticeEligible: true }, AFTER_QUIET + 30 * DAY), false)
})

const AUTOMATIC = 'Chats from deleted workspaces will now be cleaned up automatically.'
const CHANGE = { kind: 'change', label: 'Change setting' }
const REVIEW = { kind: 'review', label: 'Review setting' }

test('each deletion answer says what Orca toasts', () => {
  const cases: [Parameters<typeof deletionOutcome>[0], ReturnType<typeof deletionOutcome>][] = [
    [{ status: 'reply-unknown' }, { tone: 'error', title: "Couldn't confirm whether old chats were deleted", description: null, action: REVIEW as never }],
    [{ status: 'expired' }, { tone: 'error', title: "Couldn't delete old chats", description: "Nothing was deleted and the setting wasn't changed.", action: REVIEW as never }],
    [{ status: 'failed' }, { tone: 'error', title: "Couldn't delete old chats", description: "Nothing was deleted and the setting wasn't changed.", action: REVIEW as never }],
    [{ status: 'setting-unknown' }, { tone: 'error', title: "Couldn't delete old chats", description: 'Nothing was deleted.', action: REVIEW as never }],
    [{ status: 'still-deleting' }, { tone: 'info', waiting: true, title: 'Still deleting old chats', description: `This is taking longer than expected and continues in the background. ${AUTOMATIC}`, action: CHANGE as never }],
    [{ status: 'not-checked', left: 3 }, { tone: 'info', title: 'No old chats were deleted', description: `Some of your workspace folders couldn't be checked right now, so nothing was deleted yet. ${AUTOMATIC}`, action: CHANGE as never }],
    [{ status: 'done', deleted: 0, bytes: 0, left: 0 }, { tone: 'info', title: 'No old chats were deleted', description: AUTOMATIC, action: CHANGE as never }],
    [{ status: 'done', deleted: 1, bytes: 1024, left: 1 }, { tone: 'success', title: 'Deleted 1 old chat', description: `About 1.00 KB will be freed in the background. 1 chat wasn't deleted this time. ${AUTOMATIC}`, action: CHANGE as never }],
    [{ status: 'done', deleted: 1234, bytes: 6 * GB, left: 2 }, { tone: 'success', title: 'Deleted 1,234 old chats', description: `About 6.00 GB will be freed in the background. 2 chats weren't deleted this time. ${AUTOMATIC}`, action: CHANGE as never }]
  ]
  for (const [answer, said] of cases) assert.deepEqual(deletionOutcome(answer), said, JSON.stringify(answer))
})

test("the confirm's and the notice's words", () => {
  assert.deepEqual(chatHistoryNoticeWords({ bytes: 6 * GB }), {
    title: 'You have about 6.00 GB of chats from deleted workspaces',
    description: 'Free up space by removing them.',
    action: 'Free up space'
  })
  const many = deleteOldChatsWords({ chats: 1500, bytes: 6 * GB })
  assert.equal(many.title, 'Free up 6.00 GB?')
  assert.equal(many.description, "Deletes 1,500 chats from workspaces you've already deleted. Orca will also delete them automatically from now on (you can turn it off in Settings > Agents). Chats in your current workspaces stay.")
  assert.equal(deleteOldChatsWords({ chats: 1, bytes: 5 * GB }).description.startsWith('Deletes 1 chat from'), true)
  assert.deepEqual([many.cancel, many.confirm], ['Cancel', 'Free up space'])
  assert.deepEqual(deleteOldChatsParams('p', 1000), { previewId: 'p', replyBy: 1000 + 10 * 60_000 })
})
