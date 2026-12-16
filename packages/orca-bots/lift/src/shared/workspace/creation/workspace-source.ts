// Lifted from: orca src/shared/workspace/creation/workspace-source.ts @ v1.4.310 (7c936cc5dd3f)
// Mode: verbatim
// Modifications: none
export const WORKSPACE_SOURCE_VALUES = [
  'command_palette',
  'sidebar',
  'shortcut',
  'drag_drop',
  'onboarding',
  'terminal_context_menu',
  'unknown'
] as const

export type WorkspaceSource = (typeof WORKSPACE_SOURCE_VALUES)[number]
