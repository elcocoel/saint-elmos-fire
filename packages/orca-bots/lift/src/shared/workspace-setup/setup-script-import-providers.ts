// Lifted from: orca src/shared/workspace-setup/setup-script-import-providers.ts @ v1.4.315 (6aa3a2aeef65)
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
