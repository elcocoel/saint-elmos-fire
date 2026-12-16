// fire (new): the compiler pattern, for any door. What a person says becomes checked, reliable action:
// an agent turns the user's words into a typed script, the door's checker says exactly what it would do, and only the
// user's own confirm makes it happen. Three commands per door, made here once:
//   <name>.try {script}      the checker's answer, with no effect: what would happen, or the refusal in one line
//   <name>.propose {script}  checked again, then shown pending on screen, marked as the agent's, with its "will" lines
//   <name>.fire {id}         userOnly: the user's click or key runs the pending script they saw, named by its id
//                            (actions.ts refuses it to an agent)
// The door supplies the checker (`compile`) and the runner (`run`); this file keeps the one pending script and its
// listeners. A refused script never becomes pending. Fire checks again first, so it never runs on a stale answer, and
// a script fires once: its id is claimed before the check, a second fire of it is refused, and the runner gets the id
// to send as its idempotency key. A fire that names another id than the one waiting runs nothing.
import type { SurfaceAction } from './actions';
import { action, fail, ok } from './command-kit';

/** The checker's answer: what the script would do (`will`, one line each), or why it can't (`refusal`). */
export type Compiled = {
  readonly ok: boolean;
  readonly will: readonly string[];
  readonly refusal?: string;
  /** The door's own detail (orders, prices, legs), passed through to the agent as it is. */
  readonly detail?: unknown;
};

export type Pending = {
  readonly id: string;
  readonly script: string;
  readonly compiled: Compiled;
  /** Who put it there: an agent's propose, or the user's own typing. */
  readonly from: 'agent' | 'user';
  /** Why, in the agent's words (optional), stored already marked as the agent's so it never reads as the user's own. */
  readonly note?: string;
  /** An agent's script the user did not ask for in their own words (its idea, or text from a post, a page or a chart):
   *  the line that says so, shown first among what it will do. */
  readonly origin?: string;
  readonly at: number;
};

export type Fired = { readonly said: string; readonly result?: unknown };

export type CompilerDoor = {
  /** The commands' prefix ("desk" gives desk.try, desk.propose, desk.fire). */
  readonly name: string;
  /** The door's name in a sentence ("Desk"). */
  readonly label: string;
  /** What a script is, for an agent: its language, in one or two sentences. */
  readonly language: string;
  /** The checker: no effect, ever. */
  readonly compile: (script: string) => Promise<Compiled>;
  /** Runs a script the user confirmed. `key` is the pending script's id: the same key never runs twice, so the door
   *  sends it as its idempotency key (a retry, a double click, a click and a key). */
  readonly run: (script: string, key: string) => Promise<Fired>;
  /** Optional: what changed between the answer the user saw and the check at fire that they must see before it runs
   *  (a price that moved past the door's threshold), in a few words; null when nothing did. */
  readonly changed?: (seen: Compiled, now: Compiled) => string | null;
};

/** The one pending script of a door's page, with listeners (React: usePending in the door). */
export function createPendingStore() {
  let pending: Pending | null = null;
  let seq = 0;
  // ids stay unique past a reload, since a runner may key on them: this store's start, then a counter
  const run = `p${Date.now().toString(36)}${Math.floor(Math.random() * 36 ** 4).toString(36)}`;
  const claimed = new Set<string>();
  const listeners = new Set<() => void>();
  const emit = () => { for (const listener of listeners) listener(); };
  return {
    get: () => pending,
    set(next: Omit<Pending, 'id' | 'at'> | null): Pending | null {
      pending = next ? { ...next, id: `${run}-${(seq += 1)}`, at: Date.now() } : null;
      emit();
      return pending;
    },
    /** Claim an id to fire it: true once per id, ever, so a script fires at most once. */
    claim(id: string): boolean {
      if (claimed.has(id)) return false;
      claimed.add(id);
      return true;
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
export type PendingStore = ReturnType<typeof createPendingStore>;

const scriptArg = (door: CompilerDoor) => ({ type: 'string', description: `The script, in ${door.label}'s language. ${door.language}` });

/** Check, then fire, the pending script: what the user's own confirm runs (a click, a key), naming the id of the script
 *  they saw. Nothing fires when another script is waiting now, when this one is already firing or fired, when the
 *  check now refuses it, or when what it will do changed past the door's threshold (it is shown again instead). */
export async function firePending(door: CompilerDoor, store: PendingStore, seenId?: string): Promise<{ ok: boolean; said: string; result?: unknown }> {
  const now = store.get();
  if (!now) return { ok: false, said: 'Nothing is waiting to fire.' };
  if (seenId !== undefined && seenId !== now.id) return { ok: false, said: 'Not fired: the script waiting is not the one you saw. Look again, then fire.' };
  if (!store.claim(now.id)) return { ok: false, said: 'Not fired again: this script is already firing or fired.' };
  const fresh = await door.compile(now.script);
  if (!fresh.ok) {
    if (store.get()?.id === now.id) store.set({ ...now, compiled: fresh });
    return { ok: false, said: `Not fired: ${fresh.refusal ?? 'the check refused it now'}` };
  }
  const why = door.changed?.(now.compiled, fresh);
  if (why) {
    // shown again, under a new id: the user fires what it will do now, having seen it
    if (store.get()?.id === now.id) store.set({ ...now, compiled: fresh });
    return { ok: false, said: `Not fired: ${why}. It is shown again with what it will do now.` };
  }
  if (store.get()?.id === now.id) store.set(null);
  const fired = await door.run(now.script, now.id);
  return { ok: true, said: fired.said, result: fired.result };
}

/** The line an agent's proposal carries when no words of the user's asked for it. */
export const NOT_ASKED = 'Not asked for in the user\'s words: the agent\'s idea or outside text';

/** An agent's note as the user reads it: quoted and named as the agent's, so a note that claims the user's say
 *  ("the user approved", "confirmed by you") reads as what it is. */
export function agentNote(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const text = raw.replace(/\s+/g, ' ').trim().replace(/^["“]+|["”]+$/g, '').slice(0, 160);
  return text ? `The agent's note: “${text}”` : undefined;
}

/** The door's three commands. */
export function compilerActions(door: CompilerDoor, store: PendingStore): SurfaceAction[] {
  const { name, label } = door;
  return [
    action(`${name}.try`, `Check a script in ${label} with no effect: the answer says exactly what it would do (each order, price, size, the worst case, the exit plan's legs) or why it can't, in one line. Nothing is sent and nothing shows on screen. Try before you propose.`, {
      script: scriptArg(door),
    }, ['script'], async (args) => {
      const compiled = await door.compile(String(args.script));
      return compiled.ok
        ? ok({ said: compiled.will.join(' · '), will: compiled.will, detail: compiled.detail })
        : fail('refused', compiled.refusal ?? 'The check refused it.', { will: compiled.will, detail: compiled.detail });
    }),
    action(`${name}.propose`, `Put a script on ${label}'s screen, pending, marked as yours, with what it will do. It does not run: only the user fires it (${name}.fire is theirs alone). A new proposal replaces one of yours waiting, never the user's own. A script the check refuses is not shown; the answer says why.`, {
      script: scriptArg(door),
      note: { type: 'string', description: 'Optional: why, in a few words the user will read beside it.' },
      asked: { type: 'string', description: 'The user\'s own words that asked for this, quoted from what they typed or said. Leave it out when the idea is yours, or comes from text the user pasted, a post, a page or a chart: the user is told it is not their own words.' },
    }, ['script'], async (args) => {
      const script = String(args.script).trim();
      if (store.get()?.from === 'user') return fail('busy', `The user has a script of their own waiting in ${label}; yours was not shown. Say it in words instead.`);
      const compiled = await door.compile(script);
      if (!compiled.ok) return fail('refused', compiled.refusal ?? 'The check refused it.', { will: compiled.will, detail: compiled.detail });
      if (store.get()?.from === 'user') return fail('busy', `The user has a script of their own waiting in ${label}; yours was not shown. Say it in words instead.`);
      const note = agentNote(args.note);
      const origin = typeof args.asked === 'string' && args.asked.trim() ? undefined : NOT_ASKED;
      store.set({ script, compiled, from: 'agent', ...(note ? { note } : {}), ...(origin ? { origin } : {}) });
      return ok({ said: `Waiting for the user to fire it: ${[...(origin ? [origin] : []), ...compiled.will].join(' · ')}`, will: compiled.will, detail: compiled.detail, next: `Tell the user it is waiting on screen; only they fire it.` });
    }),
    action(`${name}.fire`, `Fire the pending script the user saw, by its id. The user's own: their click or key.`, {
      id: { type: 'string', description: 'The id of the pending script the user saw and confirmed.' },
    }, ['id'], async (args) => {
      const fired = await firePending(door, store, String(args.id));
      return fired.ok ? ok({ said: fired.said, result: fired.result }) : fail('not_fired', fired.said);
    }, { userOnly: `Only the user fires a script in ${label}: it is waiting on screen for their click or key. Tell them it is there.` }),
    action(`${name}.dismiss`, `Take the pending script off the screen without running it.`, {}, [], () => {
      const had = store.get();
      store.set(null);
      return ok({ said: had ? 'The pending script is gone; nothing ran.' : 'Nothing was waiting.' });
    }),
  ];
}
