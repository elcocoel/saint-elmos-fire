// Orca's web uploader through the engine's routes, and the pending cache (per chat, in attachment
// order, a removed chip's upload stopped, a send waiting for uploads). No DOM.
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  AGENT_SESSION_ATTACHMENT_CHUNK_BYTES,
  AGENT_SESSION_ATTACHMENT_MAX_BYTES,
  agentSessionPastedImageName,
  uploadAgentSessionAttachment,
} from '@elmo/orca-client/orca/web-agent-session-attachment-upload.ts';
import {
  addNativeChatPendingAttachment,
  clearNativeChatPendingAttachmentsForTests,
  failNativeChatPendingAttachment,
  hasPendingUploads,
  nativeChatImageRow,
  nativeChatPendingAttachmentSnapshot,
  removeNativeChatPendingAttachment,
  settleNativeChatPendingAttachment,
  waitForPending,
} from '../src/orca/components/native-chat/attachments/chips/native-chat-pending-attachment-cache.ts';
import { attachmentLabel, isImageDropPath } from '../src/orca/components/native-chat/attachments/chips/native-chat-image-attachment.ts';
import { nativeChatAttachFailedNotice, nativeChatTooManyAttachmentsNotice } from '../src/orca/components/native-chat/attachments/intake/native-chat-attachment-notices.ts';

const CHAT = 'codex_542c9df4_2a03_4681_957d_491bf043aa2b';

function fakeEngine(fail?: { step: string; error: string }) {
  const calls: { step: string; body: Record<string, unknown> }[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const step = String(url).split('/').at(-1)!;
    const body = JSON.parse(String(init?.body ?? '{}'));
    calls.push({ step, body });
    if (fail && fail.step === step) return new Response(JSON.stringify({ ok: false, error: fail.error }), { status: 422 });
    const reply: Record<string, unknown> =
      step === 'start' ? { ok: true, uploadId: 'u1' }
        : step === 'append' ? { ok: true, receivedBytes: 0 }
          : step === 'commit' ? { ok: true, path: '/store/u1/a.bin', name: 'a.bin', byteLength: 1 }
            : { ok: true, aborted: true };
    return new Response(JSON.stringify(reply), { status: 200 });
  }) as typeof fetch;
  return { calls, fetchImpl };
}

test('an upload streams 384 KiB slices in byte order through start, append, commit', async () => {
  const bytes = new Uint8Array(AGENT_SESSION_ATTACHMENT_CHUNK_BYTES + 7).map((_, i) => i % 251);
  const engine = fakeEngine();
  const stored = await uploadAgentSessionAttachment(CHAT, new Blob([bytes]), 'a.bin', { fetchImpl: engine.fetchImpl });
  assert.equal(stored.path, '/store/u1/a.bin');
  assert.deepEqual(engine.calls.map((c) => c.step), ['start', 'append', 'append', 'commit']);
  assert.deepEqual(engine.calls[0]!.body, { name: 'a.bin', byteLength: bytes.length });
  assert.deepEqual(engine.calls.slice(1, 3).map((c) => c.body.offset), [0, AGENT_SESSION_ATTACHMENT_CHUNK_BYTES]);
  const joined = Buffer.concat(engine.calls.slice(1, 3).map((c) => Buffer.from(String(c.body.contentBase64), 'base64')));
  assert.deepEqual(new Uint8Array(joined), bytes);
});

test('an empty file still gets its one append; a failure aborts; over 50 MB never starts', async () => {
  const engine = fakeEngine();
  await uploadAgentSessionAttachment(CHAT, new Blob([]), 'empty.txt', { fetchImpl: engine.fetchImpl });
  assert.deepEqual(engine.calls.map((c) => c.step), ['start', 'append', 'commit']);
  const failing = fakeEngine({ step: 'append', error: 'Attachment chunk offset is out of order' });
  await assert.rejects(uploadAgentSessionAttachment(CHAT, new Blob(['x']), 'a.txt', { fetchImpl: failing.fetchImpl }), /out of order/);
  assert.equal(failing.calls.at(-1)!.step, 'abort');
  const big = { size: AGENT_SESSION_ATTACHMENT_MAX_BYTES + 1 } as Blob;
  const none = fakeEngine();
  await assert.rejects(uploadAgentSessionAttachment(CHAT, big, 'big.mov', { fetchImpl: none.fetchImpl }), /'big.mov' is over the 50 MB chat attachment limit/);
  assert.equal(none.calls.length, 0);
});

test('a paste is named as Orca names it, and reads as "Pasted image"', () => {
  const name = agentSessionPastedImageName(1795019000000, 'abc');
  assert.equal(name, 'orca-paste-1795019000000-abc.png');
  assert.equal(attachmentLabel(name), 'Pasted image');
  assert.equal(attachmentLabel('/s/u/orca-paste-1-x.txt'), 'Pasted text');
  assert.equal(attachmentLabel('/s/u/notes.md'), 'notes.md');
  assert.ok(isImageDropPath('a/b/Shot.PNG') && !isImageDropPath('a.png/notes'));
});

test('pending chips keep attachment order with settled ones, per chat', () => {
  clearNativeChatPendingAttachmentsForTests();
  addNativeChatPendingAttachment(CHAT, { id: 'a', path: '', name: 'a.png' });
  addNativeChatPendingAttachment(CHAT, { id: 'b', path: '', name: 'b.png' });
  addNativeChatPendingAttachment('other', { id: 'c', path: '', name: 'c.png' });
  const draft: { path: string; name: string }[] = [];
  // b finishes first: it joins the draft, but a (attached before it) still shows ahead of it.
  assert.equal(settleNativeChatPendingAttachment(CHAT, 'b', '/s/b.png', (x) => draft.push(x)), true);
  assert.deepEqual(draft, [{ path: '/s/b.png', name: 'b.png' }]);
  const row = nativeChatImageRow(draft, nativeChatPendingAttachmentSnapshot(CHAT));
  assert.deepEqual(row.map((x) => ('id' in x ? x.id : x.path)), ['a', '/s/b.png']);
  assert.equal(hasPendingUploads(CHAT), true);
  assert.equal(nativeChatPendingAttachmentSnapshot('other').length, 1);
  settleNativeChatPendingAttachment(CHAT, 'a', '/s/a.png', (x) => draft.push(x));
  assert.equal(nativeChatPendingAttachmentSnapshot(CHAT).length, 0);
});

test('× stops a pending upload; a failure drops its chip; a send waits for uploads, bounded', async () => {
  clearNativeChatPendingAttachmentsForTests();
  const abort = new AbortController();
  addNativeChatPendingAttachment(CHAT, { id: 'a', path: '' }, abort);
  assert.equal(removeNativeChatPendingAttachment(CHAT, 'a'), true);
  assert.equal(abort.signal.aborted, true);
  assert.equal(settleNativeChatPendingAttachment(CHAT, 'a', '/s/a.png', () => assert.fail('a removed chip never settles')), false);

  addNativeChatPendingAttachment(CHAT, { id: 'b', path: '', name: 'b' });
  const waiting = waitForPending(CHAT, 1000);
  setTimeout(() => settleNativeChatPendingAttachment(CHAT, 'b', '/s/b.png', () => {}), 20);
  assert.deepEqual(await waiting, { state: 'settled', settled: [{ path: '/s/b.png', name: 'b' }] }, 'the waiting send gets the file stored meanwhile');
  addNativeChatPendingAttachment(CHAT, { id: 'c', path: '' });
  assert.equal((await waitForPending(CHAT, 30)).state, 'timeout');
  const failing = waitForPending(CHAT, 1000);
  setTimeout(() => failNativeChatPendingAttachment(CHAT, 'c'), 20);
  assert.equal((await failing).state, 'failed', 'an upload that fails during the wait means nothing is sent');
  assert.deepEqual(await waitForPending(CHAT, 30), { state: 'settled', settled: [] });
});

test('Orca’s intake words', () => {
  assert.equal(nativeChatAttachFailedNotice(['a.png'], 'Attachment is too large'), "Couldn't attach a.png. Attachment is too large.");
  assert.equal(nativeChatTooManyAttachmentsNotice(), 'Attach 256 or fewer files at a time.');
});
