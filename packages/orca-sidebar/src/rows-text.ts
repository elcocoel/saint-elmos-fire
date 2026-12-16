// The organized rows as plain text, one line a row: what a person would read down Orca's sidebar.
// For the CLI and the tests; it decides nothing.
import type { HostSectionRow } from '../lift/src/shared/sidebar-list/hosts/host-section-rows'

const pad = (n: number) => '  '.repeat(Math.max(0, n))

export function rowLine(row: HostSectionRow): string {
  switch (row.type) {
    case 'host-header':
      return `# ${row.label}`
    case 'header':
      return `${pad(row.projectGroupDepth ?? 0)}> ${row.label ?? row.key} (${row.count})`
    case 'item': {
      const w = row.worktree
      return `${pad(row.groupDepth + row.depth + 1)}- ${w.displayName || w.branch || w.path} [${w.id}]`
    }
    case 'folder-workspace':
      return `${pad(row.groupDepth + row.depth + 1)}+ ${row.folderWorkspace.name} [folder ${row.folderWorkspace.id}]`
    case 'imported-worktrees-card':
      return `  [hidden worktrees card ${row.key}]`
    case 'new-external-worktrees-inbox':
      return `  [new external worktrees ${row.repo.displayName}: ${row.inboxWorktrees.length}]`
    case 'pending-creation':
      return `  [creating ${row.creationId}]`
    case 'project-window-marker':
      return `${pad(row.projectGroupDepth ?? 0)}[${row.label} in window ${row.windowNumber}]`
  }
}

export function rowsText(rows: readonly HostSectionRow[]): string {
  return rows.map(rowLine).join('\n')
}
