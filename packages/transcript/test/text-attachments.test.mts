// Orca's transcript file buttons and text preview, without a DOM. Which `@path`s are store files,
// their names, the chunked reader through the engine's route, and Orca's text source (rows, seams, refusals).
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  chatTextAttachmentName,
  hasBinaryFileExtension,
  isCommittedChatAttachmentPath,
  withoutStoreAttachmentRefs,
  isCommittedChatAttachmentCandidate,
  nativeChatTextAttachmentParts,
  nativeChatTextAttachmentPaths,
} from '../src/orca/shared/native-chat-text-attachment-references.ts';
import { AttachmentTextSource, parseAttachmentTextChunk } from '../src/orca/shared/attachment-text/attachment-text-source.ts';
import { AttachmentTextViewport } from '../src/orca/shared/attachment-text/attachment-text-viewport.ts';
import {
  ATTACHMENT_HOST_UNAVAILABLE,
  ATTACHMENT_READ_FAILED,
  createChatAttachmentReader,
} from '../src/orca/components/native-chat/media/text/native-chat-text-attachment-read.ts';
import { chatAttachmentTextUrl } from '@elmo/orca-client/attachments-api.ts';

const STORE = '/Users/someone/Library/Application Support/orca/agent-session-attachments';
const UUID = '1f2f7ee5-5282-4153-8cda-babeec0885dd';
const NOTES = `${STORE}/${UUID}/a5-notes.txt`;
const PASTE = `${STORE}/${UUID}/orca-paste-1763500000000-0b1c.txt`;

test('the buttons: store text files an @path names, once each, in order; images, binaries and other paths are not', () => {
  const words = `Read these. @"${NOTES}" and @"${PASTE}" and again @"${NOTES}" @/tmp/elsewhere.txt @"${STORE}/${UUID}/shot.png" @"${STORE}/${UUID}/a.zip"`;
  assert.deepEqual(nativeChatTextAttachmentPaths(words), [NOTES, PASTE]);
  assert.equal(chatTextAttachmentName(NOTES), 'a5-notes.txt');
  assert.equal(chatTextAttachmentName(PASTE), 'Pasted text');
  assert.equal(isCommittedChatAttachmentCandidate(`${STORE}/${UUID}/.upload.part`), false);
  assert.equal(isCommittedChatAttachmentCandidate(`${STORE}/not-a-uuid/a.txt`), false);
  assert.equal(hasBinaryFileExtension('/x/icon.svg'), false, 'SVG opens as text');
  assert.equal(hasBinaryFileExtension('/x/.gitignore'), false);
  const parts = nativeChatTextAttachmentParts(`a @"${NOTES}" b`, true);
  assert.deepEqual(parts.map((p) => p.path ?? null), [null, NOTES, null], 'the @path stays in the words');
  assert.deepEqual(nativeChatTextAttachmentParts('plain', false), [{ text: 'plain' }]);
});

test('the shown words (no store paths as text): references out, spaces folded, other paths as written', () => {
  const photo = `${STORE}/${UUID}/IMG_2688.HEIC`;
  assert.equal(isCommittedChatAttachmentPath(photo), true, 'any stored file, a photo too');
  assert.equal(isCommittedChatAttachmentCandidate(photo), true);
  assert.equal(isCommittedChatAttachmentPath(`${STORE}/${UUID}/a.pdf`), true);
  assert.equal(isCommittedChatAttachmentCandidate(`${STORE}/${UUID}/a.pdf`), false, "Orca's own filter skips binaries");
  assert.equal(withoutStoreAttachmentRefs(`Look at these. @"${photo}" @"${NOTES}"`), 'Look at these.');
  assert.equal(withoutStoreAttachmentRefs(`see @"${NOTES}" and this`), 'see and this');
  assert.equal(withoutStoreAttachmentRefs(`first\n@"${NOTES}"\nsecond`), 'first\n\nsecond');
  assert.equal(withoutStoreAttachmentRefs(`@"${photo}"`), '');
  assert.equal(withoutStoreAttachmentRefs('keep @/tmp/elsewhere.txt as written  '), 'keep @/tmp/elsewhere.txt as written  ');
});

test('the reader: chunks through the engine route for the chat, with the snapshot once known', async () => {
  assert.equal(
    chatAttachmentTextUrl('codex_1', { path: NOTES, offset: 0, length: 10, expectedSnapshot: 'ab' }),
    `/api/chats/codex_1/attachment-text?path=${encodeURIComponent(NOTES).replace(/%20/g, '+')}&offset=0&length=10&snapshot=ab`,
  );
  const urls: string[] = [];
  const reply = { ok: true, size: 3, snapshot: 'a'.repeat(64), contentBase64: btoa('abc'), bytesRead: 3, eof: true };
  const read = createChatAttachmentReader('codex_1', undefined, (async (url: string) => {
    urls.push(url);
    return new Response(JSON.stringify(reply), { status: 200 });
  }) as typeof fetch);
  assert.deepEqual(await read({ path: NOTES, offset: 0, length: 3 }), reply);
  assert.ok(urls[0]!.startsWith('/api/chats/codex_1/attachment-text?'));
  const failing = createChatAttachmentReader('codex_1', undefined, (async () => new Response('{"ok":false}', { status: 404 })) as typeof fetch);
  await assert.rejects(failing({ path: NOTES, offset: 0, length: 3 }), { message: ATTACHMENT_READ_FAILED });
  await assert.rejects(createChatAttachmentReader(null)({ path: NOTES, offset: 0, length: 3 }), { message: ATTACHMENT_HOST_UNAVAILABLE });
});

/** A reader over bytes, as the engine's route answers (Orca's readTextChunk). */
function bytesReader(bytes: Uint8Array, snapshot = 'b'.repeat(64)) {
  const calls: { offset: number; length: number; expectedSnapshot?: string }[] = [];
  const read = async (request: { offset: number; length: number; expectedSnapshot?: string }) => {
    calls.push(request);
    const slice = bytes.subarray(request.offset, request.offset + request.length);
    return {
      size: bytes.length,
      snapshot,
      contentBase64: btoa(Array.from(slice, (b) => String.fromCharCode(b)).join('')),
      bytesRead: slice.length,
      eof: request.offset + slice.length === bytes.length,
    };
  };
  return { read, calls };
}

test('the text source: rows of a file, CRLF folded, a long line cut at 256 columns, the snapshot held', async () => {
  const text = `first line\r\nsecond\n${'x'.repeat(300)}\nlast`;
  const { read, calls } = bytesReader(new TextEncoder().encode(text));
  const source = new AttachmentTextSource(NOTES, read);
  const rows = await source.block(0);
  assert.deepEqual(rows, ['first line\n', 'second\n', 'x'.repeat(256), `${'x'.repeat(44)}\n`, 'last']);
  assert.equal(source.size, text.length);
  await source.block(0); // cached
  const again = new AttachmentTextSource(NOTES, read);
  await again.chunk(0, 4);
  await again.chunk(4, 4);
  assert.equal(calls.at(-1)!.expectedSnapshot, 'b'.repeat(64), 'later reads expect the first snapshot');
  assert.equal(await again.copyText(), text);
});

test('the text source: a file that is not text is refused in Orca\'s words; a changed reply too', async () => {
  const binary = bytesReader(new Uint8Array([104, 105, 0, 1, 2]));
  await assert.rejects(new AttachmentTextSource(NOTES, binary.read).block(0), {
    message: 'This file cannot be previewed as text. Save it to open it in another app.',
  });
  let n = 0;
  const changing = async (request: { offset: number; length: number }) => {
    n += 1;
    const bytes = new TextEncoder().encode('hello world');
    const slice = bytes.subarray(request.offset, request.offset + request.length);
    return { size: bytes.length, snapshot: (n === 1 ? 'c' : 'd').repeat(64), contentBase64: btoa(String.fromCharCode(...slice)), bytesRead: slice.length, eof: request.offset + slice.length === bytes.length };
  };
  const source = new AttachmentTextSource(NOTES, changing);
  await source.chunk(0, 5);
  await assert.rejects(source.chunk(5, 6), { message: 'Attachment changed or its reply was incomplete. Close it and try again.' });
  assert.equal(parseAttachmentTextChunk({ size: 1, snapshot: 'short', contentBase64: '', bytesRead: 0, eof: true }), null);
  await assert.rejects(new AttachmentTextSource(NOTES, async () => ({ ok: false })).chunk(0, 1), { message: 'Unreadable attachment reply. Try again.' });
});

test('the viewport: a long file is read a window at a time, from the top and from the tail', async () => {
  const lines = Array.from({ length: 4000 }, (_, i) => `line ${i}`).join('\n');
  const { read, calls } = bytesReader(new TextEncoder().encode(lines));
  const source = new AttachmentTextSource(NOTES, read);
  await source.chunk(0, 1);
  assert.ok(source.blockCount > 1);
  const published: unknown[] = [];
  const view = new AttachmentTextViewport(source, 20, 400);
  source.requestViewport(view.window(0), (error) => published.push(error));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(published.length, 1);
  const top = new AttachmentTextViewport(source, 20, 400, 1).rows(0);
  assert.equal(top[0]!.text, 'line 0\n');
  const readsSoFar = calls.length;
  const tailView = new AttachmentTextViewport(source, 20, 400, 1);
  source.requestViewport(tailView.window(tailView.total), () => {});
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(calls.length > readsSoFar, 'the tail is read when scrolled to');
  assert.ok(calls.every((c) => c.length <= 256 * 1024), 'every read within Orca\'s 256 KiB');
  source.dispose();
  assert.equal(source.disposed, true);
});
