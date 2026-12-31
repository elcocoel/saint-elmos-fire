// A file whose upload failed stays in its chat's message box, marked failed, with Retry and ×: nothing pasted is lost,
// and no send goes without it. The real intake, cache and chip; a fake fetch is the engine.
import assert from 'node:assert/strict';
import { register } from 'node:module';
import test, { beforeEach } from 'node:test';

import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import type { DraftAttachment } from '../src/ComposerAttachments.tsx';

// The composer module brings stylesheets; here they are empty modules.
register(
  'data:text/javascript,' +
    encodeURIComponent(
      "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
    ),
);
const { attachFiles } = await import('../src/ComposerAttachments.tsx');
const { NativeChatImageAttachmentPreview } = await import('../src/orca/components/native-chat/attachments/chips/NativeChatImageAttachmentPreview.tsx');
const {
  clearNativeChatPendingAttachmentsForTests,
  nativeChatImageRow,
  nativeChatPendingAttachmentSnapshot,
  onNativeChatSendHeld,
  removeNativeChatPendingAttachment,
  retryNativeChatPendingAttachment,
  waitForPending,
} = await import('../src/orca/components/native-chat/attachments/chips/native-chat-pending-attachment-cache.ts');

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
const CHAT = 'claude_a';
const PNG = new Blob(['pixels'], { type: 'image/png' });
const PASTED = { blob: PNG, name: 'orca-paste-1-x.png', preview: PNG, pasted: true };

let down = true;
let sentBytes: string[] = [];
(globalThis as Record<string, unknown>).fetch = async (url: string, init?: RequestInit) => {
  const step = String(url).split('/').at(-1)!;
  const body = JSON.parse(String(init?.body ?? '{}'));
  if (down && step === 'start') return new Response(JSON.stringify({ ok: false, error: 'Orca is not answering' }), { status: 422 });
  if (step === 'append') sentBytes.push(atob(body.contentBase64));
  return new Response(JSON.stringify({ ok: true, uploadId: 'u', path: `/store/${body.name ?? 'shot.png'}`, name: 'shot.png' }), { status: 200 });
};
const settled = () => new Promise((resolve) => setTimeout(resolve, 20));
beforeEach(() => { clearNativeChatPendingAttachmentsForTests(); down = true; sentBytes = []; });

test('a failed paste keeps its chip; Retry uploads the same picture; a send waits for either', async () => {
  const draft: DraftAttachment[] = [];
  const said: string[] = [];
  const held: string[] = [];
  const stop = onNativeChatSendHeld((_, reason) => held.push(reason));
  attachFiles(CHAT, [PASTED], (_, file) => draft.push(file), (text) => said.push(text));
  const pressed = waitForPending(CHAT, 1000); // a send pressed while it uploads
  await settled();
  assert.equal((await pressed).state, 'failed');
  assert.deepEqual(said, ["Couldn't attach the pasted image. Orca is not answering."]);
  const [chip] = nativeChatImageRow(draft, nativeChatPendingAttachmentSnapshot(CHAT)) as { id: string; failed?: boolean }[];
  assert.equal(chip?.failed, true, 'the chip is still there');
  assert.equal((await waitForPending(CHAT, 1000)).state, 'failed', 'a later send is held too');
  assert.deepEqual(held, ["A file didn't upload. Retry it or remove it to send."]);
  assert.equal((await waitForPending('claude_b', 1000)).state, 'settled', "other chats' sends go");

  retryNativeChatPendingAttachment(CHAT, chip!.id);
  assert.equal(nativeChatPendingAttachmentSnapshot(CHAT)[0]?.pending, true);
  await settled(); // it fails again: still there, still with Retry
  assert.equal(nativeChatPendingAttachmentSnapshot(CHAT)[0]?.failed, true);
  down = false;
  retryNativeChatPendingAttachment(CHAT, chip!.id);
  const sending = await waitForPending(CHAT, 1000);
  assert.equal(sending.state, 'settled');
  assert.equal(sending.settled.length, 1, 'the send takes the file');
  assert.deepEqual(sentBytes, ['pixels']);
  assert.equal(draft.length, 1);
  assert.equal(nativeChatPendingAttachmentSnapshot(CHAT).length, 0);
  stop();
});

test('× takes a failed chip away and the send goes; a chip attached after it keeps its place', async () => {
  attachFiles(CHAT, [PASTED], () => {}, () => {});
  await settled();
  down = false;
  const draft: DraftAttachment[] = [];
  attachFiles(CHAT, [{ blob: PNG, name: 'b.png', preview: null }], (_, file) => draft.push(file), () => {});
  await settled();
  const row = nativeChatImageRow(draft, nativeChatPendingAttachmentSnapshot(CHAT)) as { id?: string; path: string }[];
  assert.equal(row.length, 2);
  assert.equal(row[1]!.path, draft[0]!.path);
  assert.equal(removeNativeChatPendingAttachment(CHAT, row[0]!.id!), true);
  assert.equal((await waitForPending(CHAT, 1000)).state, 'settled');
  assert.equal(nativeChatPendingAttachmentSnapshot(CHAT).length, 0);
});

test('the failed chip says so, with Retry and the same ×', () => {
  const pressed: string[] = [];
  let view!: TestRenderer.ReactTestRenderer;
  act(() => {
    view = TestRenderer.create(<NativeChatImageAttachmentPreview attachment={{ id: 'a', path: '', name: PASTED.name, failed: true }}
      srcOf={() => null} onRemove={(id) => pressed.push(`remove ${id}`)} onRetry={(id) => pressed.push(`retry ${id}`)} />);
  });
  const words = JSON.stringify(view.toJSON());
  assert.ok(words.includes('Pasted image') && words.includes('Failed') && words.includes('fm-chip--unavailable'));
  const [retry, remove] = view.root.findAllByType('button');
  act(() => { retry!.props.onClick(); remove!.props.onClick(); });
  assert.equal(remove!.props['aria-label'], 'Remove attachment');
  assert.deepEqual(pressed, ['retry a', 'remove a']);
  act(() => view.unmount());
});

test('a stored file opens on a press, whatever kind it is; one still uploading does not', () => {
  const opened: string[] = [];
  const press = (attachment: { id: string; path: string; name: string; pending?: boolean }) => {
    let view!: TestRenderer.ReactTestRenderer;
    act(() => {
      view = TestRenderer.create(<NativeChatImageAttachmentPreview attachment={attachment} srcOf={() => null} onRemove={() => {}}
        onOpenText={(path) => opened.push(path)} />);
    });
    const chip = view.root.findAll((n) => n.props['data-text-preview'] === '' && typeof n.type === 'string')[0];
    if (chip) act(() => chip.props.onClick({ preventDefault() {} }));
    act(() => view.unmount());
  };
  press({ id: 'a', path: '/store/1/tide times.pdf', name: 'tide times.pdf' });
  press({ id: 'b', path: '/store/2/code.py', name: 'code.py' });
  press({ id: 'c', path: '', name: 'notes.md', pending: true });
  assert.deepEqual(opened, ['/store/1/tide times.pdf', '/store/2/code.py']);
});
