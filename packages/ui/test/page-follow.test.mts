// Fire for iPad and iPhone follows the Mac's page (page-follow.ts): another page on the Mac reloads this one, but only at
// a calm moment and never while something holds it.
import assert from 'node:assert/strict';
import test from 'node:test';

import { FOLLOW_IDLE_MS, followPage, holdPage, PART_AGAIN_MS, PART_LOOK_MS, PART_RETRY_MS, pageHeld, recoverLostPart, reloadNow } from '../src/page-follow.ts';

test('another page on the Mac reloads only at a calm moment, never held', () => {
  const base = { own: 'a', served: 'b', held: false, trigger: 'tick' as const, idleMs: FOLLOW_IDLE_MS };
  assert.equal(reloadNow(base), true, 'untouched for a minute');
  assert.equal(reloadNow({ ...base, idleMs: FOLLOW_IDLE_MS - 1 }), false, 'the user is using it');
  assert.equal(reloadNow({ ...base, idleMs: 0, trigger: 'return' }), true, 'a return to the app');
  assert.equal(reloadNow({ ...base, trigger: 'return', held: true }), false, 'the microphone open, a send, a reply speaking');
  assert.equal(reloadNow({ ...base, served: 'a' }), false, 'the same page');
  assert.equal(reloadNow({ ...base, served: null }), false, 'the engine did not answer');
  assert.equal(reloadNow({ ...base, own: null }), false, 'a page without its id (a dev server)');
});

test('holds stack: the page is free only when the last one is let go', () => {
  const first = holdPage();
  const second = holdPage();
  assert.equal(pageHeld(), true);
  first();
  first(); // twice is once
  assert.equal(pageHeld(), true);
  second();
  assert.equal(pageHeld(), false);
});

function stubPage() {
  const win = new EventTarget() as EventTarget & Record<string, unknown>;
  const doc = new EventTarget() as EventTarget & Record<string, unknown>;
  doc.visibilityState = 'visible';
  doc.querySelector = () => null;
  doc.querySelectorAll = () => [];
  const store = new Map<string, string>();
  const g = globalThis as Record<string, unknown>;
  const was = { window: g.window, document: g.document, sessionStorage: g.sessionStorage };
  g.window = win;
  g.document = doc;
  g.sessionStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
  return { win, doc, restore: () => Object.assign(g, was) };
}

const settle = () => new Promise((done) => setTimeout(done, 0));

test('a return to the app reloads into the newer page, after the hold that kept it lets go', async () => {
  const page = stubPage();
  let served = 'old';
  let reloads = 0;
  const stop = followPage({ own: 'old', served: async () => served, reload: () => { reloads++; } });
  try {
    page.doc.dispatchEvent(new Event('visibilitychange'));
    await settle();
    assert.equal(reloads, 0, 'the same page: nothing');
    served = 'new';
    const release = holdPage();
    page.doc.dispatchEvent(new Event('visibilitychange'));
    await settle();
    assert.equal(reloads, 0, 'held: no reload');
    release();
    await settle();
    assert.equal(reloads, 0, 'let go, but the user just came back and is using it: waits for a calm moment');
    page.win.dispatchEvent(new Event('online'));
    await settle();
    assert.equal(reloads, 1, 'the next return reloads');
    page.win.dispatchEvent(new Event('online'));
    await settle();
    assert.equal(reloads, 1, 'once');
  } finally {
    stop();
    page.restore();
  }
});

test('a hidden page never asks', async () => {
  const page = stubPage();
  let asked = 0;
  const stop = followPage({ own: 'old', served: async () => { asked++; return 'new'; }, reload: () => {} });
  try {
    page.doc.visibilityState = 'hidden';
    page.doc.dispatchEvent(new Event('visibilitychange'));
    await settle();
    assert.equal(asked, 0);
  } finally {
    stop();
    page.restore();
  }
});

test('a part that could not be loaded loads the page again once Fire answers, and only when the window went down', async (t) => {
  const page = stubPage();
  const root = { childElementCount: 3 };
  page.doc.getElementById = () => root;
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  const pass = async (ms: number) => { t.mock.timers.tick(ms); for (let i = 0; i < 5; i++) await Promise.resolve(); };
  let answers: string | null = null;
  let reloads = 0;
  const stop = recoverLostPart({ served: async () => answers, reload: () => { reloads++; } });
  try {
    page.win.dispatchEvent(new Event('vite:preloadError'));
    answers = 'page';
    await pass(PART_LOOK_MS);
    for (let i = 0; i < 6; i++) await pass(PART_RETRY_MS);
    assert.equal(reloads, 0, 'the window is still drawn: left alone');
    page.win.dispatchEvent(new Event('vite:preloadError'));
    root.childElementCount = 0;
    answers = null;
    await pass(PART_LOOK_MS);
    await pass(PART_RETRY_MS);
    assert.equal(reloads, 0, 'Fire does not answer yet');
    answers = 'page';
    await pass(PART_RETRY_MS);
    assert.equal(reloads, 1);
  } finally {
    stop();
  }
  const reopened = recoverLostPart({ served: async () => answers, reload: () => { reloads++; } });
  try {
    page.win.dispatchEvent(new Event('vite:preloadError'));
    await pass(PART_LOOK_MS);
    await pass(PART_RETRY_MS);
    assert.equal(reloads, 1, 'missing right after the reload: no circle of reloads');
    await pass(PART_AGAIN_MS);
    assert.equal(reloads, 2, 'still white a minute later: it is tried again, not left white');
  } finally {
    reopened();
    page.restore();
  }
});
