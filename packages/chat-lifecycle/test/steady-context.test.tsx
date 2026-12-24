// Performance: the lifecycle the side panel's rows read is the same object while what it holds is the
// same, though its host hands it new functions with every tree; its functions call the host's latest.
import assert from 'node:assert/strict';
import test from 'node:test';

import { register } from 'node:module';
import React, { useContext } from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import type { ChatLifecycle } from '../src/lifecycle-context.ts';

register('data:text/javascript,' + encodeURIComponent(
  "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
));
const { ChatLifecycleProvider } = await import('../src/ChatLifecycle.tsx');
const { LifecycleContext } = await import('../src/lifecycle-context.ts');

test('a new tree\'s functions keep the same lifecycle; a close asks the newest of them', async () => {
  const seen: ChatLifecycle[] = [];
  function Grab() {
    seen.push(useContext(LifecycleContext)!);
    return null;
  }
  const asked: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify({ ok: true, stopped: false }), { status: 200 })) as typeof fetch;
  try {
    const draw = (name: string) => (
      <ChatLifecycleProvider chatState={(id) => { asked.push(`${name}:${id}`); return 'done'; }} chatTitle={() => name}
        onClosed={() => {}} onOpened={() => {}} refreshTree={async () => {}}>
        <Grab />
      </ChatLifecycleProvider>
    );
    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => { renderer = TestRenderer.create(draw('first')); });
    act(() => renderer.update(draw('second')));
    act(() => renderer.update(draw('third')));
    assert.ok(seen.length >= 3);
    assert.ok(seen.every((value) => value === seen[0]), 'one object throughout');
    const anchor = { getBoundingClientRect: () => ({ top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 }) } as unknown as Element;
    await act(async () => {
      seen[0].requestClose('codex_x', anchor);
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    assert.deepEqual(asked, ['third:codex_x'], 'the first object calls the latest host function');
    act(() => renderer.unmount());
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('what it holds changing gives a new lifecycle: a chat in flight is pending', async () => {
  const seen: ChatLifecycle[] = [];
  function Grab() {
    seen.push(useContext(LifecycleContext)!);
    return null;
  }
  let release!: () => void;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (() => new Promise<Response>((resolve) => {
    release = () => resolve(new Response(JSON.stringify({ ok: true, stopped: false }), { status: 200 }));
  })) as typeof fetch;
  try {
    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(
        <ChatLifecycleProvider chatState={() => 'done'} onClosed={() => {}} onOpened={() => {}} refreshTree={async () => {}}>
          <Grab />
        </ChatLifecycleProvider>,
      );
    });
    const anchor = { getBoundingClientRect: () => ({ top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 }) } as unknown as Element;
    await act(async () => { seen[0].requestClose('codex_x', anchor); await Promise.resolve(); });
    const during = seen.at(-1)!;
    assert.notEqual(during, seen[0]);
    assert.equal(during.pending.has('codex_x'), true);
    await act(async () => { release(); await new Promise((resolve) => setTimeout(resolve, 20)); });
    assert.equal(seen.at(-1)!.pending.has('codex_x'), false);
    act(() => renderer.unmount());
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('a question before an action can be asked without the live tabs', async () => {
  // A window with only another app connected has no live tabs, and its terminal's ✕ still asks.
  let life!: ChatLifecycle;
  function Grab() {
    life = useContext(LifecycleContext)!;
    return null;
  }
  await act(async () => {
    TestRenderer.create(<ChatLifecycleProvider chatState={() => 'done'} chatTitle={() => ''} onClosed={() => {}} onOpened={() => {}}
      refreshTree={async () => {}}><Grab /></ChatLifecycleProvider>);
  });
  assert.equal(typeof life.askConfirm, 'function');
});
