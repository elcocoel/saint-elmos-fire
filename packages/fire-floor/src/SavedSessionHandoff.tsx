'use client';

import { AgentSessionContinuationDialog } from '@elmo/chat-lifecycle/orca/components/agent-session-continuation/AgentSessionContinuationDialog';
import type { AgentSessionContinuationRequest } from '@elmo/chat-lifecycle/orca/lib/agent-session-continuation';
import type { ListActionDialogProps } from '@elmo/side-pane/ListWithDetailsView';

export default function SavedSessionHandoff({ result, workspaceLocations, onDismiss, onSubmit }: ListActionDialogProps) {
  const prepared = result as { agents: string[]; defaultAgent: string | null; request: AgentSessionContinuationRequest };
  const workspace = workspaceLocations?.find(({ id }) => id === prepared.request.worktreeId);
  return <AgentSessionContinuationDialog open request={prepared.request} agents={prepared.agents} defaultAgent={prepared.defaultAgent}
    destination={workspace && { name: workspace.workspaceName, branch: workspace.branch }}
    onOpenChange={open => { if (!open) onDismiss(); }} onStart={(agent, prompt, options) => onSubmit({ agent, prompt, ...options })} />;
}
