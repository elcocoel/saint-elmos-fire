// Lifted from: orca src/shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release.ts @ v1.4.310 (7c936cc5dd3f)
// Mode: verbatim
// Modifications: none
// Release gate for in-chat agent switching. Off hides every switch surface and the host refuses switches.
const PROVIDER_SWITCH_RELEASED = true

export function isAgentSessionProviderSwitchReleased(): boolean {
  return PROVIDER_SWITCH_RELEASED
}
