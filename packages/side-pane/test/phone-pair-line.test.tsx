// The Pair a phone window says when a paired phone will work only at home: no relay on this computer
// (fire_engine/phone_door.py status()["relay"]).
import assert from 'node:assert/strict';
import test from 'node:test';

import { register } from 'node:module';

register(
  'data:text/javascript,' +
    encodeURIComponent(
      "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
    ),
);

const { pairingLine } = await import('../src/PhonePair.tsx');

test('without a relay the window says the phone works only on this Wi-Fi', () => {
  assert.equal(pairingLine(false), 'Works only on this Wi-Fi · scan with Fire on the phone');
});

test('with a relay it names the relay', () => {
  assert.equal(pairingLine(true), 'Fire Relay · scan with Fire on the phone');
});
