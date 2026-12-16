// Lifted from: orca src/shared/agent-session/requests/prompts/agent-session-approval-tool.ts @ v1.4.310 (7c936cc5dd3f)
// Mode: verbatim
// Modifications: none
/** The tool's own name when the provider gave one; otherwise the prompt's title as it read. */
export function approvalRecordTool(toolName: string | undefined, title: string): string {
  return toolName?.trim() || title
}
