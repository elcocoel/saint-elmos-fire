// Fire (new): the small kit every command is made with: action() (Fire's schema check: no unknown
// argument, every required one present; `userOnly` keeps a command the user's own) and the answers ok() and fail().
// Apart from door-actions.ts so a button's own module can declare its command without the door's whole kit.
import type { CallContext, CapabilityAnswer, SurfaceAction } from './actions';

export type Prop = { type: string | string[]; items?: { type: string }; enum?: string[]; description?: string };

export const ok = (result: unknown): CapabilityAnswer => ({ ok: true, code: 'ok', message: '', result });
export const fail = (code: string, message: string, result?: unknown): CapabilityAnswer => ({ ok: false, code, message, ...(result === undefined ? {} : { result }) });

/** An action with Fire's schema check: no unknown argument, every required one present. */
export function action(name: string, description: string, properties: Record<string, Prop>, required: string[],
  run: (args: Record<string, unknown>, context: CallContext) => Promise<CapabilityAnswer> | CapabilityAnswer,
  options: { userOnly?: string } = {}): SurfaceAction {
  return {
    name,
    description,
    inputSchema: { type: 'object', additionalProperties: false, properties, required },
    ...(options.userOnly ? { userOnly: options.userOnly } : {}),
    run(args, context = { origin: 'agent' }) {
      if (Object.keys(args).some((key) => !Object.hasOwn(properties, key)) || required.some((key) => args[key] === undefined)) {
        return fail('invalid_arguments', `Supply arguments matching the action schema: ${required.join(', ') || 'none required'}.`);
      }
      return run(args, context);
    },
  };
}
