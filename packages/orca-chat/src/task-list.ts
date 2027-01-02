// A chat's to-do list above the message box, as Orca 1.4.309 docks it: the newest list the chat holds, gone once it is
// emptied or removed, and a finished one gone once a later turn starts.
// Orca's own code, lifted verbatim: src/shared/native-chat/input/task-lists/native-chat-task-list-state.ts
//   (nativeChatDockedTaskList), native-chat-task-list-frames.ts (Codex's and Antigravity's plan frames), native-chat-task-list.ts.
// Ported glue: the words of src/renderer/src/components/native-chat/tools/tasks/NativeChatTaskList.tsx (statusLabel,
//   taskProgressLabel, "Tasks"), in Orca's English.
// Fire's: which items those messages are made of. `tasks` is the form of the apps other than Orca
//   (engine/saint_elmo_kit/task_list.py), written as Orca's own update_steps call. And `finished`: the finished steps in
//   the order they were finished, which the engine reads from the list's earlier states (engine/fire_engine/task_lists.py).
import { translate as t } from '@/i18n/i18n'
import {
  nativeChatCompletedTaskCount,
  nativeChatTaskLabel,
  type NativeChatTask,
  type NativeChatTaskList
} from '../lift/src/shared/native-chat/input/task-lists/native-chat-task-list'
import { nativeChatDockedTaskList, nativeChatTaskListFromCall } from '../lift/src/shared/native-chat/input/task-lists/native-chat-task-list-state'
import {
  isTaskListProviderFrame,
  projectNativeChatTaskListFrame
} from '../lift/src/shared/native-chat/input/task-lists/native-chat-task-list-frames'
import type { NativeChatMessage } from '../lift/src/shared/native-chat/native-chat-types'

export { isTaskListProviderFrame, nativeChatCompletedTaskCount, nativeChatTaskLabel }
export type { NativeChatTask, NativeChatTaskList }
/** `finished`: the finished steps' words in the order they were finished, where that is not the app's own. */
export type DockedTaskList = NativeChatTaskList & { finished?: string[] }

type Body = { kind?: string; role?: string; name?: string; input?: unknown; state?: string; text?: string; providerFrame?: unknown; finished?: string[] }
type Item = { itemId: string; sequence: number; turnScope?: { turnItemId?: string }; body: Body }

/** One item as the message Orca reads its list or its turn from; null for every other item. */
function message({ itemId, body }: Item): NativeChatMessage | null {
  const base = { id: itemId, timestamp: null, source: 'hook' as const }
  if (body.kind === 'message') return body.role === 'user' ? ({ ...base, role: 'user', blocks: [] } as NativeChatMessage) : null
  if (isTaskListProviderFrame(body.providerFrame as Parameters<typeof isTaskListProviderFrame>[0])) {
    return projectNativeChatTaskListFrame({
      ...base,
      role: 'system',
      blocks: [{ type: 'text', text: body.text ?? '', providerFrame: body.providerFrame }]
    } as NativeChatMessage)
  }
  if (body.kind !== 'tool-call' && body.kind !== 'tasks') return null
  return {
    ...base,
    role: 'assistant',
    blocks: [{ type: 'tool-call', name: body.name ?? '', input: body.input, state: body.state ?? 'completed', callId: itemId }]
  } as NativeChatMessage
}

// An item's body keeps its identity until it changes: each is read once, however often the chat's items are.
const messages = new WeakMap<Body, NativeChatMessage | null>()

/** The chat's list as Orca docks it, of its items as Orca's journal holds them; null when there is none to show. */
export function dockedTaskList(items: readonly Readonly<Record<string, unknown>>[]): DockedTaskList | null {
  const rows: { item: Item; message: NativeChatMessage }[] = []
  for (const raw of items) {
    const item = raw as unknown as Item & { agentId?: string }
    if (!item.body || item.agentId) continue // a helper's list is its own
    if (!messages.has(item.body)) messages.set(item.body, message(item))
    const said = messages.get(item.body)
    if (said) rows.push({ item, message: said })
  }
  rows.sort((a, b) => a.item.sequence - b.item.sequence)
  const openers = new Map<string, string>()
  const turnKeys = rows.map(({ item, message: { id, role } }) => {
    const turn = item.turnScope?.turnItemId
    if (!turn) return role === 'user' ? id : undefined
    if (role === 'user' && !openers.has(turn)) openers.set(turn, id)
    return openers.get(turn)
  })
  const list = nativeChatDockedTaskList(rows.map((row) => row.message), turnKeys)
  const finished = list && rows.findLast(({ item, message: { blocks } }) => item.body.finished
    && blocks.some((block) => block.type === 'tool-call' && nativeChatTaskListFromCall(block) === list))?.item.body.finished
  return finished ? { ...list, finished } : list
}

export function taskStatusLabel(task: NativeChatTask): string {
  if (task.status === 'completed') return t('components.native-chat.taskList.completed', 'Completed')
  if (task.status === 'in_progress') return t('components.native-chat.taskList.inProgress', 'In progress')
  if (task.status === 'skipped') return t('components.native-chat.taskList.skipped', 'Skipped')
  if (task.status === 'failed') return t('components.native-chat.taskList.failed', 'Failed')
  return t('components.native-chat.taskList.pending', 'Pending')
}

export function taskProgressLabel(completed: number, total: number): string {
  return t('components.native-chat.taskList.progress', '{{completed}} of {{count}} tasks completed', {
    completed, count: total, defaultValue_one: '{{completed}} of {{count}} task completed'
  })
}

export const taskListTitle = (): string => t('components.native-chat.taskList.title', 'Tasks')
