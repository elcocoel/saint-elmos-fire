// Fire's bridge to Orca's account-switch notes: where an automatic switch moved a chat, a turn finishing on the account
// it started on, and the line while another saved account may take a usage-limit turn over. Which notes these are and
// which turn is held is Orca's own code, copied in lift/ (Orca 1.4.309):
//   src/shared/agent-session/journal/automatic-switch-note.ts (readAutomaticSwitchMove)
//   src/shared/native-chat/transcript/notices/agent-account-switch-notice.ts (readAgentAccountSwitchFrame)
//   src/shared/native-chat/transcript/continuation/native-chat-usage-limit-cut.ts (latestUnresolvedNativeChatUsageLimitCut)
// Where Orca keeps a step inside a React component or hook it is ported here, line for line:
//   src/renderer/src/components/native-chat/messages/reasoning/NativeChatSwitchingAccountsLine.tsx
//     (NativeChatAutomaticSwitchRow's words :127-136, the switching line's words :52-56)
//   src/renderer/src/components/native-chat/messages/notices/native-chat-switch-notice-text.ts (account-switch :27-43)
//   src/renderer/src/components/native-chat/usage/use-native-chat-usage-limit-auto-continue.ts (switchHold :111-116)
//   src/renderer/src/components/native-chat/usage/NativeChatInterruptedContinue.tsx (the cut :105-109, the hold :223)
// MIT License, Copyright (c) 2026 Lovecast Inc. (lift/LICENSE)
// Changes: Orca's English only (lift's i18n shim), so Antigravity's account reason reads as Orca's English does, the
// reason itself. The hold reads the chat's status record and journal as plain inputs instead of Orca's feed and hooks;
// Fire's page has no optimistic sends in the journal, so the cut reads the journal alone (Orca's submissions: none).
import { translate } from '@/i18n/i18n'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import { readAutomaticSwitchMove, type AutomaticSwitchMove } from '../lift/src/shared/agent-session/journal/automatic-switch-note'
import {
  AGENT_ACCOUNT_NOT_MOVED_COPY,
  AGENT_ACCOUNT_SWITCH_COPY,
  readAgentAccountSwitchFrame,
  type AgentAccountSwitchNotice
} from '../lift/src/shared/native-chat/transcript/notices/agent-account-switch-notice'
import {
  latestUnresolvedNativeChatUsageLimitCut,
  type NativeChatUsageLimitCut
} from '../lift/src/shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import type { AgentJournalRenderItem } from '../lift/src/shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionLatestTurn } from '../lift/src/shared/agent-session/agent-session-wire'

export { readAutomaticSwitchMove, readAgentAccountSwitchFrame }
export type { AutomaticSwitchMove, AgentAccountSwitchNotice, NativeChatUsageLimitCut }

const t = translate

/** The divider where an automatic switch moved the chat (NativeChatAutomaticSwitchRow). */
export function automaticSwitchLabel(move: AutomaticSwitchMove): string {
  return move.from === undefined
    ? t('components.native-chat.notices.automaticSwitchMoved', 'Moved to {{account}}', {
        account: move.to
      })
    : t(
        'components.native-chat.notices.automaticSwitchOnwardMoved',
        "{{from}} isn't signed in. Switched to {{to}}",
        { from: move.from, to: move.to }
      )
}

/** The faint line for a chat's saved-account note (nativeChatSwitchNoticeText, account-switch). */
export function accountSwitchNoticeText(notice: AgentAccountSwitchNotice): string {
  return 'reason' in notice
    ? t('components.native-chat.notices.accountNotMoved', AGENT_ACCOUNT_NOT_MOVED_COPY, {
        to: notice.to,
        reason: notice.reason
      })
    : t('components.native-chat.notices.accountSwitch', AGENT_ACCOUNT_SWITCH_COPY, {
        from: notice.from,
        to: notice.to
      })
}

/** The shimmering divider while another account may take the turn over (NativeChatSwitchingAccountsLine). */
export function switchingAccountsLabel(agent: string): string {
  return t(
    'components.native-chat.status.switchingAccounts',
    '{{agent}} hit its usage limit · switching accounts…',
    { agent: structuredAgentLabel(agent) }
  )
}

/** The usage-limit cut another saved account may still take over: the chat's latest unresolved cut while Orca's status
 *  names that same turn in `usageLimitSwitch`; null otherwise (usageLimitSwitchHold). */
export function usageLimitSwitchHold(input: {
  items: readonly AgentJournalRenderItem[]
  latestTurn?: AgentSessionLatestTurn | null
  usageLimitSwitch?: { turnItemId?: unknown } | null
}): NativeChatUsageLimitCut | null {
  const cut = latestUnresolvedNativeChatUsageLimitCut(input.items, [], undefined, input.latestTurn)
  const turnItemId = cut?.turnItemId
  const switchHold = turnItemId !== undefined && input.usageLimitSwitch?.turnItemId === turnItemId
  return switchHold ? cut : null
}
