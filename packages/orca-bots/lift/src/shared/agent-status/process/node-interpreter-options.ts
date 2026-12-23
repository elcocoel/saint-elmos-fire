// Lifted from: orca src/shared/agent-status/process/node-interpreter-options.ts @ v1.4.315 (6aa3a2aeef65)
// Mode: verbatim
// Modifications: none
export const NODE_INTERPRETER_OPTIONS_WITH_VALUE: ReadonlySet<string> = new Set([
  '-r',
  '--require',
  '--import',
  '--loader',
  '--experimental-loader'
])
