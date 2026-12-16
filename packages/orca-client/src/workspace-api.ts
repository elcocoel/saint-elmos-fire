import type { Fetch, SidebarPreferences } from './orca-tree';

export type WorkspaceField = 'name' | 'comment' | 'status' | 'pinned' | 'unread';

type SidebarCommand =
  | { action: 'activate'; workspace: string }
  | { action: 'workspace'; workspace: string; field: WorkspaceField; value: string | boolean }
  | { action: 'read'; workspace: string; read: boolean }
  | { action: 'project'; repo: string; name: string }
  | { action: 'reorder'; ordered: readonly string[] }
  | { action: 'preferences'; preferences: SidebarPreferences };

export async function workspaceCommand(command: SidebarCommand, fetcher: Fetch = fetch): Promise<{ chat?: string | null }> {
  const { action, ...fields } = command;
  const response = await fetcher(`/api/orca/sidebar/${action}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(command.action === 'preferences' ? command.preferences : fields),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new Error(body?.error || 'Orca could not apply the workspace change.');
  return body ?? {};
}
