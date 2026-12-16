// Fire shim at the boundary of: orca src/renderer/src/components/activity/inbox/activity-inbox-entries.tsx
// Mode: shim
// Modifications: Orca's file draws each inbox row (React, icons, the bot item popover, the window's store). The carried
// inbox code (activity-inbox-filters.ts, activity-inbox-order.ts, activity-inbox-entry-state.ts) reads its
// ActivityInboxEntry type only; the shim declares it as Orca's file does (lines 36-73).
import type { HostAccessRequest } from '@/lib/bot-access-requests'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import type { AgentPaneThread } from '../threads/activity-thread-types'

export type ActivityInboxEntry =
  | {
      kind: 'agent'
      key: string
      at: number
      thread: AgentPaneThread
      ask: boolean
      /** Read rows stay listed, drawn read, until cleared. */
      read: boolean
      /** Blocked on you: it stays until answered, opened or not. */
      todo?: true
      /** The bot whose workspace the agent runs in: its row is the bot's. */
      bot: Bot | null
      gone?: true
      /** Kept only because it was opened, even if its pane still exists. */
      openedOnly?: true
    }
  | {
      kind: 'item'
      key: string
      at: number
      bot: Bot
      item: BotItem
      read: boolean
      /** Its host is too old to say what is new to you: it stays until it is answered. */
      todo?: true
      gone?: true
      openedOnly?: true
    }
  | {
      kind: 'access'
      key: string
      at: number
      request: HostAccessRequest
      bot: Bot | null
      /** Kept only because you opened it: answered, or its pane closed. Opening it again does nothing. */
      gone?: true
      openedOnly?: true
  }
