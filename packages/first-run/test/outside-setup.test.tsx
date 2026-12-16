// fire tests: setup done from outside (OutsideSetup.tsx). A fake engine says the person's AI ran the `setup` command;
// the window closes setup and takes the voice they chose, and asks for nothing else.
// engine/tests/test_setup_command_engine.py drives the real one.
import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import { fakeViewFeed } from '../../ui/test/view-feed.fixture';

const scope = globalThis as Record<string, unknown>;
const storage = () => {
  const store = new Map<string, string>();
  return { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } };
};
scope.localStorage = storage();
scope.sessionStorage = storage();
scope.window = globalThis;
scope.addEventListener = () => {};
scope.removeEventListener = () => {};
scope.matchMedia = (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} });
scope.document = { documentElement: { setAttribute() {}, getAttribute: () => null }, body: {}, visibilityState: 'visible', addEventListener() {}, removeEventListener() {} };
scope.location = { search: '', href: 'http://127.0.0.1/', pathname: '/', hash: '' };
const feed = fakeViewFeed(scope);
const PIPELINE = 'kitten_unified_pvad';
scope.fetch = async () => ({ ok: true, status: 200, json: async () => ({ pipelines: [{ id: PIPELINE, label: PIPELINE, description: '', components: [] }] }) });

const { OutsideSetup } = await import('../src/OutsideSetup.tsx');
const { closeSetup, followHere, openSetup, setupOpen } = await import('../src/setup-store.ts');
const { VoicePreferencesProvider, useVoicePreferences } = await import('@/lib/voice/voice-preferences');

let prefs: ReturnType<typeof useVoicePreferences>;
function Voice() { prefs = useVoicePreferences(); return null; }
let shown: TestRenderer.ReactTestRenderer | undefined;
const settle = async (ms = 60) => { await act(async () => { await new Promise((r) => setTimeout(r, ms)); }); };
/** The page on an engine whose outside setup stands at `outside`; what it asked for. */
async function page(outside: Record<string, unknown>) {
  const asked: string[] = [];
  let entered = 0;
  const fetcher = (async (url: string, init?: RequestInit) => {
    asked.push(`${init?.method ?? 'GET'} ${url}`);
    return { ok: true, status: 200, json: async () => outside };
  }) as unknown as typeof fetch;
  await act(async () => {
    shown = TestRenderer.create(<VoicePreferencesProvider><Voice /><OutsideSetup onStart={() => { entered += 1; }} fetcher={fetcher} /></VoicePreferencesProvider>);
  });
  await settle();
  return { asked, entered: () => entered };
}
afterEach(async () => {
  await act(async () => { shown?.unmount(); });
  shown = undefined;
  closeSetup();
  (scope.localStorage as Storage).removeItem('fire.outside-setup.voice');
});

const GOING = { state: 'going', at: 7, pipeline: PIPELINE };

for (const now of [GOING, { ...GOING, state: 'done', recent: true }]) {
  test(`the command (${now.state}) closes setup and its voice is taken; nothing else is asked`, async () => {
    openSetup();
    const window = await page(now);
    assert.equal(setupOpen(), false);
    assert.ok(window.entered() > 0, 'the floor may mount');
    assert.equal(prefs.speechPipeline, PIPELINE);
    assert.deepEqual([...new Set(window.asked)], ['GET /api/first-run/outside']);
  });
}

test('setup opened later by the person stays open, and a voice they pick later stays', async () => {
  await page(GOING);
  await act(async () => { prefs.setSpeechPipeline('other' as typeof prefs.speechPipeline); });
  feed.emit('first-run');
  await settle();
  assert.equal(prefs.speechPipeline, 'other');
  const real = Date.now;
  Date.now = () => real() + 60_000;
  try {
    await act(async () => { openSetup(); });
    await settle();
    assert.equal(setupOpen(), true);
  } finally { Date.now = real; }
});

test('no setup from outside now: setup stays', async () => {
  for (const state of ['none', 'left', 'done']) {
    openSetup();
    await page({ ...GOING, state });
    assert.equal(setupOpen(), true, state);
    await act(async () => { shown!.unmount(); });
  }
});

test('where the person copied the line on setup’s page, the page stays and its voice is taken', async () => {
  openSetup();
  followHere();
  const window = await page(GOING);
  assert.equal(setupOpen(), true);
  assert.equal(prefs.speechPipeline, PIPELINE);
  assert.equal(window.entered(), 0, 'the floor waits for the person to close setup');
});
