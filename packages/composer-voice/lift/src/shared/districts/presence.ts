/**
 * Presence — what a district may say about a fact, in the fact's own words.
 *
 * The elevator's envelope carries six statuses (`initializing · ready · updating ·
 * disconnected · denied · missing`) and a typed error. A district is a translation
 * layer, not a lossy one (design §9.4): every one of those distinctions survives the
 * crossing, and only a COMPONENT may collapse them — deliberately, and where a reader
 * can see it. The one collapse this file makes on purpose is vocabulary: `sourceVersion`,
 * `bindingEpoch`, `authority` and the address never cross. A component asks whether it
 * has a value and why not; it never asks which table the answer came from.
 *
 * Seven shapes, one per thing the authority can say, plus the two things the elevator
 * itself can say (a read is in flight; nothing has been asked yet):
 *
 *   value, current              ready
 *   value, current, refreshing  updating   — a read is in flight; the value stands
 *   value, stale + trouble      disconnected with a retained value
 *   nothing: loading            initializing, or not yet held at all
 *   nothing: absent             missing — the authority says there is no such thing
 *   nothing: forbidden          denied  — the authority says it is not yours
 *   nothing: unreachable        disconnected with no value to retain
 *
 * `updating` is kept as a flag on the value arms rather than folded into "current":
 * the authority made that distinction and a component may want to show it.
 */

export type Trouble = Readonly<{ code: string; message: string; retryable: boolean; at: number }>;

export type Presence<T> =
  | Readonly<{ have: 'value'; value: T; stale: false; refreshing: boolean }>
  | Readonly<{ have: 'value'; value: T; stale: true; refreshing: boolean; trouble: Trouble }>
  | Readonly<{ have: 'nothing'; why: 'loading' }>
  | Readonly<{ have: 'nothing'; why: 'absent'; trouble: Trouble | null }>
  | Readonly<{ have: 'nothing'; why: 'forbidden'; trouble: Trouble }>
  | Readonly<{ have: 'nothing'; why: 'unreachable'; trouble: Trouble }>;

/** The envelope fields presence is derived from — structurally, so this file imports no transport. */
export type EnvelopeLike<T> = Readonly<{
  value: T | null;
  status: 'initializing' | 'ready' | 'updating' | 'disconnected' | 'denied' | 'missing';
  error: Readonly<{ code: string; message: string; retryable: boolean; at: number }> | null;
}>;

/** One shared instance: an unheld fact is the same "loading" everywhere, by identity. */
export const LOADING: Presence<never> = Object.freeze({ have: 'nothing', why: 'loading' } as const);

const NO_TROUBLE: Trouble = Object.freeze({ code: 'unclassified', message: 'the authority did not say why', retryable: true, at: 0 });

function troubleOf(error: EnvelopeLike<unknown>['error']): Trouble {
  return error ? Object.freeze({ code: error.code, message: error.message, retryable: error.retryable, at: error.at }) : NO_TROUBLE;
}

/**
 * Translate an envelope into presence. `undefined` (not held) is `loading`: the
 * district that owns the fact is the one that asks for it, so "nobody has asked yet"
 * and "asked, not answered" are the same thing to a component.
 */
export function presenceOf<T>(envelope: EnvelopeLike<T> | undefined): Presence<T> {
  if (!envelope) return LOADING;
  switch (envelope.status) {
    case 'initializing':
      return LOADING;
    case 'ready':
      // A committed receipt that named no value leaves the value unknown until the
      // readback: nothing to show yet, and nothing wrong. That is loading, not absent.
      if (envelope.value === null) return LOADING;
      return { have: 'value', value: envelope.value, stale: false, refreshing: false };
    case 'updating':
      if (envelope.value === null) return LOADING;
      return { have: 'value', value: envelope.value, stale: false, refreshing: true };
    case 'disconnected':
      if (envelope.value !== null) {
        return { have: 'value', value: envelope.value, stale: true, refreshing: false, trouble: troubleOf(envelope.error) };
      }
      return { have: 'nothing', why: 'unreachable', trouble: troubleOf(envelope.error) };
    case 'denied':
      return { have: 'nothing', why: 'forbidden', trouble: troubleOf(envelope.error) };
    case 'missing':
      return { have: 'nothing', why: 'absent', trouble: envelope.error ? troubleOf(envelope.error) : null };
    default: {
      // Exhaustive: a seventh status would fail to compile here rather than collapse silently.
      const unreachable: never = envelope.status;
      throw new Error(`unknown envelope status ${String(unreachable)}`);
    }
  }
}

/** Translate the value inside a presence, keeping every other distinction as it was. */
export function mapPresence<T, U>(presence: Presence<T>, translate: (value: T) => U): Presence<U> {
  if (presence.have !== 'value') return presence;
  const value = translate(presence.value);
  return presence.stale
    ? { have: 'value', value, stale: true, refreshing: presence.refreshing, trouble: presence.trouble }
    : { have: 'value', value, stale: false, refreshing: presence.refreshing };
}

/** The value if present (current or stale), else `null`. A component's deliberate collapse. */
export function valueOf<T>(presence: Presence<T>): T | null {
  return presence.have === 'value' ? presence.value : null;
}

// ── commands ──────────────────────────────────────────────────────────────────────

/**
 * What a command hands back (design §9.6). Never a value: the value arrives through
 * the read path or not at all. `committed` is produced only by a receipt, so no
 * component can construct the one phase that means success.
 */
export type CommandState =
  | Readonly<{ phase: 'idle' }>
  | Readonly<{ phase: 'sending'; mutationId: string }>
  | Readonly<{ phase: 'committed'; at: number; mutationId: string }>
  | Readonly<{ phase: 'conflicted'; heldRevision: string | null; mutationId: string }>
  | Readonly<{ phase: 'refused'; trouble: Trouble; mutationId: string }>;

export const IDLE: CommandState = Object.freeze({ phase: 'idle' } as const);

/** The receipt shapes the elevator's `mutate` returns — structural, so no transport import. */
export type ReceiptLike =
  | Readonly<{ ok: true; sourceVersion: string | null; observedAt?: number }>
  | Readonly<{ ok: false; conflict: true; currentSourceVersion: string | null; message: string }>
  | Readonly<{ ok: false; conflict?: false; code: string; message: string; retryable: boolean }>;

export function commandStateOf(receipt: ReceiptLike, mutationId: string, now: number): CommandState {
  if (receipt.ok) return { phase: 'committed', at: receipt.observedAt ?? now, mutationId };
  if ('conflict' in receipt && receipt.conflict) return { phase: 'conflicted', heldRevision: receipt.currentSourceVersion, mutationId };
  return { phase: 'refused', trouble: { code: receipt.code, message: receipt.message, retryable: receipt.retryable, at: now }, mutationId };
}
