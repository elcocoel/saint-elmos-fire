// Ported from stablyai/orca @ ccd4592:
//   src/renderer/src/components/native-chat/session/options/controls/native-chat-permission-mode-labels.ts
//   src/shared/agent-launch/permissions/agent-chat-permission-support.ts (the modes each agent's chats offer)
//   src/shared/agent-session/options/structured-agent-session-permission-option.ts ("Agent's own settings")
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes: English strings without Orca's i18n; Phosphor icons in place of lucide's (Hand, NotePencil,
//   ShieldCheck, ShieldWarning); one module for the labels, the descriptions and the agent table.
import type { Icon } from '@phosphor-icons/react';
import { Hand, NotePencil, ShieldCheck, ShieldWarning } from '@phosphor-icons/react';

export type AgentChatPermissionMode = 'ask' | 'accept-edits' | 'auto' | 'full-access';

const ALL_MODES: readonly AgentChatPermissionMode[] = ['ask', 'accept-edits', 'auto', 'full-access'];

/** The modes one agent's chats offer (agent-chat-permission-support.ts). The server sends the same list. */
export const AGENT_CHAT_PERMISSION_MODES_BY_AGENT: Readonly<Record<string, readonly AgentChatPermissionMode[]>> = {
  claude: ['ask', 'accept-edits', 'auto', 'full-access'],
  codex: ['ask', 'auto', 'full-access'],
  grok: ['ask', 'full-access'],
  opencode: ['ask', 'full-access'],
  opencode2: ['ask', 'full-access'],
  omp: ['ask', 'full-access'],
  antigravity: ['ask', 'accept-edits', 'full-access'],
};

export function isAgentChatPermissionMode(value: unknown): value is AgentChatPermissionMode {
  return typeof value === 'string' && (ALL_MODES as readonly string[]).includes(value);
}

export const NATIVE_CHAT_PERMISSION_MODE_ICONS: Readonly<Record<AgentChatPermissionMode, Icon>> = {
  ask: Hand,
  'accept-edits': NotePencil,
  auto: ShieldCheck,
  'full-access': ShieldWarning,
};

export function nativeChatPermissionModeLabel(mode: AgentChatPermissionMode): string {
  switch (mode) {
    case 'ask':
      return 'Ask for approval';
    case 'accept-edits':
      return 'Accept edits';
    case 'auto':
      return 'Approve for me';
    case 'full-access':
      return 'Full access';
  }
}

/** `agent` absent describes the mode for every agent, as Orca's new-chat setting does. */
export function nativeChatPermissionModeDescription(mode: AgentChatPermissionMode, agent?: string | null): string {
  switch (mode) {
    case 'ask':
      return agent !== 'claude'
        ? "Asks before edits or commands it isn't already allowed to make"
        : "Asks before edits and commands your settings don't allow";
    case 'accept-edits':
      return agent === 'antigravity'
        ? 'Approves file edits; asks for the rest'
        : 'Approves file edits and file commands; asks for the rest';
    case 'auto':
      return 'Reviews approval requests for you';
    case 'full-access':
      return agent === 'codex' ? 'Never asks; can edit any file and use the network' : 'Never asks before edits or commands';
  }
}

export const NATIVE_CHAT_PERMISSION_PICKER_TITLE = 'Permissions';

/** What the picker calls the mode in force, including Orca's "own" (the agent's own settings). */
export function nativeChatPermissionCurrentLabel(current: string | null | undefined): string {
  if (isAgentChatPermissionMode(current)) return nativeChatPermissionModeLabel(current);
  if (current === 'own') return "Agent's own settings";
  if (current === 'plan') return 'Plan mode';
  if (current === 'read-only') return 'Read only';
  return current || NATIVE_CHAT_PERMISSION_PICKER_TITLE;
}
