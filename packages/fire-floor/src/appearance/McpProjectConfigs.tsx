import { useEffect, useState } from 'react';
import { CheckCircle, WarningCircle } from '@phosphor-icons/react';
import { SettingsBadge, SettingsLine, SettingsNote, SettingsRefresh, SettingsRow } from '@elmo/ui/settings/parts';
import { SettingsRows, type SettingRow } from '@elmo/ui/settings/described';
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

  const files = (configs ?? []).flatMap((file): SettingRow[] => [
    { kind: 'actions', id: file.path, name: file.label, lead: file.status === 'valid' ? <CheckCircle aria-hidden /> : <WarningCircle aria-hidden />,
      mark: <SettingsBadge muted>{countLabel(file)}</SettingsBadge>,
      help: <><code>{file.path}</code>{file.line && file.column ? <SettingsLine>Line {file.line} · column {file.column}</SettingsLine>
        : file.error && !file.error.startsWith('Invalid ') && <SettingsLine>{file.error}</SettingsLine>}</>, actions: [
        file.canReveal && { verb: 'Reveal', called: `Reveal ${file.path}`, off: revealing, userOnly: true,
          run: event => setPending({ path: file.path, trigger: event.currentTarget }) },
      ] },
    ...file.servers.map((server): SettingRow => ({ kind: 'status', id: file.path + server.name, name: server.name,
      mark: <SettingsBadge muted>{server.transport}</SettingsBadge>, help: server.issue, value: server.status })),
  ]);
  return <section aria-label="MCP Configs">
    <SettingsRow label="MCP Configs"><SettingsRefresh label="Refresh MCP configs" disabled={loading} onRefresh={() => setRefresh(value => value + 1)} /></SettingsRow>
    {problem && <SettingsNote tone="error">{problem}</SettingsNote>}
    <SettingsRows rows={files} />
    {configs ? !configs.length && <SettingsNote live>No MCP configs</SettingsNote> : !problem && <SettingsNote live>Checking MCP configs…</SettingsNote>}
    {pending && <ActionConfirm pending={{ action: { label: 'Reveal' }, title: pending.path, trigger: pending.trigger, cancelLabel: 'Cancel' }}
      portal={pending.trigger.closest('dialog') ?? undefined} destructive={false} onClose={() => setPending(undefined)} onConfirm={() => {
        pending.trigger.focus({preventScroll:true});
        setPending(undefined);
        void reveal(pending.path);
      }} />}
  </section>;
}
