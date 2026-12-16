// Closing a chat says nothing, as in Orca
// (store/slices/tabs/tabs-close-actions.ts @ ccd4592 shows no toast); the workspace's "N closed" fold is the trace.
// Before, every close put up "Closed. Reopen it from its workspace's closed fold." The provider draws a toast
// through a portal into document.body, which this DOM-less test has none of, so any toast after the close would
// fail the render: the test passes only when the close stays silent.
import assert from 'node:assert/strict';
import test from 'node:test';

import { register } from 'node:module';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import type { ChatLifecycle } from '../src/lifecycle-context.ts';

// The provider imports its stylesheet; the suite's CSS stub (register-css.cjs) covers require only, so stub
// .css for this ESM import too.
register('data:text/javascript,' + encodeURIComponent(
  "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
));
const { ChatLifecycleProvider, useChatLifecycle } = await import('../src/ChatLifecycle.tsx');

test('a close takes the chat out of the panes and refreshes the tree, with no notice', async () => {
  const calls: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? 'GET'} ${url} ${init?.body ?? ''}`);
    return new Response(JSON.stringify({ ok: true, stopped: false }), { status: 200 });
  }) as typeof fetch;
  try {
    let lifecycle!: ChatLifecycle;
    function Grab() {
      lifecycle = useChatLifecycle()!;
      return null;
    }
    const closed: string[] = [];
    let refreshed = 0;
    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(
        <ChatLifecycleProvider chatState={() => 'done'} onClosed={(id) => closed.push(id)} onOpened={() => {}}
          refreshTree={async () => { refreshed += 1; }}>
          <Grab />
        </ChatLifecycleProvider>,
      );
    });
    const anchor = { getBoundingClientRect: () => ({ top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 }) } as unknown as Element;
    await act(async () => {
      lifecycle.requestClose('opencode_gone', anchor);
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    assert.deepEqual(closed, ['opencode_gone']);
    assert.equal(refreshed, 1);
    assert.ok(calls.some((c) => c.includes('/close')), calls.join('\n'));
    assert.equal(renderer.root.findAll((n) => n.props?.role === 'status').length, 0);
    act(() => renderer.unmount());
  } finally {
    globalThis.fetch = realFetch;
  }
});
