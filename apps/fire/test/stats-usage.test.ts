import assert from 'node:assert/strict';
import test from 'node:test';

import { activityGrid, duration, readUsage, showMetric, usageHeadlines, usageSources, type UsageReading } from '@elmo/fire-floor/appearance/stats-usage';

function row(home: string, kind: string, id: string, entity: UsageReading['entity']): UsageReading {
  return { ref: { home, kind, id }, entity };
}

test('combine each home’s usage once and ignore child totals already counted by the lane', () => {
  const readings = [
    row('opencode', 'usageReport', 'overview', { metrics: [{ id: 'tokens', name: 'Tokens', value: 1500 }],
      activity: [{ date: '2026-11-28', count: 6 }, { date: '2026-11-26', count: 2 }, { date: 'never', count: 0 }] }),
    row('opencode', 'usageReport', 'totals', { metrics: [{ id: 'cost', name: 'Cost', display: '$0.0134' }] }),
    row('opencode', 'usageReport', 'model:one', { title: 'One', metrics: [{ id: 'tokens', name: 'Tokens', value: 1500 }] }),
    row('nod', 'workUsage', 'lane:chat', { name: 'Chat', scope: 'lane', inputTokens: 400, outputTokens: 50, cacheReadTokens: 300 }),
    row('nod', 'workUsage', 'lane:background', { scope: 'lane', inputTokens: 100, outputTokens: 25 }),
    row('nod', 'workUsage', 'task:01', { scope: 'task', inputTokens: 100, outputTokens: 25 }),
  ];
  const [opencode, nod] = usageSources(readings);
  assert.equal(opencode!.metrics.find(metric => metric.id === 'tokens')!.value, 1500);
  assert.equal(showMetric(opencode!.metrics.find(metric => metric.id === 'cost')!), '$0.0134');
  assert.deepEqual(opencode!.activity.map(day => day.count), [2, 6]);
  assert.equal(opencode!.breakdown[0]!.title, 'One');
  assert.equal(nod!.metrics.find(metric => metric.id === 'tokens')!.value, 575);
  assert.equal(nod!.metrics.find(metric => metric.id === 'cacheReadTokens')!.value, 300);
  assert.equal(nod!.breakdown.length, 2);
  assert.equal(duration(5_440_000), '1h 30m');
});

test('a disconnected statistics host and partial source preserve available usage', async () => {
  const calls: string[] = [];
  const fetcher: typeof fetch = async path => {
    calls.push(String(path));
    return String(path).includes('commands')
      ? new Response('{}', { status: 503 })
      : Response.json({ entities: [row('nod', 'workUsage', 'lane:chat', { scope: 'lane', inputTokens: 100 })],
        unavailable: [{ home: 'opencode' }] });
  };
  const snapshot = await readUsage(new AbortController().signal, fetcher);
  assert.equal(calls.length, 2);
  assert.equal(snapshot.stats, null);
  assert.equal(snapshot.sources[0]!.home, 'nod');
  assert.equal(snapshot.partial, true);
});


test('usage headlines keep cost, activity, and both cache values in reading order', () => {
  const [usage] = usageSources([row('opencode', 'usageReport', 'overview', { metrics: [
    { id: 'read', name: 'Cache read', value: 210 }, { id: 'write', name: 'Cache write', value: 2 },
    { id: 'input', name: 'Input', value: 680 }, { id: 'cost', name: 'Cost', display: '$0.0233' },
    { id: 'tokens', name: 'Tokens', value: 700 }, { id: 'activeDays', name: 'Active days', value: 3 },
  ] })]);
  assert.deepEqual(usageHeadlines(usage.metrics).map(item => [item.name, showMetric(item)]), [
    ['Total tokens', '700'], ['Cost', '$0.0233'], ['Active days', '3'], ['Cache read', '210'], ['Cache write', '2'],
  ]);
});

test('a date grid preserves missing days, zero and a leap-day boundary', () => {
  assert.deepEqual(activityGrid([{ date: '2028-02-28', count: 0 }, { date: '2028-03-01', count: 4 }]), [
    { date: '2028-02-28', count: 0 }, { date: '2028-02-29', count: undefined }, { date: '2028-03-01', count: 4 },
  ]);
  assert.equal(activityGrid([{ date: '2026-02-30', count: 3 }]).length, 0);
  const long = activityGrid([{ date: '2026-01-01', count: 8 }, { date: '2026-07-04', count: 1 }]);
  assert.equal(long.length, 30);
  assert.deepEqual(long.at(-1), { date: '2026-07-04', count: 1 });
});
