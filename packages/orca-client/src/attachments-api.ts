// Fire host file: the engine's attachment routes as the page calls them
// (engine/fire_engine/attachment_routes.py). Orca owns the bytes; the engine passes them through.

/**
 * An image of a chat, read back through the engine: a file in Orca's attachment store, or a local image the
 * chat's history names (any other path is refused there). A plain URL, so the browser caches store images.
 */
export function chatImageUrl(sessionId: string, path: string): string {
  return `/api/chats/${encodeURIComponent(sessionId)}/image?path=${encodeURIComponent(path)}`;
}

/** A file's own bytes, as a chat's file view reads them (engine/fire_engine/file_links.py): a picture shown large, a file saved. */
export function chatFileUrl(sessionId: string, path: string): string {
  return `/api/chats/${encodeURIComponent(sessionId)}/files/raw?path=${encodeURIComponent(path)}`;
}

/** Saves a chat's file on the device the page is on (a phone's app asks where); null, or the engine's words for why not. */
export async function saveChatFile(sessionId: string, path: string, name: string, fetchImpl: typeof fetch = fetch): Promise<string | null> {
  try {
    const reply = await fetchImpl(`/api/chats/${encodeURIComponent(sessionId)}/files/stat?path=${encodeURIComponent(path)}`);
    const body = (await reply.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
    if (!reply.ok || !body?.ok) return body?.error || `Couldn't read ${path}`;
  } catch {
    return 'Fire isn’t answering';
  }
  const link = document.createElement('a');
  link.href = `${chatFileUrl(sessionId, path)}&save=1`;
  link.download = name;
  link.click();
  return null;
}

export type ChatVisualPage = { html: string; isolated?: boolean };

/** JSON only. A refusal or an older host leaves the plain title in place. */
export async function readChatVisual(sessionId: string, file: string, signal: AbortSignal): Promise<ChatVisualPage | null> {
  try {
    const url = `/api/chats/${encodeURIComponent(sessionId)}/visual?file=${encodeURIComponent(file)}`;
    const response = await fetch(url, { signal, redirect: 'error' });
    const page = response.ok ? await response.json() : null;
    return typeof page?.html === 'string' ? page : null;
  } catch {
    return null;
  }
}

/** The chat an Orca runtime door names (`<origin>/runtime-doors/<sessionId>`, useSwitchBoardVM's orcaChatEndpoint). */
export function chatIdOfEndpoint(endpoint: string | null | undefined): string | null {
  if (!endpoint) return null;
  const match = /\/runtime-doors\/([^/?#]+)/.exec(endpoint);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]!);
  } catch {
    return null;
  }
}

/**
 * A byte range of a text file in Orca's attachment store, read through the engine (A6; Orca's
 * `agentSessionAttachment.readTextChunk`): the reply is `{ok, size, snapshot, contentBase64, bytesRead, eof}`.
 */
export function chatAttachmentTextUrl(
  sessionId: string,
  request: { path: string; offset: number; length: number; expectedSnapshot?: string },
): string {
  const query = new URLSearchParams({ path: request.path, offset: String(request.offset), length: String(request.length) });
  if (request.expectedSnapshot) query.set('snapshot', request.expectedSnapshot);
  return `/api/chats/${encodeURIComponent(sessionId)}/attachment-text?${query}`;
}
