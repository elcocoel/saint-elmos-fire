import { useEffect, useRef, useState } from 'react';
import { ActionConfirm } from '@elmo/ui/ActionConfirm';
import { useDismiss } from '@elmo/ui/dismiss';
import { invokeViewCommand } from './view-command';
import { readField, type TerminalResultBinding } from './list-with-details';

type QuickCommand = { id: string; label: string; command: string; enter: boolean };
function commandsIn(result: unknown, workspace?: string): QuickCommand[] {
  const rows = readField(result, 'terminalQuickCommands');
  if (!Array.isArray(rows)) return [];
  const repo = workspace?.split('::')[0];
  return rows.flatMap(row => {
    if (!row || typeof row !== 'object' || row.action && row.action !== 'terminal-command' ||
      typeof row.id !== 'string' || typeof row.label !== 'string' || typeof row.command !== 'string' ||
      !row.command || new TextEncoder().encode(JSON.stringify(row.command)).length > 60 * 1024) return [];
    if (row.scope?.type === 'repo' ? !repo || row.scope.repoId !== repo : row.scope && row.scope.type !== 'global') return [];
    return [{ id: row.id, label: row.label, command: row.command, enter: row.appendEnter === true }];
  });
}

export function TerminalQuickCommands({ home, workspace, handle, binding, close }: {
  home: string; workspace?: string; handle: string; binding: Pick<TerminalResultBinding, 'send'>; close: () => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const [rows, setRows] = useState<QuickCommand[]>();
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [pending, setPending] = useState<{ command: QuickCommand; trigger: HTMLButtonElement }>();
  useDismiss(true, close, [panel], { outside: false });
  useEffect(() => {
    const abort = new AbortController();
    void invokeViewCommand('terminals.quickCommands', undefined, {}, abort.signal)
      .then(result => { if (!abort.signal.aborted) setRows(commandsIn(result, workspace)); },
        () => { if (!abort.signal.aborted) setError('Quick commands unavailable.'); });
    return () => abort.abort();
  }, [workspace]);
  async function run(command: QuickCommand) {
    const answer = await invokeViewCommand(binding.send, { home, kind: 'terminal', id: handle },
      { text: command.command, enter: command.enter });
    if (readField(answer, 'send.accepted') !== true) throw new Error('The terminal refused the command.');
    close();
  }
  return <div className="fm-terminal-quick-commands" role="region" aria-label="Quick Commands" ref={panel} data-surface-human-only="">
    <label>Quick Commands<input autoFocus type="search" aria-label="Search quick commands" value={query}
      onChange={event => setQuery(event.currentTarget.value)} /></label>
    <button type="button" className="fm-overlay-control" onClick={close}>Close</button>
    <div className="fm-terminal-quick-command-results">
      {rows?.filter(row => row.label.toLowerCase().includes(query.trim().toLowerCase())).map(row =>
        <button type="button" className="fm-overlay-control" key={row.id} onClick={event => setPending({ command: row, trigger: event.currentTarget })}>{row.label}</button>)}
      {!rows?.length && !error && <p role="status">{rows ? 'No terminal commands.' : 'Reading quick commands…'}</p>}
      {error && <p role="alert">{error}</p>}
    </div>
    {pending && <ActionConfirm portal={pending.trigger.closest('dialog') ?? undefined} destructive={false}
      pending={{ action: { label: pending.command.enter ? 'Run Command' : 'Insert Command' }, title: pending.command.label,
        preview: pending.command.command, trigger: pending.trigger, cancelLabel: 'Cancel' }} onClose={() => setPending(undefined)}
      onConfirm={event => {
        if (!event.nativeEvent.isTrusted) return;
        setPending(undefined);
        void run(pending.command).catch(error => setError(error instanceof Error ? error.message : 'Could not send the command.'));
      }} />}
  </div>;
}
