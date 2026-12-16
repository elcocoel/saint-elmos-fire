// Orca 1.4.309's chat history size and cleanup in Fire: the Settings › Agents row (OrcaChatHistorySetting.tsx) and the
// large-history notice's reads (chat-history-notice.ts, Orca's use-perf-notices.ts nextNotice). The page run with a
// scratch Orca is apps/fire/tests/e2e/test_chat_history.py.
import assert from 'node:assert/strict';
import test from 'node:test';

import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import { CHAT_HISTORY_TIMING, formatBytes, ORCA_CHAT_HISTORY_NOTICE_BYTES } from '@elmo/orca-chat/generated/chat.js';
import { localHostLabel } from '@elmo/ui/client-platform';
import { OrcaChatHistorySetting } from '@elmo/fire-floor/appearance/OrcaChatHistorySetting';
import { nextChatHistoryNotice, type ChatHistoryNoticeDeps } from '@elmo/fire-floor/notifications/chat-history-notice';

const GB = 1024 ** 3;
/** Past Orca's ten quiet minutes after launch (perf-notice-ledger.ts LAUNCH_QUIET_MS). */
const LATER = Date.now() + 11 * 60_000;
const PREVIEW = { previewId: '0f8fad5b-d9cb-469f-a165-70867728950e', chats: 40, bytes: 6 * GB, expiresAt: Number.MAX_SAFE_INTEGER };

function texts(node: TestRenderer.ReactTestInstance): string {
  return node.children.map(child => typeof child === 'string' ? child : texts(child)).join('');
}

function deps(over: Partial<ChatHistoryNoticeDeps> & { settings?: object; bytes?: number | null; preview?: typeof PREVIEW | null } = {}) {
  const reads: string[] = [];
  const value: ChatHistoryNoticeDeps = {
    readSettings: async () => { reads.push('settings'); return over.settings ?? { orcaChatHistoryNoticeEligible: true }; },
    readUsage: async () => { reads.push('usage'); return over.bytes === null ? null : { bytes: over.bytes ?? 6 * GB }; },
    readPreview: async () => { reads.push('preview'); return over.preview === undefined ? PREVIEW : over.preview; },
    show: () => {}, busy: () => false, focused: () => true, now: () => LATER,
    ...over,
  };
  return { value, reads };
}

const fresh = () => ({ checkedAt: Number.NEGATIVE_INFINITY, measuredAt: Number.NEGATIVE_INFINITY });

test("the notice measures nothing it can't show, in Orca's order", async () => {
  const now = LATER;
  // A new profile (not eligible), the switch on, the notice turned off: the settings only.
  for (const settings of [{}, { orcaChatHistoryNoticeEligible: true, deleteOrcaChatsWithWorkspace: true },
    { orcaChatHistoryNoticeEligible: true, perfNoticesOff: ['orca-chat-history'] }]) {
    const { value, reads } = deps({ settings });
    assert.equal(await nextChatHistoryNotice(value, now, () => false, fresh()), null);
    assert.deepEqual(reads, ['settings'], JSON.stringify(settings));
  }
  // Under the line, or no size: no preview.
  for (const bytes of [ORCA_CHAT_HISTORY_NOTICE_BYTES - 1, null]) {
    const { value, reads } = deps({ bytes });
    assert.equal(await nextChatHistoryNotice(value, now, () => false, fresh()), null);
    assert.deepEqual(reads, ['settings', 'usage']);
  }
  // Past it: Orca's preview, and the notice only when the old chats pass the line too.
  const past = deps();
  assert.deepEqual(await nextChatHistoryNotice(past.value, now, () => false, fresh()), { id: 'orca-chat-history', ...PREVIEW });
  assert.deepEqual(past.reads, ['settings', 'usage', 'preview']);
  const small = deps({ preview: { ...PREVIEW, bytes: ORCA_CHAT_HISTORY_NOTICE_BYTES - 1 } });
  assert.equal(await nextChatHistoryNotice(small.value, now, () => false, fresh()), null);
});

test("the notice keeps Orca's intervals and holds off when the user is busy", async () => {
  const now = LATER;
  // Checked within ten minutes: nothing is read.
  const recent = deps();
  assert.equal(await nextChatHistoryNotice(recent.value, now, () => false,
    { checkedAt: now - CHAT_HISTORY_TIMING.recheckMs + 1, measuredAt: Number.NEGATIVE_INFINITY }), null);
  assert.deepEqual(recent.reads, []);
  // Measured within a day: the size is read, the preview isn't.
  const measured = deps();
  assert.equal(await nextChatHistoryNotice(measured.value, now, () => false,
    { checkedAt: Number.NEGATIVE_INFINITY, measuredAt: now - CHAT_HISTORY_TIMING.measureIntervalMs + 1 }), null);
  assert.deepEqual(measured.reads, ['settings', 'usage']);
  // Busy after a read (typing, a dialog, Settings): it stops there.
  const busy = deps();
  assert.equal(await nextChatHistoryNotice(busy.value, now, () => true, fresh()), null);
  assert.deepEqual(busy.reads, ['settings']);
  // Orca's timings, carried.
  assert.deepEqual({ ...CHAT_HISTORY_TIMING }, { readIntervalMs: 300_000, quietRetryMs: 15_000, recheckMs: 600_000,
    sizeTimeoutMs: 10_000, measureIntervalMs: 86_400_000, measureTimeoutMs: 60_000, typingQuietMs: 5_000 });
});

async function row(t: test.TestContext, read: object) {
  // The row listens for Orca's "cleanup finished" on the window; Node has none.
  const stubbed = typeof window === 'undefined';
  if (stubbed) Object.assign(globalThis, { window: new EventTarget() });
  const fetches = t.mock.method(globalThis, 'fetch', async () => Response.json(read));
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => { renderer = TestRenderer.create(<OrcaChatHistorySetting />); });
  // Unmount first: the row's cleanup takes its listener off the window.
  t.after(() => {
    act(() => renderer.unmount());
    if (stubbed) delete (globalThis as { window?: unknown }).window;
  });
  assert.equal(fetches.mock.calls[0].arguments[0], '/api/orca/chat-history');
  return renderer;
}

test("Settings › Agents' row: Orca's title, badges and switch", async (t) => {
  const renderer = await row(t, { usage: { bytes: 6 * GB }, settings: { deleteOrcaChatsWithWorkspace: false }, supported: true, writable: true });
  const text = texts(renderer.root);
  assert.ok(text.includes('Delete Orca chats when a workspace is deleted'));
  assert.ok(text.includes('Recommended'));
  assert.ok(text.includes(`Chat history: ${formatBytes(6 * GB)}`));
  const toggle = renderer.root.findByProps({ role: 'switch' });
  assert.equal(toggle.props['aria-checked'], false);
  assert.equal(toggle.props.disabled, false);
  assert.equal(toggle.props['aria-label'], 'Delete Orca chats when a workspace is deleted');
  assert.equal(toggle.props['data-surface-human-only'], '');
});

test("the row on a host without the switch says Orca's update line, and an empty history shows no size", async (t) => {
  const renderer = await row(t, { usage: { bytes: 0 }, settings: {}, supported: false, writable: false });
  const text = texts(renderer.root);
  assert.ok(text.includes(`Update Orca on ${localHostLabel()} to use this setting there.`));
  assert.ok(!text.includes('Chat history:'));
  assert.equal(renderer.root.findByProps({ role: 'switch' }).props.disabled, true);
});
