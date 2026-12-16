// Lifted from: orca src/shared/agent-status/process/node-interpreter-options.ts @ v1.4.310 (7c936cc5dd3f)
// Mode: verbatim
// Modifications: none
export const NODE_INTERPRETER_OPTIONS_WITH_VALUE: ReadonlySet<string> = new Set([
  '-r',
  '--require',
  '--import',
  '--loader',
  '--experimental-loader'
])
