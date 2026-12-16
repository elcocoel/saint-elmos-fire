/**
 * What runtime process this door last spoke to, per conversation.
 *
 * The engine mints one `incarnation` per process and stamps it on every voice
 * `state` frame; on connect it accepts `prior_incarnation` and, when the two
 * differ, writes ONE durable `notice.reported` ("Runtime restarted. Your
 * conversation is intact; the last response may have been interrupted.") that
 * the transcript renders in place. The server half cannot act on its own —
 * somebody has to remember what was witnessed and hand it back — and that
 * memory belongs here, beside the socket that observes it, not in a viewmodel.
 *
 * Bound, stated: this is process memory for the OPEN document. A reconnect
 * (the case the notice exists for — the runtime restarted underneath a live
 * page) carries the witness; a full page reload starts with no witness and
 * therefore claims nothing, which is the honest answer rather than a guess.
 * The server's event id is deterministic, so a repeated witness converges on
 * the same notice instead of writing a second one.
 */

const witnessed = new Map<string, string>();

/** Record the incarnation a conversation just saw. Blank is not a witness. */
export function rememberIncarnation(conversationId: string, incarnation: string): void {
  const key = conversationId?.trim();
  const value = incarnation?.trim();
  if (!key || !value) return;
  witnessed.set(key, value);
}

/** The incarnation this conversation last saw, or undefined if none yet. */
export function priorIncarnation(conversationId: string): string | undefined {
  const key = conversationId?.trim();
  if (!key) return undefined;
  return witnessed.get(key);
}

/** Drop a conversation's witness (tests, and an explicit fresh start). */
export function forgetIncarnation(conversationId: string): void {
  const key = conversationId?.trim();
  if (!key) return;
  witnessed.delete(key);
}
