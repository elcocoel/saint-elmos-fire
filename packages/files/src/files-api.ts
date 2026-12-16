// fire host file: the page's side of the engine's file routes (engine/fire_engine/
// file_links.py): a file's facts (GET …/files/stat), its bytes (GET …/files/raw, with ETag and Range), and the link
// actions on it (POST …/files/open: Finder, the default app, Orca). A read goes through the chat that names the file
// (a relative path from its folder); with no chat (sessionId '': a file another app shows outside a chat) through
// the door-neutral routes (GET /api/files/stat|raw?path=). The actions always need a chat.

export type FileKind = 'image' | 'pdf' | 'audio' | 'video' | 'markdown' | 'text' | 'binary';

export type FileFacts = Readonly<{
  path: string;
  name: string;
  /** Inside the chat's own workspace or the Orca workspace that holds it; null for a store file. */
  relativePath: string | null;
  inWorkspace: boolean;
  store: boolean;
  watch?: boolean;
  localWatch?: boolean;
  size: number;
  mtimeMs: number | null;
  /** Changes whenever the file does (size and mtime; a store file's snapshot). */
  version: string;
  kind: FileKind;
  mimeType: string;
  tooLarge: boolean;
}>;

/** Why a file can't be shown, in the engine's words, and whether it is simply gone. */
export type FileProblem = Readonly<{ error: string; missing: boolean; status: number }>;

const workspacePrefix = 'workspace~';
export const workspaceFileOwner = (workspace: string) => workspacePrefix + encodeURIComponent(workspace);
export function workspaceOfFileOwner(owner: string) {
  if (!owner.startsWith(workspacePrefix)) return null;
  try { return decodeURIComponent(owner.slice(workspacePrefix.length)) || null; }
  catch { return null; }
}

const workspaceBase = '/api/orca/workspace-file';
const chatBase = (sessionId: string) => `/api/chats/${encodeURIComponent(sessionId)}/files`;
/** Where a read goes: the chat's routes, or with no chat the door-neutral ones. */
const readBase = (sessionId: string) => (sessionId ? chatBase(sessionId) : '/api/files');
function readQuery(owner: string, path: string) {
  const workspace = workspaceOfFileOwner(owner);
  const query = new URLSearchParams({ path: workspace ? path.replace(/^\//, '') : path });
  if (workspace) query.set('workspace', workspace);
  return { base: workspace ? workspaceBase : readBase(owner), query };
}
/** What an action says with no chat to act through (no door-neutral open route yet). */
export const NO_CHAT_ACTION = 'Only a file opened from a chat can be opened outside the viewer for now.';

/** The engine's URL for a file's bytes; `version` makes a changed file a new URL (the browser's cache never serves an
 *  old one; the engine answers with no-cache anyway). `via`: the markdown file whose image this is, which names it
 *  (a rendered file shows its images even where the chat's words don't name them). */
export function fileRawUrl(sessionId: string, path: string, version?: string, via?: string): string {
  const { base, query } = readQuery(sessionId, path);
  if (version) query.set('v', version);
  if (via) query.set('via', via);
  return `${base}/raw?${query}`;
}

export function fileWatchUrl(sessionId: string, path: string, local = false): string {
  if (!local) {
    const { base, query } = readQuery(sessionId, path);
    return `${base}/watch?${query}`;
  }
  const query = new URLSearchParams({ path });
  if (sessionId) query.set('chat', sessionId);
  return `/api/files/watch?${query}`;
}

export async function statFile(sessionId: string, path: string, fetchImpl: typeof fetch = fetch): Promise<FileFacts | FileProblem> {
  const { base, query } = readQuery(sessionId, path);
  let reply: Response;
  try {
    reply = await fetchImpl(`${base}/stat?${query}`);
  } catch {
    return { error: 'Fire can’t reach its engine.', missing: false, status: 0 };
  }
  const body = (await reply.json().catch(() => ({}))) as Partial<FileFacts> & { ok?: boolean; error?: string };
  if (!reply.ok || !body.ok || typeof body.path !== 'string') {
    const error = body.error || `Couldn't read ${path}`;
    return { error, missing: reply.status === 404 && error.startsWith('File not found'), status: reply.status };
  }
  return body as FileFacts;
}

export function isFileProblem(value: FileFacts | FileProblem): value is FileProblem {
  return 'error' in value;
}

/** A text file's contents (UTF-8, as Orca's editor reads it). */
export async function readFileText(sessionId: string, path: string, version: string, fetchImpl: typeof fetch = fetch): Promise<string> {
  const reply = await fetchImpl(fileRawUrl(sessionId, path, version));
  if (!reply.ok) {
    const body = (await reply.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error || `Couldn't read ${path}`);
  }
  return new TextDecoder('utf-8').decode(await reply.arrayBuffer());
}

export type FileAction = 'reveal' | 'default' | 'orca';

/** One of Orca's actions on a file the chat names (Finder, the default app, Orca's editor at a line); null when it ran,
 *  else the engine's words. */
export async function fileAction(sessionId: string, path: string, how: FileAction, line?: number | null, fetchImpl: typeof fetch = fetch): Promise<string | null> {
  if (!sessionId) return NO_CHAT_ACTION;
  const workspace = workspaceOfFileOwner(sessionId);
  if (workspace && how === 'orca') return 'Open the workspace in Orca to use its editor.';
  try {
    const endpoint = workspace ? `${workspaceBase}/open?${new URLSearchParams({workspace})}` : `${chatBase(sessionId)}/open`;
    const reply = await fetchImpl(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: workspace ? path.replace(/^\//, '') : path, how, ...(line ? { line } : {}) }),
    });
    const body = (await reply.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    return reply.ok && body.ok ? null : body.error || `Couldn't open ${path}`;
  } catch {
    return 'Fire can’t reach its engine.';
  }
}
