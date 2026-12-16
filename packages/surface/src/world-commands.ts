// Fire (new): the engine's world commands from the page, by the same names. A button or a key that
// runs a name this page holds runs it here (actions.ts); a name the engine's own list has goes there (POST
// /api/commands, engine/fire_engine/world_routes.py), as the user's call. So a button or a key names the app's own
// command (chats.setOption, chats.stop, workspaces.set…) exactly as an agent does through chats_panes_act, and one list
// holds both. Never for an agent's call relayed to the page: the engine runs those itself (fire_engine/world_relay.py).
import { setFallback, type CapabilityAnswer } from './actions';

/** Sends the engine's names this page doesn't hold to the engine's list (once per page). The names come once, from
 *  the engine (`discover` with `names`); until they do, and for any other name, the page answers "not here" as before. */
export function installWorldCommands(fetcher: typeof fetch = (input, init) => fetch(input, init)): Promise<void> {
  let names = new Set<string>();
  setFallback({
    handles: (name) => names.has(name),
    run: async (request) => {
      const args = { ...(request.arguments ?? {}) } as Record<string, unknown>;
      const target = args.target;
      delete args.target;
      try {
        const response = await fetcher('/api/commands', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ operation: 'invoke', action: request.action, arguments: args, ...(target !== undefined ? { target } : {}) }),
        });
        const answer = await response.json().catch(() => null) as CapabilityAnswer | null;
        if (answer && typeof answer.ok === 'boolean') return { ...answer, code: answer.code ?? (answer.ok ? 'ok' : 'action_failed'), message: answer.message ?? '' };
        return { ok: false, code: 'engine_error', message: `The engine answered ${response.status}.` };
      } catch (error) {
        return { ok: false, code: 'engine_unreachable', message: error instanceof Error ? error.message : String(error) };
      }
    },
  });
  return fetcher('/api/commands', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ operation: 'discover', names: true }),
  }).then((response) => response.json()).then((answer: { result?: { names?: unknown } }) => {
    if (Array.isArray(answer?.result?.names)) names = new Set(answer.result.names.filter((n): n is string => typeof n === 'string'));
  }).catch(() => undefined); // no engine: the page's own commands only, as before
}
