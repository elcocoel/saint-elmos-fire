// Reopen Closed Tab without the live tabs (Orca off): a chat of an app connected on its own comes back through the
// engine's reopen route; a chat of Orca's own still needs its live tabs.
import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import type { ChatLifecycle } from '@elmo/chat-lifecycle/lifecycle-context';

register('data:text/javascript,' + encodeURIComponent(
  "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
));
const scope = globalThis as Record<string, unknown>;
scope.document ??= { querySelector: () => null };
scope.CSS ??= { escape: (value: string) => value };
const kept = new Map<string, string>();
const localStorage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value), removeItem: (key: string) => void kept.delete(key) };
scope.window ??= Object.assign(new EventTarget(), { localStorage });
const { pickHome, pickedHome } = await import('@elmo/orca-client/homes');
const { asAgent, runCommand, setChangeSink } = await import('@elmo/surface/commands');
const { useSplitStore } = await import('@elmo/transcript/orca/store/split-store');
const { ChatLifecycleProvider, useChatLifecycle } = await import('@elmo/chat-lifecycle/ChatLifecycle');
const { useChatTabShortcuts } = await import('../src/chat-tab-shortcuts');

const anchor = { getBoundingClientRect: () => ({ top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 }) } as unknown as Element;
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

function mount(t: { after: (f: () => void) => void }) {
  const real = globalThis.fetch;
  const reopened: string[] = [];
  const opened: string[] = [];
  const hidden: string[] = [];
  globalThis.fetch = (async (url: string) => {
    if (String(url).endsWith('/reopen')) reopened.push(decodeURIComponent(String(url).split('/').at(-2)!));
    if (String(url).endsWith('/hide')) hidden.push(decodeURIComponent(String(url).split('/').at(-2)!));
    return Response.json({ ok: true, stopped: false });
  }) as typeof fetch;
  const at: { life?: ChatLifecycle } = {};
  function Keys() { at.life = useChatLifecycle()!; useChatTabShortcuts(at.life); return null; }
  let page!: TestRenderer.ReactTestRenderer;
  act(() => { page = TestRenderer.create(
    <ChatLifecycleProvider chatState={() => 'idle'} onClosed={(id) => useSplitStore.getState().closeTab(id)}
      onOpened={(id) => { opened.push(`${id} in ${pickedHome()}`); useSplitStore.getState().openChat(id); }} refreshTree={async () => {}}><Keys /></ChatLifecycleProvider>); });
  t.after(() => { act(() => page.unmount()); globalThis.fetch = real; });
  return { reopened, opened, hidden,
    close: (id: string) => act(async () => { at.life!.requestClose(id, anchor); await settle(); }),
    reopen: async (as: typeof asAgent = (press) => press()) => { let answer!: Awaited<ReturnType<typeof runCommand>>; await act(async () => { answer = await as(() => runCommand('tab.reopen')); await settle(); }); return answer; } };
}

test('with Orca off, the chats of Hermes and Codex come back, the last closed first', async (t) => {
  const page = mount(t);
  assert.equal((await page.reopen()).message, 'No chat was closed in this window.');
  await page.close('codex~a');
  await page.close('hermes~me-1');
  pickHome('codex');
  assert.ok((await page.reopen()).ok);
  assert.ok((await page.reopen()).ok);
  assert.deepEqual(page.reopened, ['hermes~me-1', 'codex~a']);
  assert.deepEqual(page.opened, ['hermes~me-1 in hermes', 'codex~a in codex'], 'each in its own app');
  assert.equal((await page.reopen()).ok, false, 'nothing left to bring back');
});

test('a chat whose tab closed by the key or its ×, which hides it, comes back by being shown', async (t) => {
  const page = mount(t);
  pickHome('codex');
  useSplitStore.getState().openChat('codex~a');
  await act(async () => { await runCommand('tab.close'); await settle(); });
  assert.deepEqual(page.hidden, ['codex~a']);
  assert.ok((await page.reopen()).ok);
  assert.deepEqual(page.opened, ['codex~a in codex']);
  assert.deepEqual(page.reopened, [], 'its app never closed it');
  useSplitStore.getState().closeTab('codex~a');
});

test("a chat of Orca's own still needs the live tabs", async (t) => {
  const page = mount(t);
  await page.close('0c0f5a5e');
  assert.equal((await page.reopen()).message, 'Reopening closed chats needs the live tabs.');
  assert.deepEqual(page.reopened, []);
});

test("an agent's undo hides only the chat it reopened, and the app picked before is back with its panes", async (t) => {
  const page = mount(t);
  const tabs = () => Object.values(useSplitStore.getState().groups).flatMap((group) => group.tabOrder);
  let undo!: () => unknown;
  let withPanes: boolean | null = null;
  t.after(setChangeSink({ begin: (panes) => (_label, revert) => { withPanes = panes; undo = revert!; } }));
  pickHome('hermes');
  useSplitStore.getState().openChat('hermes~me-1');
  useSplitStore.getState().openChat('hermes~me-2');
  await page.close('hermes~me-1');
  pickHome('codex');
  useSplitStore.getState().openChat('codex~a');
  assert.ok((await page.reopen(asAgent)).ok);
  assert.equal(pickedHome(), 'hermes');
  assert.deepEqual(tabs().sort(), ['hermes~me-1', 'hermes~me-2']);
  assert.equal(withPanes, false, "Codex's panes are never put into Hermes");
  await act(async () => { await undo(); await settle(); });
  assert.deepEqual(page.hidden, ['hermes~me-1']);
  assert.equal(pickedHome(), 'codex');
  assert.deepEqual(tabs(), ['codex~a']);
  pickHome('hermes');
  assert.deepEqual(tabs(), ['hermes~me-2']);
});
