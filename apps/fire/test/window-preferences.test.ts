import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeWindowPreferences } from '@elmo/fire-floor/appearance/window-preferences';

test('window preferences preserve valid indicators and keep existing status strip defaults', () => {
  assert.deepEqual(normalizeWindowPreferences(null).indicators, {
    host: false, ssh: false, ports: false, attention: false, resources: true, usage: true,
  });
  assert.deepEqual(normalizeWindowPreferences({ indicators: { host: true, resources: false, usage: 'false' },
    floatingEnabled: true, floatingDirectory: '/scratch/Directory with spaces', buttonLocation: 'status', dashboard: 'pop-out' }), {
    indicators: { host: true, ssh: false, ports: false, resources: false, attention: false, usage: true },
    floatingEnabled: true, floatingDirectory: '/scratch/Directory with spaces', buttonLocation: 'status', dashboard: 'pop-out', menuBar: false,
  });
  assert.equal(normalizeWindowPreferences({ menuBar: true }).menuBar, true);
  assert.equal(normalizeWindowPreferences({ menuBar: 'yes' }).menuBar, false);
  assert.equal(normalizeWindowPreferences({ floatingDirectory: 'relative' }).floatingDirectory, '');
  assert.equal(normalizeWindowPreferences({ floatingDirectory: '/scratch/\0path' }).floatingDirectory, '');
});

test('the floating workspace is on unless the user turned it off', () => {
  assert.equal(normalizeWindowPreferences(null).floatingEnabled, true);
  assert.equal(normalizeWindowPreferences({}).floatingEnabled, true);
  assert.equal(normalizeWindowPreferences({ floatingEnabled: false }).floatingEnabled, false);
  assert.equal(normalizeWindowPreferences({ floatingEnabled: 'no' }).floatingEnabled, true);
});
