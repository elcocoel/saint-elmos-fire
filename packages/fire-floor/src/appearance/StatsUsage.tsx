import { SettingsPage, SettingsRow } from '@elmo/ui/SettingsPage';
import { DisclosureSummary } from '@elmo/ui/DisclosureSummary';
import { SettingsPicker } from '@elmo/side-pane/SettingsPicker';
import { useEffect, useId, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { ArrowClockwise, Clock, GitPullRequest, Robot, ShareNetwork } from '@phosphor-icons/react';
import { ActionConfirm } from '@elmo/ui/ActionConfirm';
import { activityGrid, duration, readUsage, showMetric, usageHeadlines, type UsageSnapshot, type UsageSource } from './stats-usage';
import '@elmo/side-pane/settings-form.css';
import './stats-usage.css';

type CardRow = { name: string; value: string };
type ShareCard = { trigger: HTMLButtonElement; title: string; rows: CardRow[] };
const appNames: Record<string, string> = { opencode: 'OpenCode', nod: 'Nod', orca: 'Orca' };

function DailyActivity({ activity }: { activity: UsageSource['activity'] }) {
  const days = activityGrid(activity);
  const id = useId();
  if (!days.length) return null;
  const max = Math.max(1, ...days.map(day => day.count ?? 0));
  return <section className="fm-usage-activity" aria-labelledby={id}>
    <h4 id={id}>Daily activity</h4>
    <div className="fm-usage-activity-grid" style={{ '--usage-days': days.length } as CSSProperties}>
      <div className="fm-usage-activity-days">
        {days.map(day => {
          const label = `${day.date} · ${day.count === undefined ? 'No data' : day.count.toLocaleString()}`;
          return <span key={day.date} title={label} role="img" aria-label={label}
            data-observed={day.count === undefined ? undefined : ''}
            style={day.count === undefined ? undefined : { '--usage-cell': 0.15 + 0.85 * day.count / max } as CSSProperties} />;
        })}
      </div>
      <div className="fm-usage-activity-dates"><time dateTime={days[0].date}>{days[0].date}</time>
        {days.length > 1 && <time dateTime={days.at(-1)?.date}>{days.at(-1)?.date}</time>}
      </div>
    </div>
  </section>;
}

function UsageMetrics({ metrics, headline = false }: { metrics: UsageSource['metrics']; headline?: boolean }) {
  return metrics.length > 0 && <dl className={`fm-usage-metrics${headline ? ' fm-usage-headlines' : ''}`}>
    {metrics.map(metric => <div key={metric.id}><dt>{metric.name}</dt><dd>{showMetric(metric)}</dd></div>)}
  </dl>;
}

async function saveCard(title: string, rows: CardRow[]) {
  const card = document.createElement('canvas');
  card.width = 1000;
  card.height = 218 + rows.length * 64;
  const ctx = card.getContext('2d');
  if (!ctx) throw new Error('Could not make the share card.');
  ctx.fillStyle = '#f8f7f4';
  ctx.fillRect(0, 0, card.width, card.height);
  ctx.fillStyle = '#211d1a';
  ctx.font = 'bold 44px system-ui';
  ctx.fillText(title, 58, 100, 884);
  ctx.font = '26px system-ui';
  for (const [index, { name, value }] of rows.entries()) {
    const y = 168 + index * 64;
    ctx.textAlign = 'left';
    ctx.fillText(name, 58, y, 580);
    ctx.textAlign = 'right';
    ctx.fillText(value, 942, y, 250);
  }
  const blob = await new Promise<Blob | null>(resolve => card.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('Could not make the share card.');
  const href = URL.createObjectURL(blob);
  const save = document.createElement('a');
  save.href = href;
  save.download = 'fire-usage.png';
  save.click();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}

export default function StatsUsage({ navigation, labels }: { navigation: ReactNode; labels: Record<string, string> }) {
  const [snapshot, setSnapshot] = useState<UsageSnapshot>();
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [home, setHome] = useState('');
  const [pending, setPending] = useState<ShareCard>();
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    void readUsage(controller.signal).then(next => {
      if (!controller.signal.aborted) setSnapshot(next);
    }).catch(() => {
      if (!controller.signal.aborted) setError('Could not read usage.');
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [refresh]);

  const active = snapshot?.sources.find(source => source.home === home);
  const selected = active ? [active] : snapshot?.sources ?? [];
  const name = (id: string) => labels[id] || appNames[id] || id;
  const totals = useMemo(() => {
    const stats = snapshot?.stats;
    if (!stats) return [];
    return [
      { name: 'Agents spawned', value: stats.starts?.toLocaleString(), icon: Robot },
      { name: 'Time agents worked', value: stats.duration === undefined ? undefined : duration(stats.duration), icon: Clock },
      { name: 'PRs created', value: stats.pullRequests?.toLocaleString(), icon: GitPullRequest },
    ];
  }, [snapshot]);
  const activityRows = totals.flatMap(row => row.value === undefined ? [] : [{ name: row.name, value: row.value }]);
  const sourceRows = selected.flatMap(source => usageHeadlines(source.metrics).map(metric => ({
    name: active ? metric.name : `${name(source.home)} · ${metric.name}`, value: showMetric(metric),
  })));
  const shareRows = active ? sourceRows : [...activityRows, ...sourceRows];
  const shareTitle = active ? name(active.home) + ' usage' : 'Fire usage';
  const since = snapshot?.stats?.since;

  const overview = active ? name(active.home) : 'All apps';
  const state = loading ? 'Reading usage…' : error ? error : snapshot?.partial ? 'Some usage reports are unavailable.'
    : snapshot && !selected.length ? 'No usage history is available.' : 'Totals from each app’s own reports.';
  return <>
    <SettingsPage title="Activity" navigation={navigation} titleId="fm-usage-heading"
      description={since ? <p>Tracking since {new Date(since).toLocaleDateString()}.</p> : undefined}>
      {totals.length ? <div className="fm-usage-stats">
        {totals.map(({ name, value, icon: Icon }) => <div className="fm-settings-page-card" key={name}>
          <div><Icon aria-hidden /><strong>{value ?? '—'}</strong></div><span>{name}</span>
        </div>)}
      </div> : snapshot && <div className="fm-settings-page-card fm-settings-section-card"><p>Activity summary unavailable.</p></div>}
    </SettingsPage>
    <SettingsPage title="Usage" titleId="fm-usage-analytics" card>
      <SettingsRow label="Usage of" description="All apps together, or one app.">{({ helpId }) =>
        <SettingsPicker label="Usage analytics provider" describedBy={helpId} display={active ? name(active.home) : 'All apps'}
          options={[{ label: 'All apps', checked: !active, action: () => setHome('') },
            ...(snapshot?.sources ?? []).map(source => ({ label: name(source.home), checked: active?.home === source.home,
              action: () => setHome(source.home) }))]} />}</SettingsRow>
      <SettingsRow label={overview} description={<span role={error ? 'alert' : 'status'}>{state}</span>}>
        <span className="fm-support-buttons">
          {shareRows.length > 0 && <button type="button" data-surface-human-only="" className="fm-overlay-control"
            onClick={event => {
              if (event.nativeEvent.isTrusted) setPending({ trigger: event.currentTarget, title: shareTitle, rows: shareRows });
            }}><ShareNetwork aria-hidden />Share</button>}
          <button type="button" className="fm-overlay-control fm-settings-icon-button" aria-label="Refresh usage overview" disabled={loading}
            onClick={() => { setError(''); setLoading(true); setRefresh(value => value + 1); }}><ArrowClockwise aria-hidden /></button>
        </span>
      </SettingsRow>
      {selected.map(source => <section key={source.home} className="fm-usage-provider-summary" aria-label={name(source.home) + ' usage'}>
        {!active && <h4>{name(source.home)}</h4>}
        {source.range && <p className="fm-usage-date-range">{source.range}</p>}
        <UsageMetrics metrics={usageHeadlines(source.metrics)} headline />
        <DailyActivity activity={source.activity} />
      </section>)}
    </SettingsPage>
    {snapshot && selected.length > 0 && <SettingsPage title={active ? 'Provider details' : 'Providers'}>
      <div className="fm-usage-provider-grid">{selected.map(source => {
        const headlines = new Set(usageHeadlines(source.metrics).map(metric => metric.id));
        return <section className="fm-settings-page-card fm-usage-source" key={source.home} aria-label={name(source.home)}>
          {!active && <button className="fm-overlay-control" type="button" onClick={() => setHome(source.home)}>{name(source.home)}</button>}
          <UsageMetrics metrics={source.metrics.filter(metric => !headlines.has(metric.id))} />
          {!!source.breakdown.length && <details>
            <DisclosureSummary>Breakdown</DisclosureSummary>
            {source.breakdown.map(row => <section className="fm-usage-breakdown" key={row.id}>
              <h4>{row.title}</h4>
              <UsageMetrics metrics={row.metrics} />
            </section>)}
          </details>}
        </section>;
      })}</div>
    </SettingsPage>}

    {pending && <ActionConfirm pending={{ action: { label: 'Download' }, question: pending.title, trigger: pending.trigger,
      cancelLabel: 'Cancel', preview: pending.rows.map(row => row.name + ' · ' + row.value).join('\n') }}
      destructive={false} onClose={() => setPending(undefined)} onConfirm={event => {
        if (!event.nativeEvent.isTrusted) return;
        const { title, rows } = pending;
        setPending(undefined);
        pending.trigger.focus({ preventScroll: true });
        void saveCard(title, rows).catch(failure => setError(failure.message));
      }} />}
  </>;
}
