// The lifecycle's notice ("Closed. Reopen it from its workspace's closed fold.") never left the
// screen. Its 5 s timer was keyed on a callback the provider made anew on every render, and Fire's floor
// re-renders every few seconds, so the timer kept restarting. These tests re-render the host the way the floor
// does and check that the line still goes on time, that a click-style dismiss works, and that a new line gets
// its own full time.
import assert from 'node:assert/strict';
import test, { mock } from 'node:test';

import React, { useState } from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import { TOAST_MS, useToastLine } from '../src/toast-line.ts';

type Api = ReturnType<typeof useToastLine> & { rerender: () => void };

function mount(): { api: () => Api; unmount: () => void } {
  let current!: Api;
  function Host() {
    const toast = useToastLine();
    const [, setTick] = useState(0);
    current = { ...toast, rerender: () => setTick((n) => n + 1) };
    return null;
  }
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(<Host />);
  });
  return { api: () => current, unmount: () => act(() => renderer.unmount()) };
}

const textOf = (api: Api) => String(api.line?.text ?? '');

test('the line leaves after TOAST_MS even while its host re-renders every half second', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const host = mount();
    act(() => host.api().say('Closed. Reopen it from its workspace’s closed fold.'));
    assert.equal(textOf(host.api()), 'Closed. Reopen it from its workspace’s closed fold.');
    for (let elapsed = 500; elapsed < TOAST_MS; elapsed += 500) {
      act(() => {
        mock.timers.tick(500);
        host.api().rerender();
      });
      assert.equal(textOf(host.api()), 'Closed. Reopen it from its workspace’s closed fold.', `still shown at ${elapsed} ms`);
    }
    act(() => {
      mock.timers.tick(500);
      host.api().rerender();
    });
    assert.equal(host.api().line, null, `gone at ${TOAST_MS} ms`);
    host.unmount();
  } finally {
    mock.timers.reset();
  }
});

test('a dismiss takes the line away at once', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const host = mount();
    act(() => host.api().say('Closed.'));
    act(() => host.api().dismiss());
    assert.equal(host.api().line, null);
    host.unmount();
  } finally {
    mock.timers.reset();
  }
});

test('a new line gets its own full time; the old timer does not cut it short', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const host = mount();
    act(() => host.api().say('first'));
    act(() => mock.timers.tick(TOAST_MS - 1000));
    act(() => host.api().say('second'));
    act(() => mock.timers.tick(1500)); // past the first line's end
    assert.equal(textOf(host.api()), 'second');
    act(() => mock.timers.tick(TOAST_MS));
    assert.equal(host.api().line, null);
    host.unmount();
  } finally {
    mock.timers.reset();
  }
});

test('the line sits just above the control dock, centred on it; with no dock, where the stylesheet puts it', async () => {
  const { toastPlacement, TOAST_GAP_PX } = await import('../src/toast-line.ts');
  assert.deepEqual(toastPlacement({ top: 739, centre: 1032.4 }, 900), { left: '1032px', bottom: `${900 - 739 + TOAST_GAP_PX}px` });
  assert.equal(toastPlacement(null, 900), null);
  assert.equal(toastPlacement({ top: 0, centre: 500 }, 900), null); // not laid out yet
  assert.equal(toastPlacement({ top: 950, centre: 500 }, 900), null); // below the window
});

test("Orca's toast lasts 4 s (sonner's default; Orca sets none)", async () => {
  const { TOAST_MS } = await import('../src/toast-line.ts');
  assert.equal(TOAST_MS, 4000);
});
