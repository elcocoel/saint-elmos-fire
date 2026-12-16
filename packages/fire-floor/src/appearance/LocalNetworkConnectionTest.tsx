import { useRef, useState } from 'react';
import { CaretDown, CheckCircle } from '@phosphor-icons/react';
import { ActionConfirm } from '@elmo/ui/ActionConfirm';

const storageKey = 'fire.local-network.last-success';
const method = 'permissions.testLocalNetwork';
type Target = { host: string; port: number };
type Success = Target & { testedAt: number };
const failures: Readonly<Record<string, string>> = {
  'invalid-target': 'Enter a local hostname or private address.',
  timeout: 'Connection timed out.',
  refused: 'The port refused the connection.',
  unreachable: 'The target could not be reached.',
  unresolved: 'The hostname could not be resolved.',
  denied: 'macOS blocked Local Network access.',
  failed: 'The connection test failed.',
};

function readSuccess(): Success | undefined {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
    if (saved && typeof saved.host === 'string' && Number.isInteger(saved.port) && Number.isFinite(saved.testedAt)) return saved;
  } catch { /* History is optional. */ }
  return undefined;
}

function targetName({ host, port }: Target) {
  const unwrapped = host.replace(/^\[|\]$/g, '');
  return (unwrapped.includes(':') ? '[' + unwrapped + ']' : unwrapped) + ':' + port;
}

export function LocalNetworkConnectionTest() {
  const [lastSuccess, setLastSuccess] = useState(readSuccess);
  const [host, setHost] = useState(lastSuccess?.host ?? '');
  const [port, setPort] = useState(lastSuccess ? String(lastSuccess.port) : '');
  const [open, setOpen] = useState(false);
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState('');
  const [pending, setPending] = useState<Target>();
  const trigger = useRef<HTMLButtonElement>(null);
  const shell = window.fireShell;
  const available = shell?.capabilities.includes(method) === true;

  async function run(target: Target) {
    if (!shell || !available || testing) return;
    setPending(undefined);
    setTesting(true);
    setError('');
    try {
      const answer: unknown = await shell.send({ type: method, ...target, confirmed: true });
      const reply = answer as (Success & { result: string }) | undefined;
      if (reply?.result === 'connected') {
        const success = { host: reply.host, port: reply.port, testedAt: reply.testedAt };
        setLastSuccess(success);
        try { localStorage.setItem(storageKey, JSON.stringify(success)); } catch { /* History is optional. */ }
      } else setError(failures[reply?.result ?? 'failed'] ?? failures.failed!);
    } catch {
      setError(failures.failed!);
    } finally {
      setTesting(false);
      requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
    }
  }

  return <div className="fm-local-network-test" data-surface-human-only="">
    <button type="button" className="fm-local-network-toggle" aria-expanded={open} aria-controls="fm-local-network-form"
      onClick={() => setOpen(!open)}>
      <span>Test connection
        <small data-verified={!!lastSuccess}>
          {lastSuccess ? <><CheckCircle aria-hidden />Last verified {new Date(lastSuccess.testedAt).toLocaleString()} · {targetName(lastSuccess)}</>
            : 'No successful test saved.'}
        </small>
      </span><CaretDown aria-hidden />
    </button>
    {open && <form id="fm-local-network-form" className="fm-local-network-fields" onSubmit={event => event.preventDefault()}>
      <label>Host<input className="fm-setting-field" value={host} placeholder="192.168.1.20" maxLength={255}
        autoComplete="off" required disabled={testing || !available} onChange={event => setHost(event.target.value)} /></label>
      <label>Port<input type="number" className="fm-setting-field" value={port} placeholder="3000" min={1} max={65535}
        required disabled={testing || !available} onChange={event => setPort(event.target.value)} /></label>
      <button type="submit" className="fm-overlay-control" ref={trigger} disabled={testing || !available || !host.trim() || !port}
        onClick={event => {
          event.preventDefault();
          if (event.nativeEvent.isTrusted && event.currentTarget.form?.reportValidity()) {
            setPending({ host: host.trim(), port: Number(port) });
          }
        }}>
        {testing ? 'Testing…' : 'Test Connection'}</button>
      {error && <span role="status">{error}</span>}
      {!available && <span>Connection testing requires the current Fire desktop app.</span>}
    </form>}
    {pending && trigger.current && <ActionConfirm pending={{ action: { label: 'Test Connection' }, trigger: trigger.current,
      question: `Test the connection to ${targetName(pending)}?`, cancelLabel: 'Cancel' }} destructive={false}
      onClose={() => setPending(undefined)} onConfirm={() => void run(pending)} />}
  </div>;
}
