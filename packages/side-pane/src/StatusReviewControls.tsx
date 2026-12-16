'use client';

import { GitMerge, Plus } from '@phosphor-icons/react';
import { useEffect, useState } from 'react';
import { Tooltip } from '@elmo/ui/Tooltip';
import type { ListCommand } from './list-with-details';
import { readField } from './list-with-details';
import { boundStatusReview, statusRecords, statusText, statusTimestamp, type StatusDescription, type StatusEntity } from './checks-and-status';
import { WorldCommandConfirm } from './WorldCommandConfirm';
import { ViewTextArea } from './ViewTextArea';

type ControlProps = { description: StatusDescription; catalogue: ListCommand[]; home: string; entity: StatusEntity };
type Call = NonNullable<ReturnType<typeof boundStatusReview>>;
const audiences = [
  { id: 'all', label: 'All' }, { id: 'human', label: 'Humans' }, { id: 'bot', label: 'Bots' },
] as const;

async function invokeReview(call: Call, signal?: AbortSignal) {
  const response = await fetch('/api/commands', {
    signal, method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(call),
  });
  const answer: { ok: boolean; result?: { view?: unknown } } = await response.json();
  if (!response.ok || !answer.ok) throw new Error('Review command failed');
  return answer.result?.view;
}

function useConfirmedReview() {
  const [pending, setPending] = useState<{ call: Call; label: string; trigger: HTMLButtonElement; subject: string; body?: string }>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  function confirm(after: () => void) {
    if (!pending || busy) return;
    const { call, trigger } = pending;
    setPending(undefined);
    setBusy(true);
    setFailed(false);
    trigger.focus({ preventScroll: true });
    void invokeReview(call).then(after, () => setFailed(true)).finally(() => setBusy(false));
  }

  return { pending, setPending, busy, failed, confirm };
}

export function StatusAutoMerge({ description, catalogue, home, entity, subject, refresh, stale }: ControlProps & {
  subject: string; refresh: () => void; stale: boolean;
}) {
  const spec = description.reviewControls?.autoMerge;
  const { pending, setPending, busy, failed, confirm } = useConfirmedReview();
  const fields = description.collections[0].fields;
  if (!spec || stale || statusText(entity, fields.reviewState) !== spec.state) return null;
  const enabled = readField(entity, spec.enabled);
  if (typeof enabled !== 'boolean' || (!enabled && readField(entity, spec.allowed) === false)) return null;
  const call = boundStatusReview(description, spec.binding, catalogue, home, entity, 'write', { enabled: !enabled });
  if (!call) return null;
  const label = enabled ? spec.disable : spec.enable;
  return <>
    <button type="button" className="fm-status-merge" disabled={busy}
      onClick={event => setPending({ call, label, trigger: event.currentTarget, subject })}><GitMerge aria-hidden />{label}</button>
    {failed && <p role="alert" className="fm-status-command-error">{description.states.commandFailed?.title}</p>}
    {pending && <WorldCommandConfirm pending={{ action: { label: pending.label }, title: pending.subject, trigger: pending.trigger }}
      onClose={() => setPending(undefined)} onConfirm={() => confirm(refresh)} />}
  </>;
}

export function StatusComments({ description, catalogue, home, entity, subject }: ControlProps & { subject: string }) {
  const spec = description.reviewControls?.comments;
  const { pending, setPending, busy, failed, confirm } = useConfirmedReview();
  const [draft, setDraft] = useState<string>();
  const [generation, refresh] = useState(0);
  const [rows, setRows] = useState<StatusEntity[]>();
  const [readFailed, setReadFailed] = useState(false);
  const [audience, setAudience] = useState<typeof audiences[number]['id']>('all');
  const call = boundStatusReview(description, spec?.read, catalogue, home, entity, 'read');
  const payload = call && JSON.stringify(call);
  const body = draft?.trim();
  const write = boundStatusReview(description, spec?.write, catalogue, home, entity, 'write', { body });

  useEffect(() => {
    if (!payload) return;
    const abort = new AbortController();
    setReadFailed(false);
    void invokeReview(JSON.parse(payload), abort.signal).then(result => {
      if (!abort.signal.aborted) setRows(statusRecords(result));
    }, () => { if (!abort.signal.aborted) setReadFailed(true); });
    return () => abort.abort();
  }, [payload, generation]);

  if (!spec || !call) return null;
  const audienceField = spec.fields.audience;
  const isBot = (row: StatusEntity) => statusText(row, audienceField) === 'bot';
  const all = rows?.length ?? 0;
  const bot = rows?.filter(isBot).length ?? 0;
  const counts = { all, human: all - bot, bot };
  const visible = audienceField && audience !== 'all'
    ? rows?.filter(row => isBot(row) === (audience === 'bot')) : rows;
  return <section className="fm-status-comments" aria-label={spec.title} data-audiences={!!audienceField || undefined}>
    <header className="fm-status-detail-label">
      <h3>{spec.title}</h3>
      {write && <Tooltip label={spec.add} side="left"><button type="button" className="fm-ws-action"
        aria-label={spec.add} disabled={busy} onClick={() => setDraft(value => value === undefined ? '' : undefined)}><Plus aria-hidden /></button></Tooltip>}
    </header>
    {audienceField && all > 0 && <div className="fm-status-comment-tabs" role="group" aria-label="Comment audience">
      {audiences.map(tab => <button key={tab.id} type="button" aria-pressed={audience === tab.id} onClick={() => setAudience(tab.id)}>
        {tab.label} <span>{counts[tab.id]}</span>
      </button>)}
    </div>}
    {draft !== undefined && <div className="fm-status-comment-composer">
      <ViewTextArea aria-label={spec.add} value={draft} onChange={event => setDraft(event.target.value)} disabled={busy} autoFocus />
      <button type="button" disabled={!write || !body || busy} onClick={event => {
        if (write && body) setPending({ call: write, label: spec.post, trigger: event.currentTarget, subject, body });
      }}>{spec.post}</button>
      {failed && <p role="alert" className="fm-status-command-error">{description.states.commandFailed?.title}</p>}
    </div>}
    {readFailed && <p role="alert">{spec.failed}</p>}
    {!readFailed && !rows && <p role="status">{spec.loading}</p>}
    {!readFailed && rows?.length === 0 && <p>{spec.empty}</p>}
    {!readFailed && all > 0 && visible?.length === 0 && <p>{audience === 'bot' ? 'No bot comments' : 'No human comments'}</p>}
    {visible?.map((row, index) => <article key={String(readField(row, spec.fields.id) ?? index)}>
      <div><strong>{statusText(row, spec.fields.author)}</strong><small>{statusTimestamp(statusText(row, spec.fields.date), true)}</small>
        {isBot(row) && <small className="fm-status-bot">BOT</small>}</div>
      <p>{statusText(row, spec.fields.body)}</p>
    </article>)}
    {pending && <WorldCommandConfirm
      pending={{ action: { label: pending.label }, title: pending.subject, trigger: pending.trigger, preview: pending.body }}
      onClose={() => setPending(undefined)}
      onConfirm={() => confirm(() => { setDraft(undefined); refresh(n => n + 1); })} />}
  </section>;
}
