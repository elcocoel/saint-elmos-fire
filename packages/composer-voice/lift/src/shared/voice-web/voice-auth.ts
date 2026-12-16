export const VOICE_SESSION_ERROR =
  'Voice session expired. Sign in again to start voice.';

/**
 * A LIVE conversation lost its authority and could not renew it.
 *
 * Distinct from {@link VOICE_SESSION_ERROR}, which is about failing to START.
 * This names the thing the engine actually refused — the renewal — so a person
 * mid-conversation is told their sign-in lapsed, instead of watching turns fail
 * against a plane that "refused the read".
 */
export const VOICE_CREDENTIAL_LOST =
  'Voice session authentication expired and could not be renewed. Sign in again to continue.';

/**
 * Refusal codes that are a VERDICT about this credential — minting again gets
 * the same answer, so the loop stops. Everything else (an authority that did
 * not answer) is transient and the conversation keeps trying rather than ending
 * over a blip.
 */
const DEFINITIVE_CREDENTIAL_REFUSALS = new Set([
  'credential_rejected',
  'credential_subject_changed',
  'identity_unmapped',
  // Not an auth failure — see below. Still pointless to repeat.
  'credential_unrenewable',
]);

/**
 * The subset that means the PERSON lost authority and must act.
 *
 * `credential_unrenewable` is deliberately NOT here. It says this socket holds
 * no renewable verified identity — a proxy-authenticated lane, where auth is
 * injected server-side and was never this client's to refresh. Alarming there
 * would invent a sign-in problem on a session that is working perfectly; the
 * honest response is to stop offering renewals and carry on exactly as every
 * socket did before renewal existed.
 */
const AUTHENTICATION_LOSS_REFUSALS = new Set([
  'credential_rejected',
  'credential_subject_changed',
  'identity_unmapped',
]);

export function isDefinitiveCredentialRefusal(code: string): boolean {
  return DEFINITIVE_CREDENTIAL_REFUSALS.has(code);
}

export function isAuthenticationLoss(code: string): boolean {
  return AUTHENTICATION_LOSS_REFUSALS.has(code);
}

export async function requireVoiceToken(
  getToken: (options?: { skipCache?: boolean }) => Promise<string | null>,
): Promise<string> {
  try {
    const token = await getToken();
    if (token) return token;
  } catch {
    // Normalize provider detail into one actionable product error.
  }
  throw new Error(VOICE_SESSION_ERROR);
}
