// Fire: Settings › Terminal's Manage sessions and Maximum running terminals, as Orca 1.4.309's desktop
// sections (ManageSessionsSection.tsx, TerminalLimitSetting.tsx), read and changed through Orca's RPC only.
//
// Orca's desktop lists its terminal daemon's sessions through window.api.pty.management, which Orca's RPC does not
// serve (its web client stubs it empty). Fire lists each workspace's terminals (terminal.list) and names them with
// Orca's own row format (manageSessionRows, lifted); Kill closes one (terminal.close), Kill all closes every listed
// workspace's terminals (terminal.closeAll), and Restart daemon is offered only when Orca says its daemon is severed
// (terminalDaemon.restartSevered), the one restart the RPC serves. The limit is terminalDaemon.limit / setLimit.
//
// The four changes are the user's own: registered userOnly, so a button press in the page runs them and an agent's
// call (or an agent pressing the button) is refused.
import { surfaceActions } from '@elmo/surface/actions';
import { action, fail, ok } from '@elmo/surface/command-kit';
import { manageSessionRows, type ListedTerminal, type ManageSessionRow } from '@elmo/orca-terminal/generated/terminal';

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export type { ManageSessionRow };
export type TerminalLimitStatus = {
  maxTerminals: number; systemPtyLimit: number | null; source: 'environment' | 'saved' | 'default';
  savedUnreadable?: boolean; editable: boolean; daemonNonce: string;
};
export type SeveredDaemon = { pid: number; linuxStartTicks: string; bootId: string; liveSessionCount: number | null };

export const SESSION_COMMANDS = {
  kill: 'terminal.sessions.kill',
  killAll: 'terminal.sessions.killAll',
  restartDaemon: 'terminal.sessions.restartDaemon',
  setLimit: 'terminal.limit.set',
} as const;

async function call(fetcher: Fetch, name: string, target: Record<string, string> | undefined, args: Record<string, unknown>) {
  const response = await fetcher('/api/commands', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ operation: 'invoke', action: name, ...(target ? { target } : {}), arguments: args }),
  });
  const answer = await response.json().catch(() => null) as { ok?: boolean; message?: string; result?: { view?: unknown } } | null;
  if (!response.ok || !answer?.ok) throw new Error(answer?.message || 'Unavailable');
  return answer.result?.view;
}

async function workspaces(fetcher: Fetch): Promise<string[]> {
  const response = await fetcher('/api/tree');
  const tree = await response.json().catch(() => null) as { projects?: { workspaces?: { id: string; unregistered?: boolean }[] }[] } | null;
  return (tree?.projects ?? []).flatMap((project) => project.workspaces ?? []).filter((row) => !row.unregistered).map((row) => row.id);
}

/** Every workspace's terminals, as Orca's Sessions table lists them. */
export async function readTerminalSessions(fetcher: Fetch = fetch): Promise<ManageSessionRow[]> {
  const lists = await Promise.all((await workspaces(fetcher)).map((id) =>
    call(fetcher, 'terminals.list', { home: 'orca', kind: 'workspace', id }, { includePreview: false })
      .then((view) => ((view as { terminals?: ListedTerminal[] } | undefined)?.terminals ?? []))));
  return manageSessionRows(lists.flat());
}

export async function readTerminalLimit(fetcher: Fetch = fetch): Promise<TerminalLimitStatus | null> {
  return (await call(fetcher, 'terminals.limit', undefined, {}) as TerminalLimitStatus | undefined) ?? null;
}

export async function readSeveredDaemon(fetcher: Fetch = fetch): Promise<SeveredDaemon | null> {
  const view = await call(fetcher, 'terminals.severedStatus', undefined, {}) as { severed?: SeveredDaemon | null } | undefined;
  return view?.severed ?? null;
}

/** The four changes, each the user's own. Returns the unregister. */
export function registerTerminalSessionCommands(fetcher: Fetch = fetch): () => void {
  const offs = [
    surfaceActions.register(action(SESSION_COMMANDS.kill,
      'Kill one terminal session (Settings › Terminal › Manage sessions). The user’s own.',
      { handle: { type: 'string' } }, ['handle'],
      async (args) => {
        if (typeof args.handle !== 'string' || !args.handle) return fail('invalid_arguments', 'Name the terminal.');
        await call(fetcher, 'terminals.close', { home: 'orca', kind: 'terminal', id: args.handle }, {});
        return ok({ said: 'Killed session.' });
      }, { userOnly: 'Only the user kills a terminal session.' })),
    surfaceActions.register(action(SESSION_COMMANDS.killAll,
      'Kill every terminal session (Manage sessions’ Kill all). The user’s own.', {}, [],
      async () => {
        const rows = await readTerminalSessions(fetcher);
        const ids = [...new Set(rows.map((row) => row.worktreeId))];
        await Promise.all(ids.map((id) => call(fetcher, 'terminals.closeAll', { home: 'orca', kind: 'workspace', id }, {})));
        return ok({ said: 'Terminal session shutdown requested.' });
      }, { userOnly: 'Only the user kills every terminal session.' })),
    surfaceActions.register(action(SESSION_COMMANDS.restartDaemon,
      'Restart Orca’s terminal service when it is severed (Manage sessions’ Restart daemon). The user’s own.', {}, [],
      async () => {
        const severed = await readSeveredDaemon(fetcher);
        if (!severed) return fail('unavailable', 'The terminal service is not severed.');
        const { pid, linuxStartTicks, bootId } = severed;
        const result = await call(fetcher, 'terminals.restartSevered', undefined, { pid, linuxStartTicks, bootId }) as { status?: string } | undefined;
        return result?.status === 'restarted' ? ok({ said: 'The terminal service restarted.' })
          : fail('action_failed', 'Couldn’t restart the terminal service.');
      }, { userOnly: 'Only the user restarts the terminal service.' })),
    surfaceActions.register(action(SESSION_COMMANDS.setLimit,
      'Set Maximum running terminals (Settings › Terminal). The user’s own.',
      { maxTerminals: { type: 'number' }, daemonNonce: { type: 'string' } }, ['maxTerminals', 'daemonNonce'],
      async (args) => {
        const status = await call(fetcher, 'terminals.setLimit', undefined, { maxTerminals: args.maxTerminals, daemonNonce: args.daemonNonce });
        if (!status) return fail('action_failed', 'Couldn’t confirm the terminal limit. Try again.');
        return ok({ said: 'The terminal limit is saved.', status });
      }, { userOnly: 'Only the user changes the terminal limit.' })),
  ];
  return () => { for (const off of offs) off(); };
}
