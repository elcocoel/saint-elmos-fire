// A chat's to-do list, on the card of a message between agents (OrcaAgentMessageCard.tsx, AgentCard): the agent's own
// logo in its circle, each task as Fire's own state light (AgentStateDot: an empty ring, the breathing light, the settled
// one) in the card's quiet words, what is being done now in the words that count; open, the tasks stand under it, each with
// its light, and the row says the number alone.
// Which list shows, when it goes, and its words are Orca's own code (@elmo/orca-chat, src/task-list.ts); where it stands
// is Orca's too, ported from stablyai/orca @ v1.4.309 (MIT License, Copyright (c) 2026 Lovecast Inc.,
// THIRD-PARTY-NOTICES.md): src/renderer/src/components/native-chat/tools/tasks/NativeChatDockedTaskList.tsx.
// Styles: ../../native-chat-task-list.css, which each door imports; the lights are @elmo/side-pane/shell.css's.
'use client';

import { useMemo, type CSSProperties } from 'react';
import { AgentStateDot } from '@elmo/ui/orca/components/agent/AgentStateDot';
import { orcaJournalItems, type ItemView } from '@elmo/orca-client/companion-api';
import {
  dockedTaskList,
  nativeChatCompletedTaskCount,
  nativeChatTaskLabel,
  taskListTitle,
  taskProgressLabel,
  taskStatusLabel,
  type NativeChatTask,
  type NativeChatTaskList,
} from '@elmo/orca-chat/generated/chat.js';
import { AgentAvatar, AgentCard } from './OrcaAgentMessageCard';

/** A task's light. The one in hand breathes only while its chat works; else it is the ring of work that waits. */
function lightOf(task: NativeChatTask, working: boolean): string {
  if (task.status === 'completed') return 'done';
  if (task.status === 'in_progress') return working ? 'working' : 'monitoring';
  return task.status === 'failed' ? 'failed' : 'idle';
}

/** The task in hand, else the next one, else the last. */
const taskNow = ({ tasks }: NativeChatTaskList): NativeChatTask =>
  tasks.find((task) => task.status === 'in_progress') ?? tasks.find((task) => task.status === 'pending') ?? tasks.at(-1)!;

/** As many lights as fit beside the words in a narrow pane; a longer list says its number. */
const LIGHTS_IN_HEAD = 10;

export function OrcaTaskCard({ list, agent, working }: {
  list: NativeChatTaskList; agent: string | null | undefined; working: boolean;
}) {
  const now = taskNow(list);
  const completed = nativeChatCompletedTaskCount(list);
  const progress = taskProgressLabel(completed, list.tasks.length);
  const fits = list.tasks.length <= LIGHTS_IN_HEAD;
  const light = (task: NativeChatTask) => <AgentStateDot state={lightOf(task, working)} title="" />;
  return (
    <AgentCard
      heading="tasks"
      label={`${taskListTitle()}. ${progress}. ${nativeChatTaskLabel(now)}`}
      // One thing breathes: the logo, until a light on the card does.
      avatar={(open) => <AgentAvatar agent={agent} working={working && !open && !fits} />}
      words={(open) => (fits && !open
        ? list.tasks.map((task, index) => <span key={index} className="fm-tasks-light">{light(task)}</span>)
        : <span className="fm-tasks-count" style={{ '--fm-tasks-digits': String(list.tasks.length).length } as CSSProperties}>{completed}/{list.tasks.length}</span>)}
      names={(open) => (
        <div className="fm-agent-card-senders" data-status={now.status}>
          {open ? null : <span className="fm-agent-card-sender" title={nativeChatTaskLabel(now)}>{nativeChatTaskLabel(now)}</span>}
        </div>
      )}
    >
      {() => (
        <>
          <ul aria-label={taskListTitle()} className="fm-tasks-list">
            {list.tasks.map((task, index) => (
              <li key={index} data-status={task.status}>
                <span className="fm-tasks-light">{light(task)}</span>
                <span className="fm-tasks-words"><span className="fm-sr-only">{taskStatusLabel(task)}: </span>{nativeChatTaskLabel(task)}</span>
              </li>
            ))}
          </ul>
          {list.explanation ? <p className="fm-tasks-why">{list.explanation}</p> : null}
        </>
      )}
    </AgentCard>
  );
}

/** The chat's list between its transcript and its message box. */
export function OrcaDockedTaskList({ items, ...card }: {
  items: readonly ItemView[]; agent: string | null | undefined; working: boolean;
}) {
  const list = useMemo(() => dockedTaskList(orcaJournalItems(items)), [items]);
  return list ? <div className="fm-tasks"><OrcaTaskCard list={list} {...card} /></div> : null;
}
