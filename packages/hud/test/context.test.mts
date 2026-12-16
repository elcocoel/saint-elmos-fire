import test from 'node:test';
import assert from 'node:assert/strict';
import { hudSubmit, hudSurfaceNote, type HudAdmission } from '../src/turn-context.ts';
import { parkedEdge } from '../src/window-state.ts';

test('the active layout stays above the band and the alternate layout uses four pixels of hysteresis', () => {
  assert.equal(parkedEdge('bottom', 2000), 'top');
  assert.equal(parkedEdge('bottom', 0, false), 'top');
  assert.equal(parkedEdge('top', 2, false), 'top');
  assert.equal(parkedEdge('bottom', 2, false), 'bottom');
  assert.equal(parkedEdge('top', 4, false), 'bottom');
});

test('the admission adapter gates context on the tools this chat has', async () => {
  assert.equal(hudSurfaceNote(['computer_use']), undefined);
  const note = hudSurfaceNote(['read_window_below'], ['computer_use', 'browser_navigate']);
  assert.match(note!, /Call computer_use through/);
  assert.doesNotMatch(hudSurfaceNote(['read_window_below'])!, /computer_use/);
  const calls: (HudAdmission | string | undefined)[] = [];
  const send = async (s: string) => { calls.push(s); return true; };
  assert.equal(hudSubmit(send, 'chat'), send);
  const submit = hudSubmit(send, 'chat', { tools: ['read_window_below'], admit: async (ctx, next) => {
    calls.push(ctx); return next();
  }});
  assert.equal(await submit('my original words'), true);
  assert.deepEqual(calls, [{surface: 'hud', chat: 'chat', note: hudSurfaceNote(['read_window_below'])}, 'my original words']);
});

import { chatAtOpen, hudTargetUrl, hudTarget } from '../src/chat-route.ts';
test('chat and owning profile round-trip through an escaped URL and bind before selection', async () => {
  const url = hudTargetUrl('http://127.0.0.1:8950/', {chat: 'folder/a ?#', profile:' alpha team '});
  assert.deepEqual(hudTarget(url), {chat:'folder/a ?#', profile:'alpha team'});
  const calls: string[] = [];
  const focused = async () => { calls.push('focused'); return {selected:'engine-lane', chats:[]}; };
  assert.equal(await chatAtOpen(url, {connect:async p => { calls.push(p); }}, focused), 'folder/a ?#');
  assert.deepEqual(calls, ['alpha team']);
  await assert.rejects(chatAtOpen(url, undefined, focused), /one local profile/);
  assert.equal(await chatAtOpen(new URL('/hud',url), undefined, focused), 'engine-lane');
  assert.deepEqual(calls, ['alpha team', 'focused']);
});
