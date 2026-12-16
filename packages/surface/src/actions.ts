// Lifted from: Saint Elmo Systems
// Mode: adapted
// Modifications:
//   1. One page is one door, so the registry has one scope: Fire keyed it by (endpoint, conversation) because the
//      admitted conversation was the authority; here the engine's relay addresses the door's page
//      (engine/fire_engine/surface.py), so register/execute take no endpoint or conversation.
//   2. CapabilityAnswer and the command type are defined here (Fire kept them in its generated
//      contracts), with the same fields and codes.
//   3. execute catches a thrown action (Fire's actions caught their own) so a page error still answers the agent.
//   4. (the window as data) The registry is the window's one list of commands: the agents' relay, the frame's
//      buttons and the keys all run through it. A call says where it came from (`origin`: 'agent' from the relay, which
//      sets it itself, 'page' for a button or a key, commands.ts's runCommand); a command marked `userOnly` (turning on
//      the microphone) runs for the page and is refused to an agent, with the command's own reason.
//   5. A door may give its agents a brief, its own words on how to serve in it (setBrief): discover
//      carries it beside the actions, and the window tool hands it to every agent app (engine/fire_engine/window_mcp.py).

export type CapabilityAnswer = {
  ok: boolean;
  code: string;
  message: string;
  result?: unknown;
};

export type SurfaceRequest = {
  operation: 'discover' | 'invoke' | string;
  action?: string;
  arguments?: Record<string, unknown> | null;
  /** Who asked: the relay's calls are always 'agent'; a button or a key in the page is 'page'. */
  origin?: 'agent' | 'page';
  /** A key's own call (keys.ts): the key and where it was pressed. Never from the relay. */
  key?: { event: KeyboardEvent; target: Element | null };
};

/** What a command knows about its call: who asked, and for a key, the key and where it was pressed. */
export type CallContext = { origin: 'agent' | 'page'; key?: { event: KeyboardEvent; target: Element | null } };

export type SurfaceAction = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  run: (args: Record<string, unknown>, context?: CallContext) => Promise<CapabilityAnswer> | CapabilityAnswer;
  /** Only the user runs it (a key, a button): an agent is refused with this reason. */
  userOnly?: string;
};

/** Where a page's own call goes for a name no part of the page holds (world-commands.ts: the engine's list). Only the
 *  names it `handles`: any other answers "not here" at once, as before, so a key whose command isn't mounted now still
 *  falls through to the next row. */
export type Fallback = { handles: (name: string) => boolean; run: (request: SurfaceRequest) => Promise<CapabilityAnswer> };
let fallback: Fallback | null = null;
let brief: (() => string) | null = null;
/** The door's brief for its agents, read at each discover; returns its removal. */
export function setBrief(next: (() => string) | null): () => void {
  brief = next;
  return () => { if (brief === next) brief = null; };
}
const briefNow = (): string => { try { return brief?.().trim() ?? ''; } catch { return ''; } };
export function setFallback(next: Fallback | null): void { fallback = next; }
/** True when this page sends `name` (a name it doesn't hold) to the engine's list. */
export function hasFallback(name: string): boolean { return fallback !== null && fallback.handles(name); }

/** Bindings to mounted controls, not an authority or a historical command queue. */
export function createSurfaceActions() {
  const entries = new Set<SurfaceAction>();
  /** As execute, but the answer comes as soon as the action gives it: at once when it decides at once (a key needs to
   *  know whether its command took it before the key goes on), a promise when it waits. */
  function executeNow(request: SurfaceRequest): CapabilityAnswer | Promise<CapabilityAnswer> {
    if (!entries.size) return { ok: false, code: 'surface_unavailable', message: 'This page has no mounted controls.' };
    if (request.operation === 'discover') {
      const words = briefNow();
      return {
        ok: true, code: 'ok', message: '',
        result: {
          actions: [...entries].map(({ name, description, inputSchema, userOnly }) => ({ name, description, inputSchema, ...(userOnly ? { userOnly: true } : {}) })),
          ...(words ? { brief: words } : {}),
        },
      };
    }
    if (request.operation !== 'invoke' || !request.action) return { ok: false, code: 'invalid_arguments', message: 'Expected discover or invoke with an action name.' };
    if (request.arguments != null && (typeof request.arguments !== 'object' || Array.isArray(request.arguments))) {
      return { ok: false, code: 'invalid_arguments', message: 'Action arguments must be an object.' };
    }
    const matches = [...entries].filter(action => action.name === request.action);
    if (!matches.length && fallback && request.origin === 'page' && fallback.handles(request.action)) return fallback.run(request);
    if (matches.length !== 1) return { ok: false, code: matches.length ? 'surface_ambiguous' : 'action_unavailable', message: 'The requested action does not identify one mounted control. Discover current actions.' };
    const origin = request.origin === 'page' ? 'page' : 'agent';
    if (matches[0].userOnly && origin !== 'page') return { ok: false, code: 'user_only', message: matches[0].userOnly };
    const failed = (error: unknown): CapabilityAnswer => ({ ok: false, code: 'action_failed', message: error instanceof Error ? error.message : String(error) });
    try {
      const answer = matches[0].run(request.arguments ?? {}, { origin, ...(origin === 'page' && request.key ? { key: request.key } : {}) });
      return answer instanceof Promise ? answer.catch(failed) : answer;
    } catch (error) {
      return failed(error);
    }
  }
  return {
    register(action: SurfaceAction) {
      entries.add(action);
      return () => {
        entries.delete(action);
      };
    },
    executeNow,
    async execute(request: SurfaceRequest): Promise<CapabilityAnswer> {
      return executeNow(request);
    },
  };
}

export const surfaceActions = createSurfaceActions();
