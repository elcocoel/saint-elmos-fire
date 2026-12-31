// fire: one row for the work of others, wherever it is listed: a chat's helpers (OrcaSubagentRow), its background work
// (OrcaNoticeRow), and the list behind its chip (WorkerChip). The kind's icon or the agent's logo, the sidebar's light, the
// name, and at the end the state and the time. What opens under it is each list's own.
// Styles: ../../native-chat-notices.css (.fm-notice-task-*); the light's are @elmo/side-pane/shell.css's.
'use client';

import type { ReactNode } from 'react';
import { AgentStateDot } from '@elmo/ui/orca/components/agent/AgentStateDot';
import { WORK_LIGHT, type WorkState } from '../../shared/work-of-others';

export function WorkRow({ icon, state, name, status, more, children }: {
  /** The kind's icon (class fm-notice-task-kind) or the agent's logo. */
  icon: ReactNode;
  state: WorkState;
  name: string;
  /** The state and the time (workStatus). */
  status: string;
  /** What else is known of it (its tokens, when it changed), on hover. */
  more?: string | null;
  /** After the status: its Stop, its caret. */
  children?: ReactNode;
}) {
  return (
    <>
      {icon}
      <AgentStateDot state={WORK_LIGHT[state]} title="" />
      <span className="fm-notice-task-label" title={name}>{name}</span>
      <span className="fm-notice-task-status" title={more || undefined}>{status}</span>
      {children}
    </>
  );
}
