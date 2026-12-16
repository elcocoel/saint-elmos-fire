// Lifted from: orca src/shared/remote-runtime/pairing/pairing-interface-settings.ts @ v1.4.309 (6c21a7f1b26f)
// Mode: verbatim
// Modifications: none
/** A discovered network adapter picked by the user, followed by name if its address changes. */
export type PairingInterfaceChoice = { name: string; address: string }

export type PairingInterfaceSettings = {
  /** Mobile pairing: adapter picked in the address picker, restored once discovery lists it again (by name after a renumber). */
  mobilePairingInterface?: PairingInterfaceChoice | null
  /** Share this computer: interface picked for "Another device", kept while it is briefly disconnected. */
  runtimePairingInterface?: PairingInterfaceChoice | null
}
