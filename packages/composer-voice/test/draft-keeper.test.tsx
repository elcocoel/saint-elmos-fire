// A half-typed message was lost on reload (the VM keeps drafts in memory only; Fire keeps them in
// its workspace cache). These tests stand in for the VM with its three fields and check that the text comes back
// after a "reload" (a fresh mount), per chat, never into a composer that already has words or a send in flight,
// and that a sent message leaves no draft behind.
import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';

import React, { useState } from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import { DRAFT_LIMIT, DRAFT_SAVE_PAUSE_MS, readDraft, useDraftKeeper, wordsOnly, writeDraft } from '../src/draft-keeper.ts';
import { createDraftStore, useSelectedDraft } from '../src/draft-store.ts';

class MemoryStorage {
  private map = new Map<string, string>();
  getItem(key: string) { return this.map.has(key) ? this.map.get(key)! : null; }
  setItem(key: string, value: string) { this.map.set(key, String(value)); }
  removeItem(key: string) { this.map.delete(key); }
  clear() { this.map.clear(); }
}
const storage = new MemoryStorage();
(globalThis as { localStorage?: unknown }).localStorage = storage;
beforeEach(() => storage.clear());

type Draft = { value: string; attachments: never[]; pendingSubmission?: { value: string } };
const EMPTY: Draft = { value: '', attachments: [] };

type Page = {
  type: (value: string) => void;
  send: () => void;
  accept: () => void;
  select: (chatId: string | null) => void;
  value: () => string;
  unmount: () => void;
};

/** One page load: a fake VM (drafts in memory per chat, in the VM's store) with the keeper on it. */
function load(chatId: string | null, initial: Record<string, Draft> = {}): Page {
  let api!: Page;
  function Host() {
    const [chat, setChat] = useState(chatId);
    const [drafts] = useState(() => createDraftStore<Draft>(EMPTY, initial));
    const source = { drafts, draftScope: chat ?? '' };
    const selectedDraft = useSelectedDraft(source);
    const setSelectedDraft = (action: Draft | ((d: Draft) => Draft)) => {
      if (!chat) return;
      drafts.update((prev) => {
        const current = prev[chat] ?? EMPTY;
        const next = typeof action === 'function' ? action(current) : action;
        return next === current ? prev : { ...prev, [chat]: next };
      });
    };
    useDraftKeeper({ ...source, selectedOrcaChatId: chat, setSelectedDraft });
    api = {
      type: (value) => setSelectedDraft((d) => ({ ...d, value })),
      send: () => setSelectedDraft((d) => ({ ...d, value: '', pendingSubmission: { value: d.value } })),
      accept: () => setSelectedDraft((d) => ({ value: d.value, attachments: [] })),
      select: (next) => setChat(next),
      value: () => String(selectedDraft.value),
      unmount: () => {},
    };
    return null;
  }
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => { renderer = TestRenderer.create(<Host />); });
  return {
    type: (v) => act(() => api.type(v)),
    send: () => act(() => api.send()),
    accept: () => act(() => api.accept()),
    select: (c) => act(() => api.select(c)),
    value: () => api.value(),
    unmount: () => act(() => renderer.unmount()),
  };
}

test('a half-typed message comes back after a reload', () => {
  const first = load('claude_a');
  first.type('half a thought');
  first.unmount();
  const second = load('claude_a');
  assert.equal(second.value(), 'half a thought');
  second.unmount();
});

test('drafts are per chat, and switching chats gives each its own words back', () => {
  const page = load('claude_a');
  page.type('for a');
  page.select('opencode_b');
  assert.equal(page.value(), '');
  page.type('for b');
  page.unmount();
  const reload = load('opencode_b');
  assert.equal(reload.value(), 'for b');
  reload.select('claude_a');
  assert.equal(reload.value(), 'for a');
  reload.unmount();
});

test('a sent message leaves no draft; a send in flight is never brought back', () => {
  const page = load('claude_a');
  page.type('send me');
  page.send(); // the VM moves the words to pendingSubmission and empties the composer
  assert.equal(readDraft('claude_a'), null);
  page.unmount(); // reload mid-send
  const reload = load('claude_a');
  assert.equal(reload.value(), '');
  reload.unmount();
});

test('the restore never overwrites words already in the composer', () => {
  writeDraft('claude_a', 'old words');
  const page = load('claude_a', { claude_a: { value: 'typed already', attachments: [] } });
  assert.equal(page.value(), 'typed already');
  assert.equal(readDraft('claude_a'), 'typed already');
  page.unmount();
});

test('no chat selected keeps nothing; clearing the composer removes the draft', () => {
  const empty = load(null);
  empty.type('nowhere');
  assert.equal(storage.getItem('fire.drafts.v1'), null);
  empty.unmount();
  const page = load('claude_a');
  page.type('x');
  assert.equal(readDraft('claude_a'), 'x');
  page.type('');
  assert.equal(readDraft('claude_a'), null);
  page.unmount();
});

test(`only the newest ${DRAFT_LIMIT} drafts are kept`, () => {
  for (let i = 0; i < DRAFT_LIMIT + 5; i += 1) writeDraft(`chat_${i}`, `words ${i}`);
  const saved = JSON.parse(storage.getItem('fire.drafts.v1') ?? '{}');
  assert.equal(Object.keys(saved).length, DRAFT_LIMIT);
});

test('typing writes when it pauses, not on every key; a reload, another chat or a send writes at once (waste audit)', async () => {
  let writes = 0;
  const setItem = storage.setItem.bind(storage);
  storage.setItem = (k: string, v: string) => { writes++; setItem(k, v); };
  try {
    const page = load('claude_a');
    page.type('h');
    assert.equal(readDraft('claude_a'), 'h', 'a draft that starts is written at once');
    const before = writes;
    for (const words of ['he', 'hel', 'hell', 'hello']) page.type(words);
    assert.equal(writes, before, 'no write per key');
    assert.equal(readDraft('claude_a'), 'h');
    await new Promise((r) => setTimeout(r, DRAFT_SAVE_PAUSE_MS + 60));
    assert.equal(readDraft('claude_a'), 'hello', 'written once typing pauses');
    assert.equal(writes, before + 1);
    page.type('hello there');
    page.select('opencode_b');
    assert.equal(readDraft('claude_a'), 'hello there', 'another chat writes the pending words at once');
    page.select('claude_a');
    page.type('hello there, again');
    page.unmount();
    assert.equal(readDraft('claude_a'), 'hello there, again', 'a reload (unmount) writes them at once');
    const sent = load('claude_a');
    sent.type('hello there, again!');
    sent.send();
    assert.equal(readDraft('claude_a'), null, 'a send clears the kept draft at once');
    sent.unmount();
  } finally {
    storage.setItem = setItem;
  }
});

test('only a change of the words of a kept draft waits', () => {
  const files: never[] = [];
  assert.ok(wordsOnly({ chat: 'a', value: 'x', files }, 'a', 'xy', files));
  assert.ok(!wordsOnly(null, 'a', 'xy', files));
  assert.ok(!wordsOnly({ chat: 'a', value: '', files }, 'a', 'x', files), 'a draft starting');
  assert.ok(!wordsOnly({ chat: 'a', value: 'x', files }, 'a', '', files), 'a draft ending');
  assert.ok(!wordsOnly({ chat: 'a', value: 'x', files }, 'b', 'x', files), 'another chat');
  assert.ok(!wordsOnly({ chat: 'a', value: 'x', files }, 'a', 'x', []), 'its files changed');
});
