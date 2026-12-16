// Lifted from: orca src/shared/remote-runtime/pairing/pairing-offer-creator-capability.ts @ v1.4.309 (6c21a7f1b26f)
// Mode: verbatim
// Modifications: none
// Host takes `callerTerminalHandle` on pairing.createOffer; an older host refuses the unknown field.
export const PAIRING_OFFER_CREATOR_RUNTIME_CAPABILITY = 'pairing.offer-creator.v1' as const
