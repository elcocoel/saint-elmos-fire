// Settings › Terminal: Maximum running terminals and Manage sessions, as Orca 1.4.309's desktop has them
// (TerminalLimitSetting.tsx, ManageSessionsSection.tsx and ManageSessionsTable.tsx), in Orca's words and Fire's look.
// Every change goes through a userOnly window command (packages/side-pane/src/terminal-sessions.ts): the user's own
// press sends it, an agent's is refused. Kill, Kill all and Restart ask first, as Orca's dialogs do.
import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';
import { ArrowClockwise, ArrowCounterClockwise, Trash, X } from '@phosphor-icons/react';
import { SettingsFoldLabel, SettingsRow } from '@elmo/ui/SettingsPage';
import { DisclosureSummary } from '@elmo/ui/DisclosureSummary';
import { ActionConfirm } from '@elmo/ui/ActionConfirm';
import { runCommand } from '@elmo/surface/commands';
import { terminalLimitDraftValue, terminalLimitInputMaximum } from '@elmo/orca-terminal/generated/terminal';
import {
  readSeveredDaemon, readTerminalLimit, readTerminalSessions, registerTerminalSessionCommands, SESSION_COMMANDS,
  type ManageSessionRow, type SeveredDaemon, type TerminalLimitStatus,
} from '@elmo/side-pane/terminal-sessions';
import { goToTerminal } from '../terminal-tabs';

const LIMIT_LABEL = 'Maximum running terminals';
const LIMIT_DESCRIPTION = 'Limits your running terminals across projects on this host.';

/** Orca's terminal limit field: the saved limit, typed and committed on Enter or leaving the field. */
export function TerminalLimitRow() {
  const [status, setStatus] = useState<TerminalLimitStatus | null | undefined>(undefined);
  const [draft, setDraft] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let live = true;
    setStatus(undefined);
    setFailed(false);
    readTerminalLimit().then(value => { if (live) setStatus(value); }, () => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [retry]);
  const maximum = terminalLimitInputMaximum(status?.systemPtyLimit ?? null);
  const commit = async () => {
    if (!status?.editable || draft === null || busy) return;
    const value = terminalLimitDraftValue(draft, maximum);
    if (value === null || (value === status.maxTerminals && !status.savedUnreadable)) { setDraft(null); return; }
    setBusy(true);
    setFailed(false);
    const answer = await runCommand(SESSION_COMMANDS.setLimit, { maxTerminals: value, daemonNonce: status.daemonNonce });
    setBusy(false);
    const saved = (answer.result as { status?: TerminalLimitStatus } | undefined)?.status;
    if (answer.ok && saved) { setStatus(saved); setDraft(null); return; }
    setFailed(true);
    readTerminalLimit().then(setStatus, () => {});
  };
  const unavailable = status === null ? 'This host’s terminal service does not support changing this limit yet.'
    : status?.editable === false && status.source !== 'environment' ? 'Unavailable'
      : status?.source === 'environment'
        ? 'This Orca instance has a terminal limit set by its environment. Remove the override on this host to edit it here.'
        : null;
  const system = status === undefined && !failed ? '…' : (status?.systemPtyLimit?.toLocaleString() ?? 'Unavailable');
  return <SettingsRow label={LIMIT_LABEL} labelId="fm-terminal-limit-label" description={<>
    <span className="fm-settings-list-value">{LIMIT_DESCRIPTION}</span>
    <span className="fm-settings-list-value">{`System PTY limit: ${system}`}</span>
    <span className="fm-settings-list-value">Shared with other terminal apps. This is total capacity, not free slots.</span>
    {unavailable && <span className="fm-settings-list-value">{unavailable}</span>}
    {status?.savedUnreadable && !failed && <span className="fm-settings-list-value" role="status">
      {`Couldn’t read this host’s saved terminal limit. Using ${status.maxTerminals.toLocaleString()}. Enter a value and press Enter to replace it.`}</span>}
    {failed && <span className="fm-settings-list-value" role="status">Couldn’t confirm the terminal limit. Try again.</span>}
    {failed && status === undefined && <button type="button" className="fm-overlay-control" onClick={() => setRetry(value => value + 1)}>Retry</button>}
  </>}>
    <span className="fm-terminal-limit">
      <input type="number" inputMode="numeric" className="fm-setting-number" aria-labelledby="fm-terminal-limit-label"
        data-surface-human-only="" min={1} max={maximum} step={1} disabled={!status?.editable || busy}
        placeholder={status === undefined && !failed ? '…' : '—'}
        value={draft ?? (status ? String(status.maxTerminals) : '')}
        onChange={event => { setDraft(event.target.value); setFailed(false); }}
        onBlur={() => void commit()}
        onKeyDown={event => {
          if (event.key === 'Enter') { event.preventDefault(); void commit(); }
          if (event.key === 'Escape') { setDraft(null); setFailed(false); }
        }} />
      <span>terminals</span>
    </span>
  </SettingsRow>;
}

type Pending =
  | { kind: 'kill'; row: ManageSessionRow; trigger: HTMLElement }
  | { kind: 'killAll' | 'restart'; trigger: HTMLElement };

const COPY = {
  kill: (row: ManageSessionRow) => ({ title: 'Kill this session?', label: 'Kill session',
    question: `Force-quits ${row.workspace}. Any unsaved work in that pane is lost. This can't be undone.` }),
  killAll: () => ({ title: 'Kill all terminal sessions?', label: 'Kill all sessions',
    question: 'Ends every terminal session and its agents, including ones with no open tab. Unsaved work is lost.' }),
  restart: () => ({ title: 'Restart the terminal service?', label: 'Restart',
    question: 'Open terminals and agents will restart. Terminals on remote hosts are not affected.' }),
};

/** Orca's Manage sessions: every terminal, Kill one, Kill all, and Restart daemon when Orca says it is severed. */
export function ManageSessions({ closeSettings }: { closeSettings?: () => void }) {
  const [rows, setRows] = useState<ManageSessionRow[] | null>(null);
  const [severed, setSevered] = useState<SeveredDaemon | null>(null);
  const [refreshing, setRefreshing] = useState(true);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const [said, setSaid] = useState('');
  const mounted = useRef(true);
  // The four changes' window commands, while Settings › Terminal shows (each the user's own; the limit row's too).
  useEffect(() => registerTerminalSessionCommands(), []);
  useEffect(() => () => { mounted.current = false; }, []);
  const say = useCallback((text: string) => setSaid(text), []);
  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      const [sessions, daemon] = await Promise.all([readTerminalSessions(), readSeveredDaemon().catch(() => null)]);
      if (!mounted.current) return;
      setRows(sessions);
      setSevered(daemon);
    } catch {
      if (mounted.current) { setRows(current => current ?? []); say('Couldn’t load sessions.'); }
    } finally {
      if (mounted.current) setRefreshing(false);
    }
  }, [say]);
  useEffect(() => { void refresh(); }, [refresh]);
  const ask = (next: Pending['kind'], event: MouseEvent<HTMLElement>, row?: ManageSessionRow) => {
    const trigger = event.currentTarget;
    setPending(next === 'kill' && row ? { kind: 'kill', row, trigger } : { kind: next as 'killAll' | 'restart', trigger });
  };
  const confirm = async (event: MouseEvent<HTMLButtonElement>) => {
    if (!pending || !event.nativeEvent.isTrusted) return;
    const asked = pending;
    setPending(null);
    setBusy(true);
    const answer = asked.kind === 'kill' ? await runCommand(SESSION_COMMANDS.kill, { handle: asked.row.handle })
      : asked.kind === 'killAll' ? await runCommand(SESSION_COMMANDS.killAll, {})
        : await runCommand(SESSION_COMMANDS.restartDaemon, {});
    if (!mounted.current) return;
    setBusy(false);
    const said = (answer.result as { said?: string } | undefined)?.said;
    say(answer.ok ? said ?? '' : asked.kind === 'kill' ? 'Couldn’t kill session — it may already be gone.'
      : asked.kind === 'killAll' ? 'Couldn’t finish terminal cleanup.' : 'Couldn’t restart the terminal service.');
    void refresh();
  };
  const copy = pending ? (pending.kind === 'kill' ? COPY.kill(pending.row) : COPY[pending.kind]()) : null;
  const count = rows?.length ?? 0;
  return <details className="fm-terminal-more" data-terminal-sessions="">
    <DisclosureSummary><SettingsFoldLabel label="Manage sessions"
      description="Recover from a frozen or misbehaving terminal by killing sessions or restarting the underlying daemon." /></DisclosureSummary>
    <div className="fm-settings-row fm-ssh-host-row fr-row">
      <div className="fm-settings-copy"><span>{rows ? `Sessions (${count})` : 'Sessions'}</span></div>
      <span className="fm-terminal-sessions-actions">
        <button type="button" className="fm-overlay-control" aria-label="Refresh" data-surface-human-only=""
          disabled={busy || refreshing} onClick={() => void refresh()}><ArrowClockwise aria-hidden /></button>
        <button type="button" className="fm-overlay-control" aria-label="Kill all sessions" data-surface-human-only=""
          disabled={busy || count === 0} onClick={event => ask('killAll', event)}><Trash aria-hidden /></button>
        {severed && <button type="button" className="fm-overlay-control" aria-label="Restart daemon" data-surface-human-only=""
          disabled={busy} onClick={event => ask('restart', event)}><ArrowCounterClockwise aria-hidden /></button>}
      </span>
    </div>
    {said && <p className="fm-ssh-apply-note" role="status">{said}</p>}
    {!rows ? <p className="fm-ssh-empty" role="status">Loading…</p>
      : !rows.length ? <p className="fm-ssh-empty">No sessions.</p>
        : rows.map(row => <div className="fm-settings-row fm-ssh-host-row fr-row" key={row.sessionId} data-session-handle={row.handle}>
          <button type="button" className="fm-settings-copy fm-terminal-session-go" aria-label={`Go to terminal ${row.workspace}`}
            onClick={() => { if (goToTerminal(row.handle)) closeSettings?.(); }}>
            <span>{row.workspace}</span>
            <span className="fm-settings-list-value"><code title={row.sessionId}>{row.sessionId}</code> · {row.state}</span>
          </button>
          <button type="button" className="fm-overlay-control" aria-label={`Kill session ${row.sessionId}`} data-surface-human-only=""
            disabled={busy} onClick={event => ask('kill', event, row)}><X aria-hidden /></button>
        </div>)}
    {pending && copy && <ActionConfirm portal={pending.trigger.closest('dialog[open]') as HTMLElement | null ?? undefined}
      pending={{ action: { label: copy.label }, trigger: pending.trigger, question: `${copy.title} ${copy.question}`, cancelLabel: 'Cancel' }}
      onClose={() => setPending(null)} onConfirm={event => void confirm(event)} />}
  </details>;
}
