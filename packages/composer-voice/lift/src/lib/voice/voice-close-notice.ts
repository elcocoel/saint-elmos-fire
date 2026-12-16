// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
/**
 * What the door says when a voice socket closes on something other than a
 * clean stop.
 *
 * A close REASON is at most 123 bytes, so an engine refusal arrives as its
 * bounded code alone. `no_provider_credentials` is the turn binding's refusal
 * for a slot with no sign-in of its own (decisions/PROVIDER-SIGN-IN-BELONGS-TO-
 * THE-PERSON.md, run 2 C2b); on the socket it read
 * "Voice connection lost (1008): no_provider_credentials", which names neither
 * the cause nor the fix. It states the binding's own sentence instead — the
 * same words a typed turn's row shows. Every other close keeps its code and
 * reason visible as transport evidence, exactly as before.
 */
export const NOT_SIGNED_IN_HERE_SENTENCE =
  'This provider is not signed in on this installation. A sign-in made on another '
  + 'installation is not copied here; connect Claude or OpenAI in Settings to sign in on this one.';

const REFUSAL_SENTENCE: Readonly<Record<string, string>> = {
  no_provider_credentials: NOT_SIGNED_IN_HERE_SENTENCE,
};

export function voiceCloseNotice(code: number, reason?: string): string {
  const refusal = reason ? REFUSAL_SENTENCE[reason.trim()] : undefined;
  if (refusal) return refusal;
  return `Voice connection lost (${code})${reason ? `: ${reason}` : ''}`;
}
