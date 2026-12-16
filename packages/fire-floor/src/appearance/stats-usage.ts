type Metric = { id: string; name: string; value?: number; display?: string; unit?: string };
type Activity = { date: string; count: number };
type Ref = { home: string; kind: string; id: string };
type Entity = Record<string, unknown>;
export type UsageReading = { ref: Ref; entity: Entity };
export type UsageSource = {
  home: string;
  metrics: Metric[];
  activity: Activity[];
  range: string | null;
  breakdown: { id: string; title: string; metrics: Metric[] }[];
};
export type Stats = { starts?: number; duration?: number; pullRequests?: number; since?: number };
export type UsageSnapshot = { stats: Stats | null; sources: UsageSource[]; partial: boolean };

export function amount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function showingMetrics(value: unknown): Metric[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap(item => {
    if (!item || typeof item.id !== 'string' || typeof item.name !== 'string') return [];
    const value = amount(item.value);
    const display = typeof item.display === 'string' ? item.display : undefined;
    return value === undefined && display === undefined ? [] : [{
      id: item.id, name: item.id === 'tokens' ? 'Total tokens' : item.name, value, display, unit: typeof item.unit === 'string' ? item.unit : undefined,
    }];
  });
}

const DAY = 86_400_000;
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const dateAt = (ms: number) => new Date(ms).toISOString().slice(0, 10);

function dayTime(date: unknown): number | undefined {
  if (typeof date !== 'string' || !datePattern.test(date)) return undefined;
  const time = Date.parse(date + 'T00:00:00Z');
  return Number.isFinite(time) && dateAt(time) === date ? time : undefined;
}

function days(value: unknown): Activity[] {
  if (!Array.isArray(value)) return [];
  const byDate = new Map<string, number>();
  for (const item of value) {
    const count = amount(item?.count);
    if (dayTime(item?.date) !== undefined && count !== undefined) byDate.set(item.date, count);
  }
  return [...byDate].sort(([a], [b]) => a.localeCompare(b)).slice(-90).map(([date, count]) => ({ date, count }));
}

export function activityGrid(activity: readonly Activity[]): { date: string; count?: number }[] {
  const first = dayTime(activity[0]?.date);
  const last = dayTime(activity.at(-1)?.date);
  if (first === undefined || last === undefined || first > last) return [];
  const start = Math.max(first, last - 29 * DAY);
  const observed = new Map(activity.map(day => [day.date, day.count]));
  return Array.from({ length: (last - start) / DAY + 1 }, (_, offset) => {
    const date = dateAt(start + offset * DAY);
    return { date, count: observed.get(date) };
  });
}

export function usageHeadlines(metrics: readonly Metric[]): Metric[] {
  return [
    ['tokens'], ['cost', 'agentUsd'], ['otherUsd'], ['activeDays'],
    ['read', 'cacheReadTokens'], ['write', 'cacheWriteTokens'], ['cacheWrite1hTokens'],
  ].flatMap(keys => {
    const metric = keys.map(key => metrics.find(item => item.id === key)).find(Boolean);
    return metric ? [metric] : [];
  });
}

function laneMetrics(row: Entity): Metric[] {
  const result: Metric[] = [];
  for (const [key, name] of [
    ['inputTokens', 'Input tokens'], ['outputTokens', 'Output tokens'], ['cacheReadTokens', 'Cache read'],
    ['cacheWriteTokens', 'Cache write'], ['cacheWrite1hTokens', 'Cache write (1 hour)'],
    ['agentUsd', 'Agent cost'], ['otherUsd', 'Other cost'],
  ] as const) {
    const value = amount(row[key]);
    if (value !== undefined) result.push({ id: key, name, value, ...(key.endsWith('Usd') && { unit: 'USD' }) });
  }
  return result;
}

export function usageSources(readings: readonly UsageReading[]): UsageSource[] {
  const sources = new Map<string, UsageReading[]>();
  for (const row of readings) {
    const existing = sources.get(row.ref.home) ?? [];
    existing.push(row);
    sources.set(row.ref.home, existing);
  }
  return [...sources].flatMap(([home, items]) => {
    const overview = items.find(row => row.ref.kind === 'usageReport' && row.ref.id === 'overview')?.entity;
    const totals = items.find(row => row.ref.kind === 'usageReport' && row.ref.id === 'totals')?.entity;
    const combined = [...showingMetrics(overview?.metrics), ...showingMetrics(totals?.metrics)];
    const metrics = [...new Map(combined.map(metric => [metric.id, metric])).values()];
    const routeMetrics = new Map<string, Metric>();
    const breakdown = [];
    for (const { ref, entity } of items) {
      if (ref.kind === 'workUsage' && entity.scope === 'lane') {
        const measures = laneMetrics(entity);
        if (!measures.length) continue;
        breakdown.push({ id: ref.id, title: typeof entity.name === 'string' ? entity.name : 'Lane', metrics: measures });
        for (const metric of measures) {
          const current = routeMetrics.get(metric.id)?.value ?? 0;
          routeMetrics.set(metric.id, { ...metric, value: current + (metric.value ?? 0) });
        }
      } else if (ref.kind === 'usageReport' && !['overview', 'totals'].includes(ref.id)) {
        const measures = showingMetrics(entity.metrics);
        if (measures.length && typeof entity.title === 'string') {
          breakdown.push({ id: ref.id, title: entity.title, metrics: measures });
        }
      }
    }
    // A lane may already contribute to an app's reported totals. Take one total per metric.
    for (const [key, metric] of routeMetrics) if (!metrics.some(item => item.id === key)) metrics.push(metric);
    const input = routeMetrics.get('inputTokens')?.value;
    const output = routeMetrics.get('outputTokens')?.value;
    if ((input !== undefined || output !== undefined) && !metrics.some(metric => metric.id === 'tokens')) {
      metrics.unshift({ id: 'tokens', name: 'Total tokens', value: (input ?? 0) + (output ?? 0) });
    }
    const activity = days(overview?.activity);
    const { startDate, endDate } = overview ?? {};
    const range = typeof startDate === 'string' && typeof endDate === 'string'
      ? `${startDate} – ${endDate}` : null;
    return metrics.length || activity.length || breakdown.length ? [{ home, metrics, activity, range, breakdown }] : [];
  });
}

export function showMetric(metric: Metric): string {
  if (metric.display !== undefined) return metric.display;
  if (metric.value === undefined) return '—';
  if (metric.unit === 'USD') return new Intl.NumberFormat(undefined, {
    style: 'currency', currency: 'USD', maximumFractionDigits: 4,
  }).format(metric.value);
  return [metric.value.toLocaleString(), metric.unit].filter(Boolean).join(' ');
}

export function duration(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  const hours = Math.floor(minutes / 60);
  return hours ? `${hours}h ${minutes % 60}m` : minutes ? `${minutes}m` : `${Math.floor(ms / 1000)}s`;
}

export async function readUsage(signal: AbortSignal, run: typeof fetch = fetch): Promise<UsageSnapshot> {
  const [inventory, summary] = await Promise.allSettled([
    run('/api/world?kind=usageReport,workUsage', { signal }).then(async response => {
      if (!response.ok) throw new Error('Usage reports are unavailable.');
      return await response.json() as { entities: UsageReading[]; unavailable?: unknown[] };
    }),
    run('/api/commands', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
      body: JSON.stringify({ operation: 'invoke', action: 'stats.summary', arguments: {} }),
    }).then(async response => {
      if (!response.ok) throw new Error('Activity summary is unavailable.');
      const reply = await response.json();
      if (!reply.ok || !reply.result?.view) throw new Error('Activity summary is unavailable.');
      const fields = reply.result.view;
      return { starts: amount(fields.totalAgentsSpawned), duration: amount(fields.totalAgentTimeMs),
        pullRequests: amount(fields.totalPRsCreated), since: amount(fields.firstEventAt) };
    }),
  ]);
  return {
    stats: summary.status === 'fulfilled' ? summary.value : null,
    sources: inventory.status === 'fulfilled' ? usageSources(inventory.value.entities) : [],
    partial: inventory.status === 'rejected' || Boolean(inventory.value.unavailable?.length),
  };
}
