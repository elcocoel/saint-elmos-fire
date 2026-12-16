// Lifted from: orca src/shared/native-chat/native-chat-steer-marks.ts @ v1.4.310 (7c936cc5dd3f)
// Mode: verbatim
// Modifications: none
import type { AgentJournalProducerLinkage } from '../agent-session/journal/agent-session-journal-types'

/** What a person's steer shows under it: unread while the agent has yet to read it, or cut off by
 *  a Stop or a close before it did. */
export type NativeChatSteerMarks = {
  /** Sent into a running turn whose agent has yet to read it. */
  unreadSteer?: true
  /** A steer a Stop or a close cut off before the agent read it. */
  notAnswered?: 'stop' | 'close'
}

/** A structured row's journal producer linkage, and its steer marks. */
export type NativeChatJournalRowFields = AgentJournalProducerLinkage & NativeChatSteerMarks
