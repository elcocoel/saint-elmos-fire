// Lifted from: orca src/shared/remote-runtime/pairing/mobile-pairing-relay-settings.ts @ v1.4.315 (6aa3a2aeef65)
// Mode: verbatim
// Modifications: none
export type MobilePairingRelaySettings = {
  /** Relay codes also offer a Wi‑Fi/Tailscale path, which opens the pairing listener to the network; false pairs over Relay only. */
  mobilePairingRelayLocalPath?: boolean
}
