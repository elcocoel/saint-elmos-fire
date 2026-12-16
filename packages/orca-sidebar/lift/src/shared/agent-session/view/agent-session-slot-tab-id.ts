// Lifted from: orca src/shared/agent-session/view/agent-session-slot-tab-id.ts @ v1.4.310 (7c936cc5dd3f)
// Mode: verbatim
// Modifications: none
/** A chat tab slot id minted once, never derived from the chat's session id. New chats don't mint
 *  one yet; readers accept it so tabs that carry one resolve to their chat. */
const SLOT_TAB_PREFIX = 'chat-tab-'

export function isAgentSessionSlotTabId(tabId: string): boolean {
  return tabId.startsWith(SLOT_TAB_PREFIX) && tabId.length > SLOT_TAB_PREFIX.length
}
