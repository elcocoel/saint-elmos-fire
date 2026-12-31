// Ported from stablyai/orca v1.4.301:
//   src/renderer/src/components/native-chat/subagents/NativeChatSubagentRun.tsx (a turn's subagents under one
//     summary row, one row each once opened; a lone subagent is its own row; each opens to what it is doing, or once
//     settled its result, then its role, model and tokens)
//   src/renderer/src/components/native-chat/messages/events/NativeChatEventRow.tsx (the row that opens to its details)
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   - Fire's one row for the work of others (WorkRow.tsx: the agent mark, the light, the name, the state and the time) in
//     place of Orca's event row with a badge; the row is a native disclosure (<details>), so a tap or Enter opens it, and
//     its end says what Orca's badge and hover time say: the state, the run's length once settled. The tokens on hover. No live clock (as Fire's task rows: live time is not drawn in the transcript).
//   - No Open button: Orca opens a subagent in its own sheet; a Claude subagent has no chat of its own that Fire can
//     open, so the row opens to its details only.
//   - The result is plain text in a quiet box that scrolls (subagentResultText): the host keeps only a capped excerpt
//     of the subagent's last message with its line breaks folded, so its markdown no longer parses (a heading's marks
//     run on into the text); Orca renders it as markdown.
//   - A row with no structured roster draws its frozen sentence as one quiet row (agent mark and words), never raw text.
'use client';

import type { ReactNode } from 'react';
import { CaretRight, Robot } from '@phosphor-icons/react';

import type { ItemView } from '@elmo/orca-client/companion-api';
import {
  normalizeSubagentState,
  subagentResultText,
  subagentEntryDetail,
  subagentEntryStatus,
  subagentFacts,
  subagentGroupHeader,
  subagentGroupStatus,
  subagentRowOfItems,
  subagentTokensText,
  subagentWorkState,
  type OrcaSubagentEntry,
  type OrcaSubagentGroup,
  type OrcaSubagentState,
} from '../../shared/native-chat-subagents';
import { WorkRow } from './WorkRow';

const KIND = <Robot aria-hidden="true" className="fm-notice-task-kind" />;

const plainBody = (text: string) => <div className="fm-notice-prose">{text}</div>;

/** Draws a roster row's own prose (Fire's MarkdownView, say); plain pre-wrap text by default. */
type BodyProps = { renderBody?: (text: string) => ReactNode };

/** The subagent rows one layout entry folded (OrcaSubagentRowView): rosters, else the frozen sentence. */
export function OrcaSubagentRun({ items, renderBody = plainBody }: { items: readonly ItemView[] } & BodyProps) {
  const row = subagentRowOfItems(items);
  if (!row.prose && row.groups.length === 0 && row.fallback === null) return null;
  return (
    <div className="fm-notice-tasks" data-subagent-run="">
      {row.prose ? <div className="fm-notice-aside">{renderBody(row.prose)}</div> : null}
      {row.groups.map((group) => <SubagentGroupRow key={group.groupId} group={group} />)}
      {row.fallback !== null ? (
        <div className="fm-notice-task" data-subagent-row="" data-fallback="">
          <div className="fm-notice-task-head">
            <Robot aria-hidden="true" className="fm-notice-task-kind" />
            <span className="fm-notice-task-label" title={row.fallback}>{row.fallback}</span>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** A turn's subagents: one row each when there is one, else a summary row that opens to them. */
function SubagentGroupRow({ group }: { group: OrcaSubagentGroup }) {
  if (group.agents.length === 1) return <SubagentEntryRow agent={group.agents[0]!} />;
  const header = subagentGroupHeader(group.agents);
  // The mark says the group's state: working while any child works, else the worst outcome.
  const state: OrcaSubagentState = header.working ? 'working' : (header.alertState ?? header.verdictState);
  return (
    <details className="fm-notice-task fm-subagent" data-subagent-row="" data-subagent-group="" data-state={state}>
      <summary className="fm-notice-task-head">
        <WorkRow icon={KIND} state={subagentWorkState(state)} name={header.headline} status={subagentGroupStatus(header)} more={header.tokens}>
          <CaretRight aria-hidden="true" className="fm-notice-details-chevron" />
        </WorkRow>
      </summary>
      <div className="fm-subagent-rows">
        {group.agents.map((agent) => <SubagentEntryRow key={agent.id} agent={agent} />)}
      </div>
    </details>
  );
}

/** One subagent: its name and status; opens to what it is doing, or its result, then its role and model. */
function SubagentEntryRow({ agent }: { agent: OrcaSubagentEntry }) {
  const state = normalizeSubagentState(agent.state);
  const working = state === 'working';
  const step = working ? subagentEntryDetail(agent) : null;
  const result = working ? '' : subagentResultText(agent.lastMessage ?? '');
  const facts = subagentFacts(agent);
  const row = { icon: KIND, state: subagentWorkState(state), name: agent.label, status: subagentEntryStatus(agent),
    more: typeof agent.tokens === 'number' ? subagentTokensText(agent.tokens) : null };
  if (!step && !result && !facts) {
    return (
      <div className="fm-notice-task" data-subagent-row="" data-state={state}>
        <div className="fm-notice-task-head"><WorkRow {...row} /></div>
      </div>
    );
  }
  return (
    <details className="fm-notice-task fm-subagent" data-subagent-row="" data-state={state}>
      <summary className="fm-notice-task-head">
        <WorkRow {...row}><CaretRight aria-hidden="true" className="fm-notice-details-chevron" /></WorkRow>
      </summary>
      <div className="fm-subagent-body">
        {step ? <p className="fm-subagent-step">{step}</p> : null}
        {result ? <p className="fm-subagent-result">{result}</p> : null}
        {facts ? <p className="fm-subagent-facts">{facts}</p> : null}
      </div>
    </details>
  );
}
