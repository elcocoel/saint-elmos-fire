import { useRef, useState } from 'react';
import { SettingsButton, SettingsControls, SettingsField, SettingsFold, SettingsNote, SettingsRow } from '@elmo/ui/settings/parts';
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

  const off = testing || !available;
  return <SettingsFold label="Test connection" humanOnly description={lastSuccess
    ? `Last verified ${new Date(lastSuccess.testedAt).toLocaleString()} · ${targetName(lastSuccess)}` : 'No successful test saved.'}>
    <SettingsRow label="Host and port" description="A local hostname or private address." onSubmit={event => event.preventDefault()}>
      <SettingsControls>
        <SettingsField label="Host" value={host} placeholder="192.168.1.20" maxLength={255} autoComplete="off" required disabled={off}
          onChange={event => setHost(event.target.value)} />
        <SettingsField label="Port" type="number" value={port} placeholder="3000" min={1} max={65535} required disabled={off}
          onChange={event => setPort(event.target.value)} />
        <SettingsButton type="submit" ref={trigger} trusted disabled={off || !host.trim() || !port} onClick={event => {
          event.preventDefault();
          if (event.currentTarget.form?.reportValidity()) setPending({ host: host.trim(), port: Number(port) });
        }}>{testing ? 'Testing…' : 'Test Connection'}</SettingsButton>
      </SettingsControls>
    </SettingsRow>
    {error && <SettingsNote tone="error">{error}</SettingsNote>}
    {!available && <SettingsNote>Connection testing requires the current Fire desktop app.</SettingsNote>}
    {pending && trigger.current && <ActionConfirm pending={{ action: { label: 'Test Connection' }, trigger: trigger.current,
      question: `Test the connection to ${targetName(pending)}?`, cancelLabel: 'Cancel' }} destructive={false}
      onClose={() => setPending(undefined)} onConfirm={() => void run(pending)} />}
  </SettingsFold>;
}
