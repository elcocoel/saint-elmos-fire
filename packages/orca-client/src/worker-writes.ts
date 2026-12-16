// The worker chip's writes: a worker's Stop and Clear, Stop all, and a worker's Allow and Deny (Orca 1.4.309
// use-worker-dock-owner-actions.ts, NativeChatWorkerApprovals.tsx). Orca takes Stop, Clear and answers only from a
// person (worker-approval-access.ts isPersonCaller), never from its CLI, so an agent can't approve or stop workers for
// itself. Fire's window can be driven by an agent (surface controls, the relay), so each write is a window command that
// is the user's own: a press an agent makes runs inside asAgent and is refused here, in the command's words, and nothing
// is sent. The catalog lists the same names as the user's own (world/families/orchestration.json), and the engine
// refuses an agent's call to their routes (orca_requests.py access()).
import { surfaceActions } from '@elmo/surface/actions';
import { runCommand } from '@elmo/surface/commands';
import { action, fail, ok } from '@elmo/surface/command-kit';
import { chatAction } from './chat-requests';

/** What an agent is told when its press would stop, clear or answer a chat's workers. */
export const WORKER_WRITES_USER_ONLY = "Only the user stops, clears or answers a chat's workers: Orca takes these only from a person.";

const WRITES = {
  'workers.dockStop': ['worker-dock/stop', "Stop one of a chat's workers from its worker chip. The user's own."],
  'workers.dockClear': ['worker-dock/acknowledge', "Clear finished workers from a chat's worker chip. The user's own."],
  'workers.answerApproval': ['worker-approvals/answer', "Allow or deny what one of a chat's workers asked. The user's own."],
  'chats.stopAllTasks': ['tasks/stop-all', "Stop every subagent and background command of a chat. The user's own."],
} as const;

export type WorkerWrite = keyof typeof WRITES;

/** Clear sends Orca at most 1000 settlements a call, as Orca's own Clear all does. */
async function send(path: string, chat: string, body: Record<string, unknown>): Promise<unknown> {
  if (path !== 'worker-dock/acknowledge' || !Array.isArray(body.settlements)) return chatAction(chat, path, body);
  let value: unknown = {};
  for (let offset = 0; offset < body.settlements.length; offset += 1000) {
    value = await chatAction(chat, path, { ...body, settlements: body.settlements.slice(offset, offset + 1000) });
  }
  return value;
}

for (const [name, [path, words]] of Object.entries(WRITES)) {
  surfaceActions.register(action(name, words, { chat: { type: 'string' }, body: { type: 'object' } }, ['chat', 'body'],
    async (args) => {
      try {
        return ok(await send(path, String(args.chat), (args.body ?? {}) as Record<string, unknown>));
      } catch (error) {
        const code = (error as { code?: unknown } | null)?.code;
        return fail(typeof code === 'string' ? code : 'not_sent', error instanceof Error ? error.message : String(error));
      }
    }, { userOnly: WORKER_WRITES_USER_ONLY }));
}

/** Sends one of the chip's writes through its window command; answers the engine's value, or throws the refusal
 *  (Orca's, with its code, or the agent's, code user_only). Call it from the press itself, so an agent's press is known. */
export async function workerWrite<T = unknown>(name: WorkerWrite, chat: string, body: object): Promise<T> {
  const answer = await runCommand(name, { chat, body });
  if (!answer.ok) throw Object.assign(new Error(answer.message), { code: answer.code });
  return answer.result as T;
}
