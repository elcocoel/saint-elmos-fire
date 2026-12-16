// The door's crew read lands even when its tree moved on
// meanwhile. The first read went out before the first tree and was dropped when the tree arrived, so the workers showed
// flat and nested seconds later (on a quiet tree, never); a failed read is tried again on the next beat.
import assert from 'node:assert/strict';
import test from 'node:test';

import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import { CREW_POLL_MS, useCrewPoll, type Crew } from '../src/crew.ts';

const CREW: Crew = { claude_lead: { status: 'ok', role: 'manager', sections: { managedBy: [], managing: [], talkingWith: [] } } };

function Probe({ beat, seen }: { beat: unknown; seen: (crew: Crew | null) => void }) {
  seen(useCrewPoll(beat));
  return null;
}

test('a crew read that lands after the tree moved on is kept', async () => {
  const real = globalThis.fetch;
  let answer!: (response: Response) => void;
  let asked = 0;
  globalThis.fetch = (() => {
    asked += 1;
    return new Promise<Response>((resolve) => { answer = resolve; });
  }) as typeof fetch;
  let last: Crew | null = null;
  const seen = (crew: Crew | null) => { last = crew; };
  let renderer!: TestRenderer.ReactTestRenderer;
  try {
    act(() => { renderer = TestRenderer.create(<Probe beat={undefined} seen={seen} />); });
    act(() => { renderer.update(<Probe beat={1794785437832} seen={seen} />); }); // the first tree arrives meanwhile
    assert.equal(asked, 1, 'within the poll interval: no second read');
    await act(async () => { answer(new Response(JSON.stringify({ ok: true, chats: CREW }))); await new Promise((r) => setTimeout(r, 0)); });
    assert.deepEqual(last, CREW);
  } finally {
    act(() => renderer?.unmount());
    globalThis.fetch = real;
  }
});

test('a failed crew read is tried again on the next beat', async () => {
  const real = globalThis.fetch;
  let asked = 0;
  globalThis.fetch = (async () => {
    asked += 1;
    if (asked === 1) throw new Error('offline');
    return new Response(JSON.stringify({ ok: true, chats: CREW }));
  }) as typeof fetch;
  let last: Crew | null = null;
  const seen = (crew: Crew | null) => { last = crew; };
  let renderer!: TestRenderer.ReactTestRenderer;
  try {
    await act(async () => { renderer = TestRenderer.create(<Probe beat={1} seen={seen} />); await new Promise((r) => setTimeout(r, 0)); });
    assert.equal(last, null);
    await act(async () => { renderer.update(<Probe beat={2} seen={seen} />); await new Promise((r) => setTimeout(r, 0)); });
    assert.equal(asked, 2, `retried at once, not after ${CREW_POLL_MS} ms`);
    assert.deepEqual(last, CREW);
  } finally {
    act(() => renderer?.unmount());
    globalThis.fetch = real;
  }
});
