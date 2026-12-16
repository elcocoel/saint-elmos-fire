// Lifted from: orca src/shared/agent-usage/gemini-usage-settings.ts @ v1.4.310 (7c936cc5dd3f)
// Mode: verbatim
// Modifications: none
export type GeminiUsageSettings = {
  /** Extract OAuth credentials from the local Gemini CLI for rate-limit fetching. Off by default (explicit opt-in). */
  geminiCliOAuthEnabled: boolean
}
