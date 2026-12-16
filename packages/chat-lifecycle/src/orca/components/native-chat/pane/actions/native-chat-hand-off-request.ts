// Ported from stablyai/orca @ ccd4592:
//   src/renderer/src/components/native-chat/pane/actions/use-native-chat-hand-off.tsx (the source and
//   request built in its prepare step)
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes: a pure function over the server's view (GET /api/chats/{id}/handoff) and the chat's loaded
//   items, so it can be tested on its own; Orca reads the same fields from its tab store and journal.
import type { ItemView } from '@elmo/orca-client/companion-api';
import type { HandoffView } from '@elmo/orca-client/handoff-api';
import {
  buildAgentSessionContinuationPrompt,
  type AgentSessionContinuationRequest,
} from '../../../../lib/agent-session-continuation';
import { buildAgentSessionHandoffContext } from '../../../../shared/agent-session-handoff-context';

export const HANDOFF_LAUNCH_SOURCE = 'fire_engine_handoff';

/** Orca's source and request from the server's view; null when no focused prompt can be built. */
export function handoffRequest(view: HandoffView, items: readonly ItemView[]): AgentSessionContinuationRequest | null {
  const saved = view.status === 'current' && typeof view.capturedText === 'string';
  const source = {
    sourceKind: 'chat' as const,
    sourceAgent: view.agent,
    sourceTitle: view.title,
    sourceWorkingDirectory: view.workingDirectory,
    transcriptPath: saved ? view.transcriptPath : undefined,
    capturedText: saved ? (view.capturedText ?? '') : buildAgentSessionHandoffContext(items),
  };
  if (!buildAgentSessionContinuationPrompt(source, 'focused')) return null;
  return {
    source,
    worktreeId: view.worktreeId,
    workspacePath: view.workingDirectory ?? '',
    initialCwd: view.workingDirectory,
    launchSource: HANDOFF_LAUNCH_SOURCE,
  };
}
