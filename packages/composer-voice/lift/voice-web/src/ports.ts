'use client';

/**
 * Door-injected wire construction (ADR-0109).
 *
 * The package talks to the platform (Web Audio, getUserMedia, storage,
 * BroadcastChannel) directly — exactly as the native Highlander package talks
 * to CoreAudio — because on this platform those ARE the family's substrate,
 * not door topology. What a door DOES own is its deployment topology: which
 * URL reaches an engine service from this origin. That, and only that, is
 * injected here. Ports perform mechanics; they may not own policy.
 *
 * Defaults encode the web family's same-origin proxy convention (`/api/*`,
 * served by each door's custom server), so a door that follows the family
 * convention configures nothing.
 */

export type VoiceWebWirePort = Readonly<{
  /** URL answering the capture (intake) config for a speech pipeline. */
  intakeConfigUrl: (query: URLSearchParams) => string;
}>;

export type VoiceWebPorts = Readonly<{
  wire: VoiceWebWirePort;
}>;

const DEFAULT_PORTS: VoiceWebPorts = Object.freeze({
  wire: Object.freeze({
    intakeConfigUrl: (query: URLSearchParams) => `/api/intake-config?${query.toString()}`,
  }),
});

let ports: VoiceWebPorts = DEFAULT_PORTS;

export function configureVoiceWebPorts(next: Partial<VoiceWebPorts>): void {
  ports = Object.freeze({ ...ports, ...next });
}

export function voiceWebPorts(): VoiceWebPorts {
  return ports;
}
