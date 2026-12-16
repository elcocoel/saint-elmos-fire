// Fire's typed view of Orca's composer settings and request-scoped item detail.
type ComposerSettings = Readonly<{
  agents: readonly Readonly<{ id: string; enabled: boolean }>[];
  defaultAgent: string | null;
  permission: string | null;
  permissionChoice: string | null;
  permissionModes: readonly string[];
  model: string | null;
  effort: string | null;
  queueFollowUps: boolean;
}>;

export type { ComposerSettings };

type Choice =
  | { key: 'model' | 'effort'; agent: string; model: string; value: string }
  | { key: 'permission'; agent: string; value: string }
  | { key: 'defaultAgent'; agent: string; value: string | null }
  | { key: 'enabled'; agent: string; value: boolean }
  | { key: 'queueFollowUps'; value: boolean };

const route = '/api/orca/composer';

async function answer<T>(response: Response): Promise<T> {
  const body = await response.json().catch(() => null);
  if (!response.ok || !body) throw new Error(body?.error ?? 'Orca’s composer is unavailable.');
  return body as T;
}

export function readComposerSettings(worktree: string, agent?: string | null): Promise<ComposerSettings> {
  const query = new URLSearchParams({ worktree });
  if (agent) query.set('agent', agent);
  return fetch(`${route}?${query}`).then(answer<ComposerSettings>);
}

export function setComposerSetting(worktree: string, choice: Choice): Promise<ComposerSettings> {
  return fetch(route, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ worktree, ...choice }),
  }).then(answer<ComposerSettings>);
}

/** An item's full text: a message's words, a call's output or a diff's patch; `part: 'input'` reads a call's input. */
export function readComposerItem(sessionId: string, itemId: string, part?: 'input'): Promise<{ text: string; partial: boolean }> {
  const query = new URLSearchParams({ itemId });
  if (part) query.set('part', part);
  return fetch(`${route}/${encodeURIComponent(sessionId)}/item?${query}`).then(answer<{ text: string; partial: boolean }>);
}
