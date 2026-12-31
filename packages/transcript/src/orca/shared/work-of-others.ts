// fire: the work of others (a chat's helpers, its background work, its workers): one word and one light per state, wherever
// a row of it is drawn (WorkRow.tsx).

export type WorkState = 'working' | 'done' | 'failed' | 'waiting' | 'idle' | 'stopped' | 'coordinator' | 'unverifiable';

export const WORK_WORD: Record<WorkState, string> = {
  working: 'working',
  done: 'done',
  failed: 'failed',
  waiting: 'waiting on you',
  idle: 'idle',
  stopped: 'stopped',
  coordinator: 'waiting on coordinator',
  unverifiable: 'status unavailable',
};

/** The sidebar's light for it (AgentStateDot): an empty ring for all that neither works, ended well or badly, nor waits on the user. */
export const WORK_LIGHT: Record<WorkState, string> = {
  working: 'working',
  done: 'done',
  failed: 'failed',
  waiting: 'waiting',
  idle: 'idle',
  stopped: 'idle',
  coordinator: 'idle',
  unverifiable: 'idle',
};

/** What stands at a row's end: the state, then the time. */
export const workStatus = (word: string, time: string | null | undefined): string => (time ? `${word} · ${time}` : word);
