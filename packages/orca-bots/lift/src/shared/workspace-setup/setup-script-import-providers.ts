// Lifted from: orca src/shared/workspace-setup/setup-script-import-providers.ts @ v1.4.310 (7c936cc5dd3f)
// Mode: verbatim
// Modifications: none
export const SETUP_SCRIPT_IMPORT_PROVIDERS = [
  'superset',
  'conductor',
  'codex',
  'cmux',
  'cursor',
  'copilot',
  'capy',
  'devcontainer',
  'package-manager'
] as const

export type SetupScriptImportProvider = (typeof SETUP_SCRIPT_IMPORT_PROVIDERS)[number]
