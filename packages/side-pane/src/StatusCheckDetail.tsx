'use client';

import { CaretRight, Check, CheckCircle, CircleDashed, CopySimple, MinusCircle, SpinnerGap, Warning, XCircle } from '@phosphor-icons/react';
import { useState, type ReactNode } from 'react';
import { Tooltip } from '@elmo/ui/Tooltip';
import { readField } from './list-with-details';
import { detailStatus, jobStepGroups, statusRecords, statusText, statusTimestamp, statusWord,
  type StatusDescription, type StatusDetailFields, type StatusEntity, type StatusRow, type StatusTone } from './checks-and-status';

const glyphs = { success: CheckCircle, failure: XCircle, pending: SpinnerGap,
  warning: Warning, muted: CircleDashed, skipped: MinusCircle, cancelled: XCircle };

type Presentation = NonNullable<StatusDescription['presentation']>['detail'];
type DetailProps = { description: StatusDescription; detail: Presentation; row: StatusRow };
type JobFields = NonNullable<StatusDetailFields['jobs']>;

export function StatusMark({ tone, label }: { tone?: StatusTone; label: string }) {
  const Icon = tone ? glyphs[tone] : CircleDashed;
  return <Tooltip label={label} side="top"><span className="fm-status-mark" role="img" aria-label={label} data-tone={tone}>
    <Icon aria-hidden />
  </span></Tooltip>;
}

function checkOutcome(description: StatusDescription, row: StatusRow, data?: StatusEntity, fields?: StatusDetailFields) {
  if (statusWord(description.vocabulary.statuses, row.status)?.tone === 'pending') return row.status;
  return (data && fields && detailStatus(data, fields)) || row.status;
}

export function CheckDetailMeta({ description, fields, data, row, detail }: DetailProps & {
  fields?: StatusDetailFields; data?: StatusEntity;
}) {
  const rowFields = description.collections[0].row;
  const label = statusWord(description.vocabulary.statuses, checkOutcome(description, row, data, fields))?.label
    ?? description.states.unavailable.title;
  const started = statusTimestamp(statusText(data, fields?.started) ?? statusText(row.data, rowFields.started), true);
  const completed = statusTimestamp(statusText(data, fields?.finished) ?? statusText(row.data, rowFields.finished), true);
  return <div className="fm-status-detail-meta">
    <span>{detail.status} {label}</span>
    {started && <span>{detail.started} {started}</span>}
    {completed && <span>{detail.completed} {completed}</span>}
    {detail.marks.map(mark => {
      const value = readField(row.data, mark.field);
      return (typeof value === 'number' || typeof value === 'string') &&
        <code className="fm-status-meta-mark" key={mark.field}>{mark.label}{value}</code>;
    })}
  </div>;
}

export function CheckDetailContent({ description, fields, data, row, detail, full, showTitle }: DetailProps & {
  fields: StatusDetailFields; data: StatusEntity; full?: boolean; showTitle: boolean;
}) {
  const { statuses } = description.vocabulary;
  const outcome = checkOutcome(description, row, data, fields);
  const title = statusText(data, fields.title);
  const summary = statusText(data, fields.summary);
  const text = statusText(data, fields.text);
  const log = statusText(data, fields.log);
  const notes = fields.annotations;
  const annotations = statusRecords(readField(data, notes?.items));
  const jobs = fields.jobs;
  const jobRows = statusRecords(readField(data, jobs?.items));
  const isFailure = (item: StatusEntity, fields: StatusDetailFields) =>
    detail.failureStatuses.includes(detailStatus(item, fields));
  const failedJobs = jobs ? jobRows.filter(job => isFailure(job, jobs)) : [];
  const onlyFailed = failedJobs.length > 0;
  const shownJobs = onlyFailed ? failedJobs : jobRows;
  const jobTitle = onlyFailed ? detail.failedJobs : detail.jobs;
  const jobsPanel = jobs && shownJobs.length > 0 && (full
    ? <DetailBlock title={jobTitle} label="Copy jobs" copyText={shownJobs.map(job => jobCopyText(job, jobs)).join('\n\n')}>
      {shownJobs.map((job, index) => <JobCard key={index} job={job} fields={jobs} detail={detail} description={description} />)}
    </DetailBlock>
    : <section className="fm-status-detail-section">
      <h4>{jobTitle}</h4>
      {shownJobs.map((job, index) => {
        const steps = jobs.steps;
        return <div className="fm-status-job" key={index}>
          <DetailOutcome row={job} fields={jobs} description={description} />
          {steps && statusRecords(readField(job, steps.items))
            .filter(step => !onlyFailed || isFailure(step, steps)).map((step, i) =>
              <div className="fm-status-step" key={i}><DetailOutcome row={step} fields={steps} description={description} /></div>)}
          <StatusLog value={statusText(job, jobs.log)} title={detail.log} copy={detail.copy} />
        </div>;
      })}
    </section>);

  const output = (title || summary || text) && <div className="fm-status-output">
    {title && <strong>{title}</strong>}{summary && <p>{summary}</p>}{text && <p>{text}</p>}
  </div>;
  const annotationRows = notes && annotations.map((note, index) => {
    const path = statusText(note, notes.path);
    const line = readField(note, notes.line);
    const location = path && (typeof line === 'number' ? path + ':' + line : path);
    const level = statusWord(statuses, statusText(note, notes.level) ?? '')?.label;
    const heading = statusText(note, notes.title);
    const message = statusText(note, notes.message);
    const raw = statusText(note, notes.raw);
    return {
      copyText: [location, statusText(note, notes.level), heading, message, raw].filter(Boolean).join('\n'),
      item: <div className="fm-status-note" key={index}>
        <div className="fm-status-detail-meta">
          {location && <code className="fm-status-meta-mark">{location}</code>}{level}
        </div>
        {heading && <strong>{heading}</strong>}
        {message && <p>{message}</p>}
        {full && raw && <pre className="fm-status-code font-mono text-mono-md leading-relaxed"><code>{raw}</code></pre>}
      </div>,
    };
  });
  const notesPanel = annotationRows && annotationRows.length > 0 && (full
    ? <DetailBlock title={detail.annotations} label="Copy annotations" copyText={annotationRows.map(note => note.copyText).join('\n\n')}>
        {annotationRows.map(note => note.item)}
      </DetailBlock>
    : <section className="fm-status-detail-section"><h4>{detail.annotations}</h4>{annotationRows.map(note => note.item)}</section>);
  const failing = detail.failureStatuses.includes(outcome);

  return <div className="fm-status-detail">
    {showTitle && <h3>{row.title}</h3>}
    {!full && <CheckDetailMeta description={description} fields={fields} data={data} row={row} detail={detail} />}
    {failing && jobsPanel}
    <StatusLog value={log} title={detail.log} copy={detail.copy} full={full} />
    {output && (full
      ? <DetailBlock title="Output" label="Copy output" copyText={[title, summary, text].filter(Boolean).join('\n\n')}>{output}</DetailBlock>
      : output)}
    {notesPanel}
    {!failing && jobsPanel}
  </div>;
}

function jobCopyText(job: StatusEntity, fields: JobFields) {
  function line(item: StatusEntity, field: StatusDetailFields) {
    const outcome = statusText(item, field.conclusion) ?? statusText(item, field.status) ?? 'unknown';
    return [statusText(item, field.title), outcome].filter(Boolean).join(': ');
  }
  const steps = fields.steps;
  const stepLines = steps ? statusRecords(readField(job, steps.items)).map(step => line(step, steps)) : [];
  return [line(job, fields), ...stepLines, statusText(job, fields.log)].filter(Boolean).join('\n');
}

function JobCard({ job, fields, detail, description }: {
  job: StatusEntity; fields: JobFields; detail: Presentation; description: StatusDescription;
}) {
  const steps = fields.steps;
  const groups = steps && jobStepGroups(description, job, steps);
  const failed = detail.failureStatuses.includes(detailStatus(job, fields));
  const count = groups?.failed.length ?? 0;
  const otherGroups = groups && (['succeeded', 'skipped', 'pending'] as const).filter(group => groups[group].length);
  const renderSteps = (items: StatusEntity[], fields: StatusDetailFields) => items.map((step, index) =>
    <DetailOutcome key={index} row={step} fields={fields} description={description} showMark />);
  return <div className="fm-status-job">
    <DetailOutcome row={job} fields={fields} description={description} showMark badge={count > 0
      ? `${count} / ${groups?.total} steps failed` : undefined} />
    {!!count && groups && steps && <div className="fm-status-job-steps">{renderSteps(groups.failed, steps)}</div>}
    <StatusLog value={statusText(job, fields.log)} title={detail.log} copy={detail.copy} full={failed} />
    {groups && steps && !!otherGroups?.length && <details className="fm-status-step-fold" open={!failed}>
      <summary><CaretRight className="fm-status-caret" aria-hidden />
        {otherGroups.map(group => `${groups[group].length} ${group}`).join(' · ')}
      </summary>
      <div className="fm-status-job-steps">{renderSteps(otherGroups.flatMap(group => groups[group]), steps)}</div>
    </details>}
  </div>;
}

function DetailOutcome({ row, fields, description, showMark, badge }: {
  row: StatusEntity; fields: StatusDetailFields; description: StatusDescription; showMark?: boolean; badge?: string;
}) {
  const outcome = detailStatus(row, fields);
  const word = statusWord(description.vocabulary.statuses, outcome);
  const tone = description.presentation?.detail.failureStatuses.includes(outcome) ? 'failure' : word?.tone;
  const title = statusText(row, fields.title);
  return <div className="fm-status-detail-outcome">
    {showMark && <StatusMark tone={tone} label={word?.label ?? description.states.unavailable.title} />}
    <span className="fm-status-truncate" title={title}>{title}</span>
    {badge ? <span className="fm-status-step-count">{badge}</span> : word && <small>{word.label}</small>}
  </div>;
}

function DetailBlock({ title, label, copyText, children }: {
  title: string; label: string; copyText: string; children: ReactNode;
}) {
  return <section className="fm-status-detail-block" aria-label={title}>
    <header className="fm-status-detail-label"><h4>{title}</h4><DetailCopyButton value={copyText} label={label} /></header>
    {children}
  </section>;
}

function DetailCopyButton({ value, label }: { value: string; label: string }) {
  const [feedback, setFeedback] = useState<'Copied' | 'Copy failed'>();
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setFeedback('Copied');
    } catch {
      setFeedback('Copy failed');
    }
  }
  return <>
    <Tooltip label={feedback ?? label} side="left"><button type="button" className="fm-ws-action" aria-label={label}
      disabled={!value} onClick={copy}>{feedback === 'Copied' ? <Check aria-hidden /> : <CopySimple aria-hidden />}</button></Tooltip>
    <span role="status" className="fm-status-sr">{feedback}</span>
  </>;
}

function StatusLog({ value, title, copy, full }: { value?: string; title: string; copy: string; full?: boolean }) {
  if (!value) return null;
  const excerpt = full ? value : value.slice(-24_000);
  return <div className="fm-status-log" data-expanded={full || undefined}>
    <header className="fm-status-detail-label"><h4>{title}</h4><DetailCopyButton value={excerpt} label={copy} /></header>
    <pre className="fm-status-code font-mono text-mono-md leading-relaxed" tabIndex={0}><code>{excerpt}</code></pre>
  </div>;
}
