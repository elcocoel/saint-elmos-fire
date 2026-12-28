// Ported from stablyai/orca @ ccd4592:
//   src/renderer/src/web/preload-api/web-agent-session-attachment-upload.ts (start, appends in byte order, commit;
//     any failure aborts; files read one 384 KiB slice at a time; the 50 MB words)
//   src/shared/agent-session/agent-session-attachments.ts (the limits, the appends, the pasted image's name)
//   src/renderer/src/lib/base64-bytes.ts (encodeBase64Bytes)
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes: Orca's web build sends each call over its paired socket, pinned to the
// server it started on. Here each call is a POST to this door's engine (engine/fire_engine/attachment_routes.py), which
// passes it straight to Orca's same four calls; the engine's process is the one server, so no pinning. `signal`
// lets a removed chip stop its upload (then the engine aborts it in Orca). An upload the line cut off (no answer, half an
// answer, an engine that restarted meanwhile) fails as `AttachmentLineError`, which the same file may be sent again for;
// a refusal is a plain Error, as before. A picture sent from the phone goes without the place it was taken (picture-place.ts).
import { withoutPlace } from '../picture-place';

/** Orca's limits (agent-session-attachments.ts). */
export const AGENT_SESSION_ATTACHMENT_MAX_BYTES = 50 * 1024 * 1024;
/** 384 KiB of bytes is 512 KiB of base64 on the wire, the same frame size file imports use. */
export const AGENT_SESSION_ATTACHMENT_CHUNK_BYTES = 384 * 1024;
export const AGENT_SESSION_ATTACHMENT_CHUNK_BASE64_CHARS = (AGENT_SESSION_ATTACHMENT_CHUNK_BYTES / 3) * 4;
const MAX_MEGABYTES = AGENT_SESSION_ATTACHMENT_MAX_BYTES / (1024 * 1024);

export type AgentSessionAttachmentUploadCommitResult = { path: string; name: string; byteLength: number };

/** `orca-paste-…png`, the name every pasted image gets, so it reads as "Pasted image". */
export function agentSessionPastedImageName(now: number, unique: string, extension: 'png' | 'jpg' | 'gif' | 'webp' = 'png'): string {
  return `orca-paste-${now}-${unique}.${extension}`;
}

/** `orca-paste-…txt`, the name a long text paste saved as a file gets, so it reads as "Pasted text". */
export function agentSessionPastedTextName(now: number, unique: string): string {
  return `orca-paste-${now}-${unique}.txt`;
}

/** The 50 MB words (Orca's uploader). */
export function overAttachmentLimitReason(name: string): string {
  return `'${name}' is over the ${MAX_MEGABYTES} MB chat attachment limit`;
}

/** Base64 of bytes, in pieces small enough for String.fromCharCode. */
export function encodeBase64Bytes(bytes: Uint8Array): string {
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) binary += String.fromCharCode(...bytes.subarray(i, i + step));
  return btoa(binary);
}

/** The line failed, not the file. `reached`: the engine had answered this upload before (else nothing got through). */
export class AttachmentLineError extends Error {
  constructor(message: string, readonly reached: boolean) { super(message); }
}
/** Orca's words, and this door's, for an upload it no longer holds: the engine or Orca started again, or it lay idle. */
const UPLOAD_FORGOTTEN = 'Attachment upload was not found';
/** Orca isn't there yet, or the door's own way to it. */
const AWAY = new Set([502, 503, 504]);

type AttachmentAppend = { offset: number; contentBase64: string };

// Reads one chunk at a time, so a large file is never held as base64 whole.
async function* browserFileAppends(file: Blob): AsyncGenerator<AttachmentAppend> {
  let offset = 0;
  do {
    const slice = file.slice(offset, offset + AGENT_SESSION_ATTACHMENT_CHUNK_BYTES);
    yield { offset, contentBase64: encodeBase64Bytes(new Uint8Array(await slice.arrayBuffer())) };
    offset += AGENT_SESSION_ATTACHMENT_CHUNK_BYTES;
  } while (offset < file.size);
}

export type AttachmentUploadOptions = { signal?: AbortSignal; fetchImpl?: typeof fetch };

async function callRoute<T>(sessionId: string, step: string, body: unknown, { signal, fetchImpl = fetch }: AttachmentUploadOptions): Promise<T> {
  const begun = step !== 'start';
  let response: Response;
  try {
    response = await fetchImpl(`/api/chats/${encodeURIComponent(sessionId)}/attachments/${step}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      ...(signal ? { signal } : {}),
    });
  } catch (error) {
    throw new AttachmentLineError(error instanceof Error ? error.message : String(error), begun);
  }
  const payload = (await response.json().catch(() => null)) as ({ ok?: boolean; error?: string } & T) | null;
  if (response.ok && payload && payload.ok !== false) return payload;
  const reason = payload?.error || `Upload ${step} failed (${response.status})`;
  if (response.ok && !payload || AWAY.has(response.status) || begun && reason === UPLOAD_FORGOTTEN) throw new AttachmentLineError(reason, true);
  throw new Error(reason);
}

/** One file into Orca's store through the engine: start, the appends in byte order, commit; a failure aborts. */
export async function uploadAgentSessionAttachment(
  sessionId: string,
  picked: Blob,
  name: string,
  options: AttachmentUploadOptions = {},
): Promise<AgentSessionAttachmentUploadCommitResult> {
  if (picked.size > AGENT_SESSION_ATTACHMENT_MAX_BYTES) throw new Error(overAttachmentLimitReason(name));
  const file = await withoutPlace(picked, name);
  const { uploadId } = await callRoute<{ uploadId: string }>(sessionId, 'start', { name, byteLength: file.size }, options);
  try {
    for await (const chunk of browserFileAppends(file)) {
      options.signal?.throwIfAborted();
      await callRoute(sessionId, 'append', { uploadId, ...chunk }, options);
    }
    return await callRoute<AgentSessionAttachmentUploadCommitResult>(sessionId, 'commit', { uploadId }, options);
  } catch (error) {
    // Abort without the signal: a removed chip still releases its slot in Orca.
    const aborted = callRoute(sessionId, 'abort', { uploadId }, { fetchImpl: options.fetchImpl }).catch(() => {});
    if (!(error instanceof AttachmentLineError)) await aborted; // on a lost line it could hang as long as the line does
    throw error;
  }
}

/** The browser's paste into a chat: the same store the desktop client uses, named as Orca names a paste. */
export async function saveClipboardImageAsAgentSessionAttachment(
  sessionId: string,
  png: Blob,
  options: AttachmentUploadOptions & { name?: string } = {},
): Promise<string> {
  const name = options.name ?? agentSessionPastedImageName(Date.now(), crypto.randomUUID());
  return (await uploadAgentSessionAttachment(sessionId, png, name, options)).path;
}
