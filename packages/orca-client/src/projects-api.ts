// Fire host file: a new chat in any folder. The
// engine's routes (engine/fire_engine/projects.py): the Mac's folder picker, Orca's Add project (repo.add, Git first;
// "Not a valid git repository" comes back as NotGitFolder so the page asks "Open as Folder"), Orca's Create new project
// (repo.create), and for another app the folder itself (its chat starts there). Each answers the workspace to start in.

import { answered } from './request-error.ts';

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export type ProjectWorkspace = Readonly<{
  worktreeId: string;
  name: string;
  path: string;
  /** project (the app added it to its projects), folder (Orca added it as a folder; another app only starts there) or
   *  existing (Orca had it). */
  added: string;
}>;

/** Orca said the folder isn't a Git repository: it can be opened as a folder instead (Orca's "Open as Folder"). */
export class NotGitFolder extends Error {
  constructor(message: string, readonly folder: string) {
    super(message);
  }
}

async function call(path: string, init: RequestInit | undefined, fetcher: Fetch): Promise<Record<string, unknown>> {
  const response = await fetcher(path, init);
  const parsed = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  const body = parsed && typeof parsed === 'object' ? parsed : {};
  if (response.status === 409 && body.notGit === true) {
    throw new NotGitFolder(String(body.error ?? ''), String(body.folder ?? ''));
  }
  if (!response.ok || body.ok === false) {
    if (body.cancelled === true) return body;
    throw new Error(typeof body.error === 'string' && body.error ? body.error : answered(response.status));
  }
  return body;
}

const post = (payload: Record<string, unknown>): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(payload),
});

const workspace = (body: Record<string, unknown>): ProjectWorkspace => ({
  worktreeId: String(body.worktreeId ?? ''),
  name: String(body.name ?? ''),
  path: String(body.path ?? ''),
  added: String(body.added ?? ''),
});

/** The Mac's own folder picker, opened by the engine; the chosen folder, or null when cancelled. */
export async function pickFolder(start: string | null | undefined, fetcher: Fetch = fetch): Promise<string | null> {
  const body = await call('/api/folders/pick', post(start ? { start } : {}), fetcher);
  return body.ok === true && typeof body.path === 'string' ? body.path : null;
}

/** Add the folder: Orca adds it as a project (`kind` "folder" after "Open as Folder"); another app (`app`) starts there. */
export async function addProject(
  request: { folder: string; kind?: 'git' | 'folder'; app?: string | null },
  fetcher: Fetch = fetch,
): Promise<ProjectWorkspace> {
  const payload: Record<string, unknown> = { folder: request.folder };
  if (request.kind) payload.kind = request.kind;
  if (request.app) payload.app = request.app;
  return workspace(await call('/api/projects/add', post(payload), fetcher));
}

/** Orca's "Create new project" (an empty folder made a project); for another app, the folder is made. */
export async function createProject(
  request: { name: string; parent?: string | null; app?: string | null },
  fetcher: Fetch = fetch,
): Promise<ProjectWorkspace> {
  const payload: Record<string, unknown> = { name: request.name };
  if (request.parent) payload.parent = request.parent;
  if (request.app) payload.app = request.app;
  return workspace(await call('/api/projects/create', post(payload), fetcher));
}

/** Where a new project goes by default (Orca's ~/orca/projects). */
export async function projectDefaults(fetcher: Fetch = fetch): Promise<{ parent: string }> {
  const body = await call('/api/projects/defaults', undefined, fetcher);
  return { parent: String(body.parent ?? '') };
}
