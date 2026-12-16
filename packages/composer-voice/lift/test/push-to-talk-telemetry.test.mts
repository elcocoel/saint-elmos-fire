import assert from 'node:assert/strict';
import test from 'node:test';

import {
  recordPushToTalkEvent,
  setPushToTalkTelemetrySink,
} from '../src/lib/voice/push-to-talk-telemetry.ts';

test('a custom sink observes exactly the events and details recorded', () => {
  const seen: Array<[string, unknown]> = [];
  setPushToTalkTelemetrySink((event, detail) => seen.push([event, detail]));

  recordPushToTalkEvent('down', { source: 'pointer', sourceId: 7 });
  recordPushToTalkEvent('commit', { source: 'pointer', sourceId: 7 });

  assert.deepEqual(seen, [
    ['down', { source: 'pointer', sourceId: 7 }],
    ['commit', { source: 'pointer', sourceId: 7 }],
  ]);

  setPushToTalkTelemetrySink(null);
});

test('detail never carries audio or transcript content — only identifying fields', () => {
  const seen: unknown[] = [];
  setPushToTalkTelemetrySink((_event, detail) => seen.push(detail));

  recordPushToTalkEvent('discard', {});

  for (const detail of seen) {
    const keys = Object.keys(detail as object);
    for (const key of keys) {
      assert.ok(
        ['source', 'sourceId', 'mode'].includes(key),
        `telemetry detail must not carry unexpected field: ${key}`,
      );
    }
  }

  setPushToTalkTelemetrySink(null);
});

test('resetting the sink to null restores the default (never throws)', () => {
  setPushToTalkTelemetrySink(() => { throw new Error('should not be called'); });
  setPushToTalkTelemetrySink(null);
  assert.doesNotThrow(() => recordPushToTalkEvent('flush', {}));
});
