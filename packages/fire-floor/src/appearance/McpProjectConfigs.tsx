import { useEffect, useState } from 'react';
import { ArrowClockwise, CheckCircle, WarningCircle } from '@phosphor-icons/react';
import { ActionConfirm } from '@elmo/ui/ActionConfirm';

type ConfigFile = {
  path: string;
  label: string;
  status: 'valid' | 'invalid' | 'unreadable' | 'missing';
  canReveal: boolean;
  error?: string;
  line?: number;
  column?: number;
  servers: { name: string; transport: 'stdio' | 'http' | 'unknown'; status: 'enabled' | 'disabled' | 'invalid'; issue?: string }[];
};

function countLabel(file: ConfigFile) {
  if (file.status === 'unreadable') return 'Unreadable';
  if (file.status === 'invalid') return file.error?.startsWith('Invalid ') ? file.error.slice(0, -1) : 'Invalid config';
  if (!file.servers.length) return 'No servers';
  return file.servers.length === 1 ? '1 server' : `${file.servers.length} servers`;
}

export function McpProjectConfigs({ workspace, apps, revision }: { workspace: string; apps: string; revision: number }) {
  const [configs, setConfigs] = useState<ConfigFile[]>();
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [problem, setProblem] = useState('');
  const [revealing, setRevealing] = useState(false);
  const [pending, setPending] = useState<{ path: string; trigger: HTMLButtonElement }>();
  useEffect(() => {
    const controller = new AbortController();
    setProblem('');
    setLoading(true);
    const query = new URLSearchParams({ workspace, apps });
    void fetch('/api/mcp/project-configs?' + query, { signal: controller.signal }).then(async response => {
      if (!response.ok) throw new Error();
      const result = await response.json() as { configs: ConfigFile[] };
      if (!controller.signal.aborted) setConfigs(result.configs.filter(config => config.status !== 'missing'));
    }).catch(() => {
      if (!controller.signal.aborted) {
        setConfigs(undefined);
        setProblem('MCP config inspection is unavailable.');
      }
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [workspace, apps, revision, refresh]);

  async function reveal(path: string) {
    setRevealing(true);
    setProblem('');
    try {
      const response = await fetch('/api/orca/workspace-file/open?' + new URLSearchParams({workspace}), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path, how: 'reveal' }),
      });
      if (!response.ok || !(await response.json()).ok) throw new Error();
    } catch {
      setProblem('Could not reveal this config.');
    } finally {
      setRevealing(false);
    }
  }

  return <section className="fm-mcp-configs" aria-labelledby="fm-mcp-configs">
    <header className="fm-mcp-config-header">
      <h3 id="fm-mcp-configs">MCP Configs</h3>
      <button type="button" className="fm-overlay-control" disabled={loading} aria-label="Refresh MCP configs"
        onClick={() => setRefresh(value => value + 1)}><ArrowClockwise aria-hidden /></button>
    </header>
    {problem && <p role="alert">{problem}</p>}
    {configs ? configs.length ? configs.map(file => <article key={file.path} aria-label={file.label}>
      <div className="fm-mcp-config-heading">
        {file.status === 'valid' ? <CheckCircle aria-hidden /> : <WarningCircle aria-hidden />}
        <strong>{file.label}</strong>
        <code>{file.path}</code>
        <span className="fm-mcp-config-status">{countLabel(file)}</span>
        {file.canReveal && <button type="button" className="fm-overlay-control" disabled={revealing} data-surface-human-only=""
          aria-label={`Reveal ${file.path}`} onClick={event => setPending({path:file.path,trigger:event.currentTarget})}>Reveal</button>}
      </div>
      {file.line && file.column ? <p className="fm-mcp-config-error">Line {file.line} · column {file.column}</p>
        : file.error && !file.error.startsWith('Invalid ') && <p className="fm-mcp-config-error">{file.error}</p>}
      {!!file.servers.length && <ul>
        {file.servers.map(server => <li key={server.name}>
          <strong>{server.name}</strong><span className="fm-mcp-config-status">{server.transport}</span>
          {server.issue && <span className="fm-mcp-config-error">{server.issue}</span>}
          <span className="fm-mcp-config-state">{server.status}</span>
        </li>)}
      </ul>}
    </article>) : <p role="status">No MCP configs</p>
    : !problem && <p role="status">Checking MCP configs…</p>}
    {pending && <ActionConfirm pending={{ action: { label: 'Reveal' }, title: pending.path, trigger: pending.trigger, cancelLabel: 'Cancel' }}
      portal={pending.trigger.closest('dialog') ?? undefined} destructive={false} onClose={() => setPending(undefined)} onConfirm={() => {
        pending.trigger.focus({preventScroll:true});
        setPending(undefined);
        void reveal(pending.path);
      }} />}
  </section>;
}
