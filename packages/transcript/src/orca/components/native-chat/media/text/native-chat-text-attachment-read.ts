// Ported from stablyai/orca @ ccd4592:
//   src/renderer/src/components/native-chat/media/text/native-chat-text-attachment-read.ts
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   1. The chunks come from the engine's route for the chat (GET /api/chats/<id>/attachment-text, a pass-through of
//      Orca's agentSessionAttachment.readTextChunk) instead of Orca's runtime RPC; there is one host, so Orca's
//      environment pairing, revision and capability checks have nothing to check. Orca's words stay: a reader
//      with no chat says the host is unavailable; a failed read says it couldn't read it on its host.
//   2. The in-memory text reader (Orca's preview of a paste not yet stored) is kept as Orca has it.
import { chatAttachmentTextUrl } from '@elmo/orca-client/attachments-api';
import type { AttachmentTextRead } from '../../../../shared/attachment-text/attachment-text-source';

export const ATTACHMENT_HOST_UNAVAILABLE = 'The attachment host is unavailable. Reconnect and retry.';
export const ATTACHMENT_READ_FAILED =
  'Unable to read this attachment on its host. Reconnect and try again. The file may have been removed or changed.';

export function createChatAttachmentReader(
  sessionId: string | null,
  text?: string,
  fetchImpl: typeof fetch = (...args) => fetch(...args),
): AttachmentTextRead {
  if (text !== undefined) {
    const blob = new Blob([text]);
    return async ({ offset, length }) => {
      const bytes = new Uint8Array(await blob.slice(offset, offset + length).arrayBuffer());
      return {
        snapshot: '0'.repeat(64),
        size: blob.size,
        bytesRead: bytes.length,
        contentBase64: btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join('')),
        eof: offset + bytes.length === blob.size,
      };
    };
  }
  if (!sessionId) {
    return async () => {
      throw new Error(ATTACHMENT_HOST_UNAVAILABLE);
    };
  }
  return async (request, signal) => {
    signal?.throwIfAborted();
    try {
      const response = await fetchImpl(chatAttachmentTextUrl(sessionId, request), { signal });
      const body = (await response.json()) as { ok?: boolean } | null;
      if (!response.ok || !body?.ok) throw new Error(ATTACHMENT_READ_FAILED);
      return body;
    } catch {
      signal?.throwIfAborted();
      throw new Error(ATTACHMENT_READ_FAILED);
    }
  };
}
