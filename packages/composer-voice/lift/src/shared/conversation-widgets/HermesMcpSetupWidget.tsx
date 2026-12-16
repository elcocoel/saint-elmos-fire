"use client";
import { useEffect, useRef, useState } from 'react';
import { runMcpSetup, type McpSetupOutcome, type McpSetupRequest, type NativeMcpOperation } from "./hermes-mcp-setup";

export function HermesMcpSetupWidget({ request, operation, onAnswer }: {
  request: McpSetupRequest;
  operation: NativeMcpOperation;
  onAnswer: (answer: string, values: Record<string, string[]>) => Promise<void> | void;
}) {
  const [entry, setEntry] = useState<any>(undefined);
  const [env, setEnv] = useState<Record<string, string>>({});
  const [url, setUrl] = useState('');
  const [command, setCommand] = useState('');
  const [advanced, setAdvanced] = useState('');
  const [authorization, setAuthorization] = useState('');
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const cancelled = useRef(false);
  const flow = useRef('');
  const answering = useRef(false);
  useEffect(() => {
    if (request.action !== 'install') return;
    let active = true;
    operation('catalog', {}).then(result => {
      if (active) setEntry(result.entries?.find((item: any) => item.name === request.server) ?? null);
    }).catch(error => { if (active) setError(String(error.message)); });
    return () => { active = false; };
  }, [request.server, request.action]);
  async function reply(outcome: McpSetupOutcome) {
    if (answering.current) return;
    answering.current = true;
    try {
      const answer = JSON.stringify(outcome);
      await onAnswer(answer, { result: [answer] });
    } catch (error) {
      answering.current = false;
      setError(String((error as Error).message));
    }
  }
  async function accept() {
    if (working) return;
    cancelled.current = false;
    setWorking(true); setError('');
    try {
      const config = url || command || advanced ? {
        ...(advanced ? JSON.parse(advanced) : {}), ...(url ? { url } : {}), ...(command ? { command } : {}),
      } : undefined;
      const outcome = await runMcpSetup(request, operation, {
        env, config, onAuthorization: setAuthorization,
        onFlow: id => { flow.current = id; }, cancelled: () => cancelled.current,
      });
      if (!cancelled.current) await reply(outcome);
    } catch (error) {
      if (!cancelled.current) {
        const detail = String((error as Error).message);
        setError(detail);
        await reply({ server: request.server, status: 'error', detail });
      }
    } finally { setWorking(false); }
  }
  async function decline() {
    cancelled.current = true;
    if (flow.current) {
      try { await operation('cancel', { flow_id: flow.current }); }
      catch (error) { setError(String((error as Error).message)); }
    }
    await reply({ server: request.server, status: 'declined' });
  }
  const control = 'border border-[var(--border)] bg-[var(--bg-primary)] px-[var(--space-3)] py-[var(--space-2)] text-[var(--text-primary)]';
  return <section className="border-b border-ost-straw bg-ost-fog px-[var(--space-6)] py-[var(--space-3)]" data-widget-body="hermes-mcp-setup">
    <p className="font-display text-label uppercase tracking-label">Hermes · {request.action} {request.server}</p>
    <p className="mt-[var(--space-2)] font-body text-body-sm">{request.reason}</p>
    <form className="mt-[var(--space-3)] flex flex-col gap-[var(--space-2)]" onSubmit={event => { event.preventDefault(); void accept(); }}>
      {(entry?.required_env ?? []).map((field: any) => <label key={field.name}>
        {field.description || field.name}
        <input className={control} type="password" autoComplete="off" required={field.required}
          aria-label={field.name} value={env[field.name] ?? ''} disabled={working}
          onChange={event => setEnv({ ...env, [field.name]: event.target.value })} />
      </label>)}
      {request.action === 'install' && <details open={entry === null}>
        <summary>Use an MCP endpoint or command</summary>
        <div className="mt-[var(--space-2)] flex flex-col gap-[var(--space-2)]">
          <label>MCP URL<input className={control} value={url} disabled={working} onChange={event => setUrl(event.target.value)} /></label>
          <label>Command<input className={control} value={command} disabled={working} onChange={event => setCommand(event.target.value)} /></label>
          <details><summary>Additional native configuration</summary>
            <textarea className={control} aria-label="Additional native configuration JSON" value={advanced} disabled={working} onChange={event => setAdvanced(event.target.value)} />
          </details>
        </div>
      </details>}
      {authorization && <a className="text-[var(--accent)] underline" href={authorization} target="_blank" rel="noreferrer">Open Hermes authorization</a>}
      {working && <p role="status">Waiting for Hermes{authorization ? ' authorization' : ''}…</p>}
      {error && <p role="alert">{error}</p>}
      <div className="flex gap-[var(--space-2)]">
        <button className={control} type="submit" disabled={working}>{request.action}</button>
        <button className={control} type="button" onClick={() => void decline()}>{working ? 'Cancel' : 'Decline'}</button>
      </div>
    </form>
  </section>;
}
