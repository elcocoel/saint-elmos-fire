// Pair a phone lists each paired device with the build of Fire for iPhone and iPad it runs (every build said
// 0.1.0, so nobody could tell which one an iPad ran). The engine keeps it from the web view's agent (phone_door.py).
import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

register('data:text/javascript,' + encodeURIComponent(
  "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }"));

const { PhoneDeviceRows } = await import('../src/PhonePair.tsx');

test('each device shows the build it runs, an app from before it said, or nothing before it is seen; "On" only while connected', () => {
  const html = renderToStaticMarkup(<PhoneDeviceRows devices={[
    { id: 'a', name: 'iPad', build: '6', connected: true },
    { id: 'b', name: 'iPhone', build: 'early', connected: true },
    { id: 'c', name: 'New phone', build: null, connected: true },
    { id: 'd', name: 'iPad away', build: '6', connected: false },
    { id: 'e', name: 'New and away', build: null, connected: false },
  ]} />);
  const states = [...html.matchAll(/class="fm-phone-device-state">([^<]*)</g)].map((m) => m[1]);
  assert.deepEqual(states, ['On · Build 6', 'On · Build 5 or earlier', 'On', 'Build 6', '']);
});
