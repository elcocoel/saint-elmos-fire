// The CLI update section's reads and its one write, as Orca 1.4.309 has them (agent-cli-updates.ts:
// checkAgentCliUpdatesOnOpen, runAgentCliUpdate; native-chat-cli-update.ts). The model popover asks the host about
// the agent it shows, with refreshModelList, each time it opens; Update asks the host to run that agent CLI's own
// updater on this computer. A run is the user's own: a window command an agent's press is refused at, with nothing
// sent (the catalog lists agentCliUpdate.run as the user's own; the engine refuses an agent's call to the route).
//
// Changes from Orca: Orca follows other windows' finished runs (agentCliUpdate.subscribe); Fire checks again when the
// popover opens and after its own run. The run's state lives here, per agent, as Orca's store keeps it per host.
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { surfaceActions } from '@elmo/surface/actions';
import { runCommand } from '@elmo/surface/commands';
import { action, fail, ok } from '@elmo/surface/command-kit';

/** Orca's agentCliUpdate.check answer (shared/agent-launch/installation/agent-cli-update.ts); typed in full by
 *  @elmo/orca-chat/generated/chat.js. */
export type CliCheckAnswer = Readonly<{ updates: readonly unknown[]; current?: readonly string[]; channelLags?: readonly unknown[] }>;

/** A run as Orca's store keeps it: under way, or failed with what the updater printed. A finished run is cleared. */
export type CliRun = Readonly<{ phase: 'running' | 'failed'; output?: string; command?: string }>;

/** What an agent is told when its press would update a CLI. */
export const CLI_UPDATE_USER_ONLY = "Only the user updates an agent's CLI: it runs that CLI's own updater on this computer.";

const RUN = 'agentCliUpdate.run';

async function engine<T>(response: Response): Promise<T> {
  const value = await response.json().catch(() => null) as (T & { ok?: unknown; error?: unknown }) | null;
  if (!response.ok || !value || typeof value !== 'object') {
    throw new Error(typeof value?.error === 'string' ? value.error : 'Orca did not answer.');
  }
  return value;
}

/** The host's answer for one agent; `refresh` asks Orca to fetch its model list first, as its popover does on open. */
export async function readCliUpdate(chat: string, agent: string, refresh = true): Promise<CliCheckAnswer> {
  const query = `cli-update?agent=${encodeURIComponent(agent)}${refresh ? '&refresh=true' : ''}`;
  return engine<CliCheckAnswer>(await fetch(`/api/chats/${encodeURIComponent(chat)}/${query}`));
}

type RunAnswer = { ok: true } | { ok: false; output: string; command?: string };

surfaceActions.register(action(RUN, "Update an agent's own CLI on this computer from a chat's model popover. The user's own.",
  { chat: { type: 'string' }, agent: { type: 'string' } }, ['chat', 'agent'],
  async (args) => {
    try {
      const response = await fetch(`/api/chats/${encodeURIComponent(String(args.chat))}/cli-update/run`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ agent: String(args.agent) }),
      });
      // Orca's own answer, a failed run included ({ok: false, output}), is the command's result.
      const value = await response.json().catch(() => null) as (RunAnswer & { error?: unknown }) | null;
      if (!response.ok || !value || typeof value.ok !== 'boolean') {
        return fail('not_sent', typeof value?.error === 'string' ? value.error : 'Orca did not answer.');
      }
      return ok(value);
    } catch (error) {
      return fail('not_sent', error instanceof Error ? error.message : String(error));
    }
  }, { userOnly: CLI_UPDATE_USER_ONLY }));

const runs = new Map<string, CliRun>();
const listeners = new Set<() => void>();
const setRun = (agent: string, run: CliRun | null) => {
  if (run) runs.set(agent, run);
  else runs.delete(agent);
  listeners.forEach((listener) => listener());
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

/** Runs the update through its window command; call it from the press itself, so an agent's press is known. A run
 *  already under way is not started again (agent-cli-updates.ts runAgentCliUpdate). Answers whether it landed. */
export async function runCliUpdate(chat: string, agent: string): Promise<boolean> {
  if (runs.get(agent)?.phase === 'running') return false;
  setRun(agent, { phase: 'running' });
  const answer = await runCommand(RUN, { chat, agent });
  const result = answer.ok ? answer.result as RunAnswer : { ok: false as const, output: answer.message };
  setRun(agent, result.ok ? null : { phase: 'failed', output: result.output, ...(result.command ? { command: result.command } : {}) });
  return result.ok;
}

/** The section's state for the agent the popover shows: the host's answer (null until it comes, or when the host
 *  could not answer), the run, and Update. */
export function useCliUpdate(chat: string | undefined, agent: string | undefined) {
  const [answer, setAnswer] = useState<{ agent: string; value: CliCheckAnswer } | null>(null);
  const [asked, setAsked] = useState(0);
  const run = useSyncExternalStore(subscribe, () => (agent ? runs.get(agent) ?? null : null));
  useEffect(() => {
    if (!chat || !agent) return;
    let live = true;
    readCliUpdate(chat, agent).then((value) => { if (live) setAnswer({ agent, value }); }, () => { if (live) setAnswer(null); });
    return () => { live = false; };
  }, [chat, agent, asked]);
  const start = useCallback(async () => {
    if (!chat || !agent) return false;
    const landed = await runCliUpdate(chat, agent);
    if (landed) setAsked((n) => n + 1); // once current, the section asks again
    return landed;
  }, [chat, agent]);
  return { answer: answer && answer.agent === agent ? answer.value : null, run, start };
}
