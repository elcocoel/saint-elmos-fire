// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
import type { SurfaceActionCommand } from '../../contracts/contracts.generated';
import type { CapabilityAnswer } from '../workspace/execute';

export type SurfaceAction = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  run: (args: Record<string, unknown>) => Promise<CapabilityAnswer> | CapabilityAnswer;
};

/** Bindings to mounted controls, not an authority or a historical command queue. */
export function createSurfaceActions() {
  const scopes = new Map<string, Set<SurfaceAction>>();
  const key = (endpoint: string, conversation: string) => JSON.stringify([endpoint, conversation]);
  return {
    register(endpoint: string, conversation: string, action: SurfaceAction) {
      const scope = key(endpoint, conversation);
      const entries = scopes.get(scope) ?? new Set<SurfaceAction>();
      entries.add(action);
      scopes.set(scope, entries);
      return () => {
        entries.delete(action);
        if (!entries.size && scopes.get(scope) === entries) scopes.delete(scope);
      };
    },
    async execute(endpoint: string, command: SurfaceActionCommand): Promise<CapabilityAnswer> {
      const entries = scopes.get(key(endpoint, command.conversationId));
      if (!entries?.size) return { ok: false, code: 'surface_unavailable', message: 'The requested conversation has no mounted controls in this Surface.' };
      const request = command.request;
      if (request.operation === 'discover') return {
        ok: true, code: 'ok', message: '',
        result: { actions: [...entries].map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) },
      };
      if (request.operation !== 'invoke' || !request.action) return { ok: false, code: 'invalid_arguments', message: 'Expected discover or invoke with an action name.' };
      const matches = [...entries].filter(action => action.name === request.action);
      if (matches.length !== 1) return { ok: false, code: matches.length ? 'surface_ambiguous' : 'action_unavailable', message: 'The requested action does not identify one mounted control. Discover current actions.' };
      return matches[0].run(request.arguments ?? {});
    },
  };
}

export const surfaceActions = createSurfaceActions();
