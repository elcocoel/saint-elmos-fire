// A draft keeps its files across a reload, as Orca's drafts keep their images. Each kept store file is
// asked about on the way back: one Orca still holds goes back into the draft; one it doesn't is Orca's dashed chip in
// its place (native-chat-image-reattach.ts @ ccd4592), which holds a send with Orca's reason until it is removed.
import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';

import React, { useState } from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import { readSavedDraft, useDraftKeeper, writeDraft, type KeptFile, type StoreFileCheck } from '../src/draft-keeper.ts';
import { createDraftStore, useSelectedDraft } from '../src/draft-store.ts';
import {
  clearNativeChatUnavailableAttachmentsForTests,
  nativeChatSendHoldReason,
  nativeChatUnavailableAttachments,
  removeNativeChatUnavailableAttachment,
  withUnavailableAttachments,
} from '../src/orca/components/native-chat/attachments/chips/native-chat-image-reattach.ts';
import {
  clearNativeChatPendingAttachmentsForTests,
  onNativeChatSendHeld,
  waitForPending,
} from '../src/orca/components/native-chat/attachments/chips/native-chat-pending-attachment-cache.ts';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

class MemoryStorage {
  private map = new Map<string, string>();
  getItem(key: string) { return this.map.has(key) ? this.map.get(key)! : null; }
  setItem(key: string, value: string) { this.map.set(key, String(value)); }
  removeItem(key: string) { this.map.delete(key); }
  clear() { this.map.clear(); }
}
const storage = new MemoryStorage();
(globalThis as { localStorage?: unknown }).localStorage = storage;
beforeEach(() => {
  storage.clear();
  clearNativeChatUnavailableAttachmentsForTests();
  clearNativeChatPendingAttachmentsForTests();
});

const STORE = '/Users/someone/Library/Application Support/orca/agent-session-attachments';
const RED: KeptFile = { path: `${STORE}/11111111-1111-4111-8111-111111111111/red.png`, name: 'red.png' };
const NOTES: KeptFile = { path: `${STORE}/22222222-2222-4222-8222-222222222222/notes.txt`, name: 'notes.txt' };
const GONE: KeptFile = { path: `${STORE}/33333333-3333-4333-8333-333333333333/orca-paste-1-x.png`, name: 'orca-paste-1-x.png' };
const BLUE: KeptFile = { path: `${STORE}/44444444-4444-4444-8444-444444444444/blue.png`, name: 'blue.png' };

type Draft = { value: string; attachments: KeptFile[]; pendingSubmission?: unknown };
const EMPTY: Draft = { value: '', attachments: [] };

/** A check that answers when told: `answer(path, there)`; every asked path is recorded. */
function deferredCheck() {
  const asked: string[] = [];
  const waiting = new Map<string, (there: boolean) => void>();
  const check: StoreFileCheck = (_chat, path) => {
    asked.push(path);
    return new Promise((resolve) => waiting.set(path, resolve));
  };
  const answer = async (answers: Record<string, boolean>) => {
    await act(async () => {
      for (const [path, there] of Object.entries(answers)) waiting.get(path)?.(there);
      await Promise.resolve();
    });
  };
  return { check, asked, answer };
}

/** One page load: a fake VM (drafts in memory per chat) with the keeper on it. */
function load(chatId: string | null, check: StoreFileCheck, initial: Record<string, Draft> = {}) {
  let api!: { set: (fn: (d: Draft) => Draft) => void; select: (c: string | null) => void; draft: () => Draft; draftOf: (c: string) => Draft };
  function Host() {
    const [chat, setChat] = useState(chatId);
    const [store] = useState(() => createDraftStore<Draft>(EMPTY, initial));
    const source = { drafts: store, draftScope: chat ?? '' };
    const selectedDraft = useSelectedDraft(source);
    const setSelectedDraft = (action: Draft | ((d: Draft) => Draft)) => {
      if (!chat) return;
      store.update((prev) => {
        const current = prev[chat] ?? EMPTY;
        const next = typeof action === 'function' ? action(current) : action;
        return next === current ? prev : { ...prev, [chat]: next };
      });
    };
    useDraftKeeper({ ...source, selectedOrcaChatId: chat, setSelectedDraft }, check);
    api = { set: (fn) => setSelectedDraft(fn), select: setChat, draft: () => selectedDraft, draftOf: (c) => store.selected(c) };
    return null;
  }
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => { renderer = TestRenderer.create(<Host />); });
  return {
    set: (fn: (d: Draft) => Draft) => act(() => api.set(fn)),
    select: (c: string | null) => act(() => api.select(c)),
    draft: () => api.draft(),
    draftOf: (c: string) => api.draftOf(c),
    unmount: () => act(() => renderer.unmount()),
  };
}

test('the draft’s files are kept with its words, and a draft of files alone is kept too', () => {
  const always: StoreFileCheck = async () => true;
  const page = load('claude_a', always);
  page.set((d) => ({ ...d, value: 'look', attachments: [RED, NOTES] }));
  assert.deepEqual(readSavedDraft('claude_a'), { value: 'look', attachments: [RED, NOTES] });
  page.set((d) => ({ ...d, value: '' }));
  assert.deepEqual(readSavedDraft('claude_a'), { value: '', attachments: [RED, NOTES] });
  page.set((d) => ({ ...d, attachments: [NOTES] })); // × on a chip
  assert.deepEqual(readSavedDraft('claude_a')?.attachments, [NOTES]);
  page.set((d) => ({ ...d, attachments: [] }));
  assert.equal(readSavedDraft('claude_a'), null);
  page.unmount();
  writeDraft('claude_b', '', [{ path: '', name: 'x' } as KeptFile, { name: 'no path' } as KeptFile]);
  assert.equal(readSavedDraft('claude_b'), null); // nothing a send could carry
});

test('after a reload the words and the files Orca still holds come back together; a gone one is Orca’s dashed chip in its place', async () => {
  writeDraft('claude_a', 'what colours', [RED, GONE, BLUE]);
  const { check, asked, answer } = deferredCheck();
  const page = load('claude_a', check);
  assert.deepEqual(asked, [RED.path, GONE.path, BLUE.path]);
  assert.deepEqual(page.draft(), EMPTY); // the words wait for the answer, so both arrive together
  assert.deepEqual(readSavedDraft('claude_a')?.attachments, [RED, GONE, BLUE]); // not erased meanwhile
  await answer({ [RED.path]: true, [GONE.path]: false, [BLUE.path]: true });
  assert.deepEqual(page.draft(), { value: 'what colours', attachments: [RED, BLUE] });
  const chips = nativeChatUnavailableAttachments('claude_a');
  assert.equal(chips.length, 1);
  assert.equal(chips[0]!.unavailableName, 'orca-paste-1-x.png');
  assert.equal(chips[0]!.before, BLUE.path); // between red and blue, where it was
  assert.deepEqual(withUnavailableAttachments(page.draft().attachments, chips).map((item) => item.name), ['red.png', 'orca-paste-1-x.png', 'blue.png']);
  assert.deepEqual(readSavedDraft('claude_a'), { value: 'what colours', attachments: [RED, BLUE] });
  page.unmount();
});

test('a restore never overwrites a composer with words or files, and never lands in another chat', async () => {
  writeDraft('claude_a', 'old', [RED]);
  const first = deferredCheck();
  const typed = load('claude_a', first.check, { claude_a: { value: 'typed already', attachments: [] } });
  assert.deepEqual(first.asked, []); // nothing to bring back into a composer in use
  assert.deepEqual(typed.draft(), { value: 'typed already', attachments: [] });
  typed.unmount();

  writeDraft('claude_a', 'for a', [RED]);
  const second = deferredCheck();
  const page = load('claude_a', second.check);
  page.select('opencode_b'); // the lane moves on before the answer
  await second.answer({ [RED.path]: true });
  assert.deepEqual(page.draftOf('opencode_b'), EMPTY);
  assert.deepEqual(page.draftOf('claude_a'), EMPTY);
  assert.deepEqual(readSavedDraft('claude_a'), { value: 'for a', attachments: [RED] }); // kept for when it's back
  page.select('claude_a');
  await second.answer({ [RED.path]: true });
  assert.deepEqual(page.draft(), { value: 'for a', attachments: [RED] });
  page.unmount();

  writeDraft('claude_c', 'later', [RED]);
  const third = deferredCheck();
  const busy = load('claude_c', third.check);
  busy.set((d) => ({ ...d, value: 'new words' })); // typed during the check: the composer is the reader's
  await third.answer({ [RED.path]: true });
  assert.deepEqual(busy.draft(), { value: 'new words', attachments: [] });
  assert.deepEqual(readSavedDraft('claude_c'), { value: 'new words', attachments: [] });
  assert.equal(nativeChatUnavailableAttachments('claude_c').length, 0);
  busy.unmount();
});

test('a send is held while a dashed chip is there, with Orca’s words; removing it lets the send go', async () => {
  writeDraft('claude_a', '', [GONE, NOTES]);
  const { check, answer } = deferredCheck();
  const page = load('claude_a', check);
  await answer({ [GONE.path]: false, [NOTES.path]: true });
  const heard: string[] = [];
  const stop = onNativeChatSendHeld((scope, reason) => heard.push(`${scope}: ${reason}`));
  assert.deepEqual(await waitForPending('claude_a', 1000), { state: 'failed', settled: [] });
  assert.deepEqual(heard, ["claude_a: An image couldn't be brought back. Remove it to send."]);
  assert.deepEqual(await waitForPending('opencode_b', 1000), { state: 'settled', settled: [] }); // other chats aren't held
  const [chip] = nativeChatUnavailableAttachments('claude_a');
  assert.equal(removeNativeChatUnavailableAttachment('claude_a', chip!.id), true);
  assert.deepEqual(await waitForPending('claude_a', 1000), { state: 'settled', settled: [] });
  assert.equal(heard.length, 1);
  stop();
  page.unmount();
});

test('Orca’s reasons: one image, several; and a gone file in the same words with "file"', async () => {
  const { addNativeChatUnavailableAttachments } = await import('../src/orca/components/native-chat/attachments/chips/native-chat-image-reattach.ts');
  addNativeChatUnavailableAttachments('one', [{ name: 'a.png', before: null }]);
  addNativeChatUnavailableAttachments('two', [{ name: 'a.png', before: null }, { name: 'b.jpg', before: null }]);
  addNativeChatUnavailableAttachments('file', [{ name: 'notes.txt', before: null }]);
  addNativeChatUnavailableAttachments('files', [{ name: 'a.png', before: null }, { name: 'notes.txt', before: null }]);
  assert.equal(nativeChatSendHoldReason('one'), "An image couldn't be brought back. Remove it to send.");
  assert.equal(nativeChatSendHoldReason('two'), "Some images couldn't be brought back. Remove them to send.");
  assert.equal(nativeChatSendHoldReason('file'), "A file couldn't be brought back. Remove it to send.");
  assert.equal(nativeChatSendHoldReason('files'), "Some files couldn't be brought back. Remove them to send.");
  assert.equal(nativeChatSendHoldReason('none'), null);
});
