// Lifted from: orca src/shared/agent-status/process/muse-headless-command.ts @ v1.4.310 (7c936cc5dd3f)
// Mode: verbatim
// Modifications: none
// Any exact exec token prevents the TUI: muse exec runs headlessly; flags before exec fail argument parsing.
// Match case-sensitively (EXEC can be a TUI prompt); a longer quoted prompt stays one token.
export function isMuseHeadlessOneShotCommand(tokens: readonly string[]): boolean {
  return tokens.slice(1).some((token) => token === 'exec')
}
