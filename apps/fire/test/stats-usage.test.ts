import assert from 'node:assert/strict';
import test from 'node:test';

import { activityGrid, readUsage, showMetric, usageHeadlines, usageSources, type UsageReading } from '@elmo/fire-floor/appearance/stats-usage';

function row(home: string, kind: string, id: string, entity: UsageReading['entity']): UsageReading {
  return { ref: { home, kind, id }, entity };
}

test('combine each home’s usage once and ignore child totals already counted by the lane', () => {
  const readings = [
    row('opencode', 'usageReport', 'overview', { metrics: [{ id: 'tokens', name: 'Tokens', value: 1500 }],
      activity: [{ date: '2026-11-28', count: 6 }, { date: '2026-11-26', count: 2 }, { date: 'never', count: 0 }] }),
    row('opencode', 'usageReport', 'totals', { metrics: [{ id: 'cost', name: 'Cost', value: 0.0134, unit: 'USD' }] }),
    row('opencode', 'usageReport', 'model:one', { title: 'One', metrics: [{ id: 'tokens', name: 'Tokens', value: 1500 }] }),
    row('nod', 'usageReport', 'overview', { title: 'December', activityUnit: 'USD', activity: [{ date: '2026-12-01', count: 0.5 }] }),
    row('nod', 'usageReport', 'totals', { title: 'Totals', metrics: [{ id: 'tokens', name: 'Total tokens', value: 875 }] }),
    row('nod', 'usageReport', 'lanes:chat', { title: 'Chat', metrics: [{ id: 'inputTokens', name: 'Input tokens', value: 400 }] }),
    row('nod', 'usageReport', 'lanes:background', { title: 'Background work', metrics: [{ id: 'inputTokens', name: 'Input tokens', value: 100 }] }),
  ];
  const [opencode, nod] = usageSources(readings);
  assert.equal(opencode!.metrics.find(metric => metric.id === 'tokens')!.value, 1500);
  assert.equal(showMetric(opencode!.metrics.find(metric => metric.id === 'cost')!), '$0.01');
  assert.deepEqual(opencode!.activity.map(day => day.count), [2, 6]);
  assert.equal(opencode!.breakdown[0]!.title, 'One');
  assert.equal(nod!.metrics.find(metric => metric.id === 'tokens')!.value, 875);
  assert.equal(nod!.activityUnit, 'USD');
  assert.equal(nod!.breakdown.length, 2);
});

test('a disconnected statistics host and partial source preserve available usage', async () => {
  const calls: string[] = [];
  const fetcher: typeof fetch = async path => {
    calls.push(String(path));
    return String(path).includes('commands')
      ? new Response('{}', { status: 503 })
      : Response.json({ entities: [row('nod', 'usageReport', 'totals', { metrics: [{ id: 'inputTokens', name: 'Input tokens', value: 100 }] })],
        unavailable: [{ home: 'opencode' }] });
  };
  const snapshot = await readUsage(new AbortController().signal, fetcher);
  assert.equal(calls.length, 2);
  assert.equal(snapshot.stats, null);
  assert.equal(snapshot.sources[0]!.home, 'nod');
  assert.equal(snapshot.partial, true);
});

test('a Fire without Orca has no activity to count, and nothing failed', async () => {
  const none = { ok: false, code: 'not_supported', message: "Orca isn't on this computer.", result: { status: 503 } };
  const fetcher: typeof fetch = async path => Response.json(String(path).includes('commands') ? none : { entities: [], unavailable: [] });
  assert.deepEqual(await readUsage(new AbortController().signal, fetcher), { stats: undefined, sources: [], partial: false });
});

test('usage headlines keep cost, activity, and both cache values in reading order', () => {
  const [usage] = usageSources([row('opencode', 'usageReport', 'overview', { metrics: [
    { id: 'cacheReadTokens', name: 'Cache read', value: 210 }, { id: 'cacheWriteTokens', name: 'Cache write', value: 2 },
    { id: 'inputTokens', name: 'Input tokens', value: 680 }, { id: 'cost', name: 'Cost', value: 0.0233, unit: 'USD' },
    { id: 'tokens', name: 'Total tokens', value: 700 }, { id: 'activeDays', name: 'Active days', value: 3 },
  ] })]);
  assert.deepEqual(usageHeadlines(usage.metrics).map(item => [item.name, showMetric(item)]), [
    ['Total tokens', '700'], ['Cost', '$0.02'], ['Active days', '3'], ['Cache read', '210'], ['Cache write', '2'],
  ]);
});

test('one metric reads the same wherever it shows', () => {
  const shown = (value: number, unit?: string) => showMetric({ id: 'any', name: 'Any', value, unit });
  assert.deepEqual([shown(450, 'ms'), shown(53_522, 'ms'), shown(5_440_000, 'ms')], ['450ms', '53s', '1h 30m 40s']);
  assert.deepEqual([shown(0.0052, 'USD'), shown(0, 'USD'), shown(12.5, 'USD')], ['<$0.01', '$0.00', '$12.50']);
  assert.deepEqual([shown(1, 'days'), shown(2, 'days'), shown(66.7, '%'), shown(1320)], ['1 day', '2 days', '66.7%', '1,320']);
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
