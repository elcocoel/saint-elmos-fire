// A chat's to-do list, on the card of a message between agents (OrcaAgentMessageCard.tsx, AgentCard): the app's logo in a
// column of its own, then the light of the step being done now, its words, and how many are done. Open, that line stays as
// it is; under it the steps still to come in the app's order, a thin line, and the finished ones, quieter, in the order
// they were finished. Each light is Fire's own state light (AgentStateDot), all under each other, and so are the words.
// Which list shows, when it goes, and its words are Orca's own code (@elmo/orca-chat, src/task-list.ts); where it stands
// is Orca's too, ported from stablyai/orca @ v1.4.309 (MIT License, Copyright (c) 2026 Lovecast Inc.,
// THIRD-PARTY-NOTICES.md): src/renderer/src/components/native-chat/tools/tasks/NativeChatDockedTaskList.tsx.
// Styles: ../../native-chat-task-list.css, which each door imports; the lights are @elmo/side-pane/shell.css's.
'use client';

import { useMemo, type CSSProperties, type ReactNode } from 'react';
import { AgentStateDot } from '@elmo/ui/orca/components/agent/AgentStateDot';
import { orcaJournalItems, type ItemView } from '@elmo/orca-client/companion-api';
import {
  dockedTaskList,
  nativeChatCompletedTaskCount,
  nativeChatTaskLabel,
  taskListTitle,
  taskProgressLabel,
  taskStatusLabel,
  type DockedTaskList,
  type NativeChatTask,
} from '@elmo/orca-chat/generated/chat.js';
import { AgentAvatar, AgentCard } from './OrcaAgentMessageCard';

/** A task's light. The one in hand breathes only while its chat works; else it is the ring of work that waits. */
function lightOf(task: NativeChatTask, working: boolean): string {
  if (task.status === 'completed') return 'done';
  if (task.status === 'in_progress') return working ? 'working' : 'monitoring';
  return task.status === 'failed' ? 'failed' : 'idle';
}

const isOver = ({ status }: NativeChatTask): boolean => status !== 'pending' && status !== 'in_progress';

/** The finished steps in the order they were finished; those the chat does not tell it of, in the app's. */
function finishedTasks({ tasks, finished = [] }: DockedTaskList): NativeChatTask[] {
  const rest = tasks.filter(isOver);
  const told = finished.flatMap((words) => {
    const at = rest.findIndex(({ content }) => content === words);
    return at < 0 ? [] : rest.splice(at, 1);
  });
  return [...told, ...rest];
}

/** The card's steps from top to bottom: the one in hand, else the next one; what is to come; what is finished. A list that
 *  is finished whole stands in the app's order. */
function inOrder(list: DockedTaskList): { now: NativeChatTask; ahead: NativeChatTask[]; over: NativeChatTask[] } {
  const open = list.tasks.filter((task) => !isOver(task));
  const now = open.find(({ status }) => status === 'in_progress') ?? open[0];
  if (!now) return { now: list.tasks[0]!, ahead: list.tasks.slice(1), over: [] };
  return { now, ahead: open.filter((task) => task !== now), over: finishedTasks(list) };
}

export function OrcaTaskCard({ list, agent, working }: {
  list: DockedTaskList; agent: string | null | undefined; working: boolean;
}) {
  const { now, ahead, over } = inOrder(list);
  const completed = nativeChatCompletedTaskCount(list);
  const progress = taskProgressLabel(completed, list.tasks.length);
  const step = (task: NativeChatTask, words: ReactNode) => (
    <>
      <span className="fm-tasks-light"><AgentStateDot state={lightOf(task, working)} title="" /></span>
      {words}
    </>
  );
  const row = (task: NativeChatTask, key: string) => (
    <li key={key} className="fm-tasks-step" data-over={isOver(task) ? '' : undefined}>
      {step(task, <span className="fm-tasks-words"><span className="fm-sr-only">{taskStatusLabel(task)}: </span>{nativeChatTaskLabel(task)}</span>)}
    </li>
  );
  return (
    <AgentCard
      heading="tasks"
      label={`${taskListTitle()}. ${progress}. ${nativeChatTaskLabel(now)}`}
      avatar={<AgentAvatar agent={agent} />}
      words={<span className="fm-tasks-count" style={{ '--fm-tasks-digits': String(list.tasks.length).length } as CSSProperties}>{completed}/{list.tasks.length}</span>}
      names={(
        <div className="fm-agent-card-senders fm-tasks-step" data-over={isOver(now) ? '' : undefined}>
          {step(now, <span className="fm-tasks-words" title={nativeChatTaskLabel(now)}>{nativeChatTaskLabel(now)}</span>)}
        </div>
      )}
    >
      {() => (
        <>
          {list.tasks.length > 1 ? (
            <ul aria-label={taskListTitle()} className="fm-tasks-list">
              {ahead.map((task, index) => row(task, `ahead-${index}`))}
              {over.length ? <li aria-hidden="true" className="fm-tasks-line" /> : null}
              {over.map((task, index) => row(task, `over-${index}`))}
            </ul>
          ) : null}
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
