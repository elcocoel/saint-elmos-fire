'use client';

import { ArrowClockwise, ArrowSquareOut, CaretRight, GitBranch, GitPullRequest, SidebarSimple, XCircle } from '@phosphor-icons/react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CloseButton } from '@elmo/ui/CloseButton';
import { Tooltip } from '@elmo/ui/Tooltip';
import { workspaceFolderName } from '@elmo/ui/WorkspaceFolderMark';
import { CopyableTextMark } from './CopyableTextMark';
import type { HomeSectionViewProps } from './HomeSections';
import { readField, type ListCommand, type ListEntity } from './list-with-details';
import { boundStatusDetail, checkRunTime, statusDayGrid, statusProviderUrl, statusRecords, statusRows, statusText, statusTimestamp, statusValue, statusWord,
  type StatusDayGrid, type StatusDescription, type StatusEntity, type StatusRow } from './checks-and-status';
import { StatusCheckActions } from './StatusCheckActions';
import { CheckDetailContent, CheckDetailMeta, StatusMark as Mark } from './StatusCheckDetail';
import { StatusAutoMerge, StatusComments } from './StatusReviewControls';
import { commandCatalogue } from './command-catalogue';
import './checks-and-status.css';

type ViewProps = HomeSectionViewProps & { description: StatusDescription };
type BodyProps = {
  description: StatusDescription; home: string; catalogue: ListCommand[]; now: number;
  refresh: () => void; onOpenChat: (chat: string) => void; centerDetail?: HTMLDivElement | null;
  fullDetail?: string; selectFullDetail: (id?: string) => void;
};

async function statusJson<T>(path: string, init: RequestInit): Promise<T> {
  const response = await fetch(path, init);
  if (!response.ok) throw new Error('Check data is unavailable');
  return response.json();
}

function Message({ message, variant }: { message?: {title: string; text?: string}; variant?: string }) {
  if (!message) return null;
  return <div className="fm-status-message" data-state={variant} role={variant === 'failed' ? 'alert' : 'status'}>
    <p>{message.title}</p>{message.text && <small>{message.text}</small>}
  </div>;
}

export function ChecksAndStatusView(props: ViewProps) {
  const scopeKind = props.description.collections[0].scopeKind;
  const scope = scopeKind === 'home' ? props.home.id : scopeKind === 'chat' ? props.chatId : props.workspace?.id;
  return <ChecksAndStatusPanel key={JSON.stringify([props.home.id, scope])} {...props} />;
}

function ChecksAndStatusPanel({ description, home, workspace, chatId, onOpenChat, centerDetail }: ViewProps) {
  const [collection] = description.collections;
  const scopeKind = collection.scopeKind ?? 'workspace';
  const scope = scopeKind === 'home' ? home.id : scopeKind === 'chat' ? chatId : workspace?.kind === collection.workspaceKind ? workspace?.id : undefined;
  const { header, states, vocabulary } = description;
  const [catalogue, setCatalogue] = useState<ListCommand[]>([]);
  const [entities, setEntities] = useState<ListEntity[]>([]);
  const [problem, setProblem] = useState(false);
  const [loading, setLoading] = useState(!!scope);
  const [now, setNow] = useState(Date.now);
  const request = useRef<AbortController>();
  const [generation, refresh] = useState(0);
  const current = useRef<ListEntity[]>([]);
  const fields = collection.fields;
  const folder = collection.mode === 'groups';
  const metrics = collection.mode === 'metrics';
  const indexed = metrics && collection.metricPlacement === 'center' && Boolean(centerDetail);
  const [selectedMetric, selectMetric] = useState<string>();
  const [fullDetail, selectFullDetail] = useState<string>();

  useEffect(() => {
    if (!scope || metrics) return;
    let current = true;
    void commandCatalogue(home).then(commands => { if (current) setCatalogue(commands); }, () => {});
    return () => { current = false; };
  }, [scope, home.id, home.state, metrics]);

  useEffect(() => {
    if (!scope) return;
    async function load(manual = false) {
      if (request.current || !scope) return;
      const abort = new AbortController();
      request.current = abort;
      if (manual) setLoading(true);
      try {
        const query = new URLSearchParams({ home: home.id, kind: collection.entity, ...(scopeKind !== 'home' && { [scopeKind]: scope }) });
        if (manual) query.set('refresh', 'true');
        const reply = await statusJson<{ ok: boolean; entities: ListEntity[]; unavailable?: unknown[] }>('/api/world?' + query, { signal: abort.signal });
        if (abort.signal.aborted) return;
        if (!reply.ok || (!reply.entities.length && reply.unavailable?.length)) throw new Error('Check snapshot failed');
        const result = reply.entities.filter(row => row.ref.home === home.id && row.ref.kind === collection.entity
          && readField(row.entity, collection.scope) === scope);
        // Preserve the previous observation only for the same subject and head.
        const next = result.map(row => {
          const state = statusText(row.entity, fields.state);
          if (state !== 'failed' && state !== 'unavailable') return row;
          const reviewRevision = readField(row.entity, fields.reviewRevision);
          const previous = current.current.find(old => old.ref.id === row.ref.id
            && readField(old.entity, fields.branch) === readField(row.entity, fields.branch)
            && readField(old.entity, fields.revision) === readField(row.entity, fields.revision)
            && (!reviewRevision || readField(old.entity, fields.reviewRevision) === reviewRevision)
            && statusRecords(readField(old.entity, collection.items)).length);
          return previous ? { ...row, entity: { ...previous.entity, ...row.entity, [collection.items]: readField(previous.entity, collection.items) } } : row;
        });
        current.current = next;
        setEntities(next);
        setProblem(!!reply.unavailable?.length);
        setNow(Date.now());
      } catch {
        if (!abort.signal.aborted) setProblem(true);
      } finally {
        if (request.current === abort) request.current = undefined;
        if (!abort.signal.aborted) setLoading(false);
      }
    }
    void load(generation > 0);
    const timer = window.setInterval(() => { if (!document.hidden) void load(); }, folder ? 120_000 : 60_000);
    return () => {
      request.current?.abort();
      request.current = undefined;
      window.clearInterval(timer);
    };
  }, [scope, scopeKind, home.id, collection, fields, folder, generation]);

  const props = { description, catalogue, home: home.id, now, centerDetail, fullDetail, selectFullDetail,
    onOpenChat: (chat: string) => { selectFullDetail(undefined); onOpenChat(chat); }, refresh: () => refresh(n => n + 1) };
  const groupStatus = (entity: StatusEntity) => {
    const state = statusText(entity, fields.state);
    return state === 'ready' ? statusText(entity, fields.status) ?? state : state ?? '';
  };
  const ordered = useMemo(() => {
    const groups = vocabulary.groups ?? [];
    const rank = (entity: StatusEntity) => {
      const state = statusText(entity, fields.state);
      const key = state === 'ready' ? statusText(entity, fields.status) ?? state : state ?? '';
      const index = groups.findIndex(group => group.states.includes(key));
      return index < 0 ? groups.length : index;
    };
    return entities.slice().sort((a, b) => rank(a.entity) - rank(b.entity));
  }, [entities, fields, vocabulary.groups]);
  const metricSelection = indexed && (ordered.find(row => row.ref.id === selectedMetric) ?? ordered[0]);
  const scopedSummary = vocabulary.scopeTotals;
  const scopeLabel = scopeKind === 'workspace' ? workspace?.name : undefined;
  const tally = scopedSummary?.counted.flatMap(group => {
    const count = entities.filter(({ entity }) => group.states.includes(groupStatus(entity))).length;
    return count ? [`${count} ${group.label}`] : [];
  }) ?? [];
  if (scopedSummary && entities.length) {
    tally.push(`${entities.length} ${entities.length === 1 ? scopedSummary.one : scopedSummary.many}`);
    if (entities.every(({ entity }) => groupStatus(entity) === scopedSummary.passing)) tally.push(scopedSummary.allPassing);
  }

  return <section className="fm-status" aria-label={header.title} aria-busy={loading}>
    <header className="fm-status-head">
      <div><h2>{header.title}</h2>{tally.length > 0 && <p>{tally.join(' · ')}</p>}</div>
      <Tooltip label={header.refresh} side="left"><button type="button" className="fm-ws-action"
        aria-label={header.refresh} disabled={!scope || loading} onClick={() => refresh(n => n + 1)}>
        <ArrowClockwise aria-hidden className={loading ? 'fm-status-spin' : undefined} />
      </button></Tooltip>
    </header>
    <div className="fm-status-scroll">
      {!scope && <Message message={states.selectScope ?? states.noTarget} variant="noTarget" />}
      {loading && <Message message={states.refreshing} variant="refreshing" />}
      {problem && <Message message={states.failed} variant="failed" />}
      {problem && entities.length > 0 && <Message message={states.stale} variant="stale" />}
      {scope && !loading && !problem && entities.length === 0 && <Message message={folder || metrics ? states.emptyScope ?? states.empty : states.noTarget} />}
      {folder && scopeLabel && entities.length > 0 && <div className="fm-status-folder-scope">{scopeLabel}</div>}
      {ordered.map(({ ref, entity }, index) => indexed
        ? <MetricIndexRow key={ref.id} fields={fields} entity={entity}
            previousCategory={statusText(ordered[index - 1]?.entity, fields.category)}
            selected={Boolean(metricSelection && metricSelection.ref.id === ref.id)} onSelect={() => selectMetric(ref.id)} />
        : metrics
        ? <Metrics key={ref.id} description={description} entity={entity}
            previousCategory={statusText(ordered[index - 1]?.entity, fields.category)} />
        : folder
        ? <Group key={ref.id} {...props} entity={entity} status={groupStatus(entity)} />
        : <CheckGroup key={ref.id} {...props} entity={entity} />)}
    </div>
    {centerDetail && metricSelection && createPortal(
      <section className="fm-status fm-status-inspector" aria-label={header.title}>
        <div className="fm-status-scroll">
          <Metrics key={metricSelection.ref.id} description={description} entity={metricSelection.entity} inspector />
        </div>
      </section>, centerDetail)}
  </section>;
}

function MetricIndexRow({ fields, entity, previousCategory, selected, onSelect }: {
  fields: StatusDescription['collections'][0]['fields']; entity: StatusEntity; previousCategory?: string;
  selected: boolean; onSelect: () => void;
}) {
  const title = statusText(entity, fields.title);
  const category = statusText(entity, fields.category);
  return <>
    {category && category !== previousCategory && <h3 className="fm-status-metric-category">{category}</h3>}
    <button type="button" className="fm-status-metric-index" aria-pressed={selected} onClick={onSelect}>
      {readField(entity, fields.machineTitle) === true ? <code>{title}</code> : title}
    </button>
  </>;
}

function Metrics({ description, entity, previousCategory, inspector = false }: {
  description: StatusDescription; entity: StatusEntity; previousCategory?: string; inspector?: boolean;
}) {
  const { fields, row, dayGrid, headline } = description.collections[0];
  const expandable = !inspector && readField(entity, fields.expandable) === true;
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  const title = statusText(entity, fields.title);
  const category = statusText(entity, fields.category);
  const machine = readField(entity, fields.machineTitle) === true;
  const note = statusText(entity, fields.note);
  const rows = statusRows(description, entity);
  const grid = dayGrid && statusDayGrid(entity, dayGrid);
  const metric = (id: string) => {
    const item = rows.find(candidate => row.id.some(field => readField(candidate.data, field) === id));
    const value = item && (statusText(item.data, row.display) ?? statusValue(item.data, row.value)?.text);
    return item && value ? { title: item.title, value } : undefined;
  };
  const supporting = headline?.supporting.flatMap(id => metric(id) ?? []) ?? [];
  const primary = supporting.length > 0 && headline && metric(headline.primary);
  const more = primary ? rows.filter(item => !row.id.some(field => {
    const id = readField(item.data, field);
    return id === headline?.primary || typeof id === 'string' && headline?.supporting.includes(id);
  })) : rows;
  return <>
    {!inspector && category && category !== previousCategory && <h3 className="fm-status-metric-category">{category}</h3>}
    {(!dayGrid || title || note || rows.length > 0 || grid) && <section className="fm-status-metrics" aria-label={title || category}>
      {title && !primary && (expandable
        ? <button type="button" className="fm-status-row fm-status-metric-toggle" aria-expanded={expanded}
            aria-controls={id} onClick={() => setExpanded(value => !value)}>
            <CaretRight className="fm-status-caret" aria-hidden /><strong>{machine ? <code>{title}</code> : title}</strong>
          </button>
        : <h4>{machine ? <code>{title}</code> : title}</h4>)}
      {note && <small>{note}</small>}
      {primary && <dl className="fm-status-metric-headline"><div><dt>{primary.title}</dt><dd>{primary.value}</dd></div></dl>}
      {dayGrid && grid && <DayGrid spec={dayGrid} grid={grid} />}
      {primary && <dl className="fm-status-metric-supporting">{supporting.map(item =>
        <div key={item.title}><dt>{item.title}</dt><dd>{item.value}</dd></div>)}</dl>}
      {(!dayGrid || more.length > 0) && <dl id={expandable ? id : undefined} hidden={expandable && !expanded}>{more.map(item => {
        const value = statusText(item.data, row.display) ?? statusValue(item.data, row.value)?.text;
        const resets = statusTimestamp(statusText(item.data, row.value?.resets));
        const marked = readField(item.data, row.machineTitle) === true;
        const valueMark = readField(item.data, row.valueMark);
        return value && <div key={item.key} data-metric-breakdown={marked || undefined}>
          <dt>{marked ? <code>{item.title}</code> : item.title}</dt><dd data-value-mark={valueMark === 'file' || valueMark === 'short-id' || undefined}>
            {valueMark === 'file' ? <CopyableTextMark key={value} mark={{text: workspaceFolderName(value) ?? value, value}} label="Copy file" file />
              : valueMark === 'short-id' ? <CopyableTextMark key={value} mark={{text: value.slice(0, 7), value}} label="Copy ID" showFull />
              : readField(item.data, row.machineValue) === true ? <code>{value}</code> : value}{resets && <small> · Resets {resets}</small>}
          </dd>
        </div>;
      })}</dl>}
    </section>}
  </>;
}

const monthLabel = new Intl.DateTimeFormat(undefined, { month: 'short', timeZone: 'UTC' });
const dateLabel = new Intl.DateTimeFormat(undefined, { dateStyle: 'full', timeZone: 'UTC' });
const rangeLabel = new Intl.DateTimeFormat(undefined, { month: 'short', year: 'numeric', timeZone: 'UTC' });
const level = (count: number) => count === 0 ? 0 : count < 10 ? 1 : count < 50 ? 2 : count < 100 ? 3 : 4;

function DayGrid({ spec, grid }: { spec: StatusDayGrid; grid: NonNullable<ReturnType<typeof statusDayGrid>> }) {
  const label = (count: number) => count.toLocaleString() + ' ' + (count === 1 ? spec.singular : spec.plural);
  const range = grid.range;
  const levels = range && [...new Set(grid.weeks.flatMap(week => week.flatMap(day => day?.count ? [day.count] : [])))].sort((a, b) => a - b);
  const weekdayLabels = range ? ['M', 'T', 'W', 'T', 'F', 'S', 'S'] : ['', 'M', '', 'W', '', 'F', ''];
  return <div className="fm-status-day-grid" data-range={!!range || undefined} aria-label={spec.label}>
    <h4>{range ? rangeLabel.formatRange(range.first, range.last)
      : <>{spec.label} · last {grid.days} days · {label(grid.total)}</>}</h4>
    <div className="fm-status-day-grid-body">
      <div className="fm-status-day-weekdays" aria-hidden="true">
        {weekdayLabels.map((day, index) => <span key={index}>{day}</span>)}
      </div>
      <div className="fm-status-day-weeks" style={{ gridTemplateColumns: `repeat(${grid.weeks.length}, minmax(${range ? '3px' : '0'}, 1fr))` }}>
        {grid.weeks.map((week, index) => {
          const month = range ? week[3] ?? week.find(Boolean) : week.find(day => day && (index === 0 || day.date.getUTCDate() === 1));
          const previousWeek = index > 0 ? grid.weeks[index - 1] : undefined;
          const previousMonth = previousWeek?.[3] ?? previousWeek?.find(Boolean);
          const tick = month && (!range || month.date.getUTCMonth() !== previousMonth?.date.getUTCMonth());
          return <div className="fm-status-day-week" key={index}>
            <span className="fm-status-day-month">{tick && monthLabel.format(month.date)}</span>
            {Array.from({ length: 7 }, (_, offset) => {
              const day = week[offset];
              return day ? <span key={day.key} role="img" aria-label={dateLabel.format(day.date) + ', ' + label(day.count)}
                className="fm-status-day" data-level={levels && day.count > 0
                  ? Math.ceil((levels.indexOf(day.count) + 1) * 4 / levels.length) : level(day.count)} /> : <span key={offset} />;
            })}
          </div>;
        })}
      </div>
    </div>
    <div className="fm-status-day-legend" aria-hidden="true">{spec.less}
      {[0, 1, 2, 3, 4].map(value => <span className="fm-status-day" data-level={value} key={value} />)}{spec.more}
    </div>
  </div>;
}

function Group({ entity, status, ...props }: BodyProps & { entity: StatusEntity; status: string }) {
  const { description } = props;
  const fields = description.collections[0].fields;
  const label = description.vocabulary.groups?.find(group => group.states.includes(status))?.statusLabels?.[status];
  const word = statusWord(description.vocabulary.statuses, status);
  const id = useId();
  const [open, setOpen] = useState(description.collections[0].expandedGroups ?? false);
  const title = statusText(entity, fields.title);
  return <section className="fm-status-group">
    <button className="fm-status-row fm-status-group-toggle" type="button" aria-expanded={open}
      aria-controls={id} onClick={() => setOpen(v => !v)}>
      <CaretRight className="fm-status-caret" aria-hidden />
      <Mark tone={word?.tone} label={label ?? word?.label ?? description.states.unavailable.title} />
      <span><strong>{title}</strong>{label && <small>{label}</small>}</span>
    </button>
    <div id={id} hidden={!open}>{open && <CheckGroup {...props} entity={entity} />}</div>
  </section>;
}

function CheckGroup({ entity, ...props }: BodyProps & { entity: StatusEntity }) {
  const { description } = props;
  const { fields } = description.collections[0];
  const { header, vocabulary, states, presentation } = description;
  const branch = statusText(entity, fields.branch);
  const category = statusText(entity, fields.category);
  const head = statusText(entity, fields.revision);
  const reviewHead = statusText(entity, fields.reviewRevision);
  const title = statusText(entity, fields.reviewTitle);
  const number = readField(entity, fields.reviewNumber);
  const reviewKind = statusText(entity, fields.reviewKind);
  const state = statusText(entity, fields.state) ?? 'unavailable';
  const reviewState = statusText(entity, fields.reviewState);
  const operation = statusText(entity, fields.operation);
  const updated = statusText(entity, fields.updated);
  const updatedText = statusTimestamp(updated);
  const subject = typeof number === 'number' ? `${reviewKind ?? ''} #${number}${title ? ` · ${title}` : ''}` : title ?? '';
  const controlsKey = JSON.stringify([number, readField(entity, fields.target)]);
  const actionsKey = JSON.stringify([controlsKey, reviewHead]);
  const rows = statusRows(description, entity);
  const stale = readField(entity, fields.stale) === true;
  const emptyReview = states['noReview.' + reviewKind] ?? states.noReview;
  const copy = state === 'noReview' ? (readField(entity, fields.hasUpstream) === false && description.collections[0].mode === 'single'
    ? states.unpublished ?? emptyReview : emptyReview) : states[state];
  const showStatus = state !== 'ready';
  const totals = vocabulary.totals.map(total => ({ ...total, count: rows.filter(row => !row.older
    && statusWord(vocabulary.statuses, row.status)?.total === total.id).length })).filter(total => total.count);

  const banner = presentation?.failure;
  const failing = totals.find(total => total.id === banner?.total)?.count ?? 0;
  const fix = <StatusCheckActions key={actionsKey} {...props} entity={entity} rows={rows} placement="failure" subject={subject} />;
  return <div className="fm-status-check-group">
    {category && <h3 className="fm-status-metric-category">{category}</h3>}
    {(title || typeof number === 'number') && <div className="fm-status-review">
      <div><GitPullRequest aria-hidden />{typeof number === 'number' && <b aria-label={`${reviewKind ?? ''} #${number}`}>#{number}</b>}
        {reviewState && vocabulary.reviewStates?.[reviewState] && <small data-review-state={reviewState}>{vocabulary.reviewStates[reviewState]}</small>}</div>
      {title && <strong>{title}</strong>}
      {updated && updatedText && presentation && <time dateTime={updated}>{presentation.updatedLabel.replace('{kind}', reviewKind ?? '')} {updatedText}</time>}
      {!showStatus && <StatusAutoMerge key={controlsKey} {...props} entity={entity} subject={subject} stale={stale} />}
    </div>}
    {(branch || head || operation) && <div className="fm-status-context">
      {branch && <span className="fm-status-truncate" title={branch}><GitBranch aria-hidden />
        <span className="fm-status-sr">{header.scopeLabel} </span>{branch}</span>}
      {head && <span aria-label={`${header.revisionLabel} ${head}`} title={`${header.revisionLabel} ${head}`}><code>{head.slice(0, 8)}</code></span>}
      {operation && vocabulary.operations?.[operation] && <small>{vocabulary.operations[operation]}</small>}
    </div>}
    {(stale || (showStatus && rows.length > 0)) && <Message message={{
      ...states.stale, ...(reviewHead && header.reviewRevisionLabel ? { text: `${header.reviewRevisionLabel} ${reviewHead.slice(0, 8)}` } : {}),
    }} variant="stale" />}
    {showStatus && <Message message={copy ?? states.unavailable} variant={state} />}
    {!showStatus && !rows.length && <Message message={states.empty} variant="empty" />}
    {!showStatus && !stale && banner && failing > 0 && <div className="fm-status-failure-strip">
      <span className="fm-status-mark" data-tone="failure"><XCircle aria-hidden /></span><div><strong>{(failing === 1 ? banner.one : banner.many).replace('{count}', String(failing))}</strong>
        <small>{banner.text}</small></div>{fix}
    </div>}
    {(!banner || !failing) && fix}
    {totals.length > 0 && <div className="fm-status-totals">{totals.map(total =>
      <span key={total.id}><Mark tone={total.tone} label={total.label} />{total.count} {total.label}</span>)}
      <StatusCheckActions key={actionsKey} {...props} entity={entity} rows={rows} placement="review" subject={subject} />
    </div>}
    {rows.map(row => <CheckRow key={row.key} {...props} row={row} entity={entity} />)}
    {!showStatus && <StatusComments key={controlsKey} {...props} entity={entity} subject={subject} />}
  </div>;
}

function CheckRow({ row, entity, ...props }: BodyProps & { row: StatusRow; entity: StatusEntity }) {
  const { description, catalogue, home, now } = props;
  const { vocabulary, states } = description;
  const [open, setOpen] = useState(false);
  const id = useId();
  const [openError, setOpenError] = useState(false);
  const full = description.fullDetails;
  const showFull = !!full && props.fullDetail === id;
  const fullTrigger = useRef<HTMLButtonElement>(null);
  const closeFull = () => {
    props.selectFullDetail(undefined);
    fullTrigger.current?.focus({ preventScroll: true });
  };
  const word = statusWord(vocabulary.statuses, row.status);
  const fields = description.collections[0].row;
  const time = checkRunTime(row.data, fields, now, word?.tone === 'pending');
  const measured = statusValue(row.data, fields.value);
  const binding = boundStatusDetail(description, catalogue, home, entity, row.data);
  if (fields.summaryOnly) {
    const summary = statusText(row.data, fields.summary);
    const mark = statusText(row.data, fields.mark);
    return <div className="fm-status-row" data-summary-only="">
      {word && <Mark tone={word.tone} label={word.label} />}
      <span>{row.title}{summary && <small>{summary}</small>}{mark && <code title={mark}>{mark}</code>}</span>
      {word && <small>{word.label}</small>}{time && <small>{time}</small>}
    </div>;
  }
  const link = description.openChat;
  const chat = link && statusText(row.data, link.field);
  const canOpenChat = chat && catalogue.some(command => command.name === link.command && command.target === 'chat'
    && command.effect === 'read' && command.confirm === 'none' && command.support.state === 'supported'
    && !command.subscribe && description.families.includes(command.family));
  const marks = fields.marks?.flatMap(field => {
    const text = statusText(row.data, field);
    return text ? [text] : [];
  });
  const openChat = async () => {
    if (!canOpenChat) return;
    setOpenError(false);
    try {
      const reply = await statusJson<{ ok: boolean }>('/api/commands', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operation: 'invoke', action: link.command, target: { home, kind: 'chat', id: chat }, arguments: {} }),
      });
      if (!reply.ok) throw new Error();
      props.onOpenChat(chat);
    } catch {
      setOpenError(true);
    }
  };
  const inspector = showFull && <CheckDetail {...props} row={row} entity={entity} full close={closeFull}
    binding={boundStatusDetail(description, catalogue, home, entity, row.data, true)} />;
  return <div>
    <button className="fm-status-row" type="button" aria-expanded={open} aria-controls={id} onClick={() => { if (open && showFull) closeFull(); setOpen(v => !v); }}>
      <CaretRight className="fm-status-caret" aria-hidden />
      <Mark tone={row.older ? 'muted' : word?.tone} label={row.older ? states.stale.title : word?.label ?? states.unavailable.title} />
      <span className="fm-status-truncate" title={row.title}>{row.title}</span>
      {!!marks?.length && <small>{marks.map(mark => <code className="fm-status-meta-mark" key={mark}>{mark}</code>)}</small>}
      {measured && <small>{measured.total && <progress aria-label={row.title} value={measured.value} max={measured.total} />}{measured.text}</small>}
      {time && <small>{time}</small>}
    </button>
    <div id={id} hidden={!open}>{open && <>
      {canOpenChat && <div className="fm-status-detail">
        <button type="button" className="fm-overlay-control" onClick={openChat}>{link.label}</button>
        {openError && <Message message={states.detailFailed} variant="failed" />}
      </div>}
      {(binding || !canOpenChat) && <CheckDetail {...props} binding={binding} row={row} entity={entity}
        headerAction={full && (binding || statusProviderUrl(statusText(row.data, full.rowUrl))) && (
          <button ref={fullTrigger} type="button" className="fm-status-action" aria-expanded={showFull}
            onClick={() => showFull ? closeFull() : props.selectFullDetail(id)}>
            <SidebarSimple aria-hidden />{full.open}
          </button>
        )} />}
    </>}</div>
    {inspector && (props.centerDetail ? createPortal(inspector, props.centerDetail) : inspector)}
  </div>;
}

function CheckDetail({ description, binding, row, entity, headerAction, full, close, ...props }: BodyProps & {
  binding: ReturnType<typeof boundStatusDetail>; row: StatusRow; entity: StatusEntity;
  headerAction?: React.ReactNode; full?: boolean; close?: () => void;
}) {
  const { states } = description;
  const [result, setResult] = useState<unknown>();
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const { status, data: rowData } = row;
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (full) heading.current?.focus(); }, [full]);
  const command = binding?.command.name;
  const payload = binding ? JSON.stringify({ operation: 'invoke', action: command, target: binding.target, arguments: binding.args }) : undefined;

  useEffect(() => {
    if (!payload) return;
    setResult(undefined);
    setFailed(false);
    const abort = new AbortController();
    void statusJson<{ ok: boolean; result?: { view?: unknown } }>('/api/commands', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: payload, signal: abort.signal,
    }).then(reply => {
      if (abort.signal.aborted) return;
      if (reply.ok) setResult(reply.result?.view ?? null);
      else setFailed(true);
    }).catch(() => { if (!abort.signal.aborted) setFailed(true); });
    return () => abort.abort();
  }, [payload, retry, status]);

  const fields = binding?.detail.result;
  const detail = description.presentation?.detail;
  const detailData = result && typeof result === 'object' ? result as StatusEntity : undefined;
  const loading = !!fields && result === undefined && !failed;
  let content: React.ReactNode;
  if (failed) content = <div className="fm-status-detail">
    <Message message={states.detailFailed} variant="failed" />
    {!full && <button className="fm-status-retry" type="button" onClick={() => setRetry(n => n + 1)}>{description.header.refresh}</button>}
  </div>;
  else if (loading) content = <Message message={states.detailLoading} variant="detail" />;
  else if (!fields || !detail || !detailData) content = <Message message={states.detailEmpty} variant="detail" />;
  else content = <CheckDetailContent description={description} fields={fields} row={row} data={detailData}
    detail={detail} full={full} showTitle={!headerAction && !full} />;

  const inspector = description.fullDetails;
  if (full && inspector) {
    const url = statusProviderUrl(...(fields?.urls ?? []).map(field => statusText(result, field)), statusText(rowData, inspector.rowUrl));
    return <section className="fm-status fm-status-inspector fm-status-full" aria-label={inspector.open}>
      <header className="fm-status-head">
        <h2 ref={heading} tabIndex={-1}>{row.title}</h2>
        <StatusCheckActions {...props} description={description} entity={entity} rows={[row]} placement="detail" subject={row.title} />
        {fields && <button className="fm-status-action" type="button" disabled={loading} aria-busy={loading}
          onClick={() => setRetry(n => n + 1)}><ArrowClockwise aria-hidden />{inspector.refresh}</button>}
        <CloseButton small label={inspector.close} onClose={() => close?.()} />
        {detail && <CheckDetailMeta description={description} detail={detail} row={row} data={detailData} fields={fields} />}
      </header>
      <div className="fm-status-scroll">{content}</div>
      {url && <footer className="fm-status-full-footer">
        <a className="fm-status-action" href={url} target="_blank" rel="noreferrer">
          {inspector.provider}<ArrowSquareOut aria-hidden />
        </a>
      </footer>}
    </section>;
  }
  return headerAction ? <>
    <div className="fm-status-inline-head"><strong title={row.title}>{row.title}</strong>{headerAction}</div>
    {content}
  </> : content;
}
