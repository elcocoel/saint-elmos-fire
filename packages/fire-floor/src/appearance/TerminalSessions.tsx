// Settings › Terminal: Maximum running terminals and Manage sessions, as Orca 1.4.309's desktop has them
// (TerminalLimitSetting.tsx, ManageSessionsSection.tsx and ManageSessionsTable.tsx), in Orca's words and Fire's look.
// Every change goes through a userOnly window command (packages/side-pane/src/terminal-sessions.ts): the user's own
// press sends it, an agent's is refused. Kill, Kill all and Restart ask first, as Orca's dialogs do.
import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';
import { ArrowClockwise, ArrowCounterClockwise, Trash, X } from '@phosphor-icons/react';
import {
  SettingsButton, SettingsControls, SettingsFold, SettingsLine, SettingsNote, SettingsNumber, SettingsOpen, SettingsRow, SettingsTextButton,
} from '@elmo/ui/settings/parts';
import { ActionConfirm } from '@elmo/ui/ActionConfirm';
import { runCommand } from '@elmo/surface/commands';
import { terminalLimitInputMaximum } from '@elmo/orca-terminal/generated/terminal';
import {
  readSeveredDaemon, readTerminalLimit, readTerminalSessions, registerTerminalSessionCommands, SESSION_COMMANDS,
  type ManageSessionRow, type SeveredDaemon, type TerminalLimitStatus,
} from '@elmo/side-pane/terminal-sessions';
import { goToTerminal } from '../terminal-tabs';

const LIMIT_LABEL = 'Maximum running terminals';
const LIMIT_DESCRIPTION = 'Limits Orca terminals across projects on this host.';

/** Orca's terminal limit field: the saved limit, typed and committed on Enter or leaving the field. */
function TerminalLimitRow() {
  const [status, setStatus] = useState<TerminalLimitStatus | null | undefined>(undefined);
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
  const save = async (value: number | null) => {
    if (!status?.editable || value === null || busy) return;
    setBusy(true);
    setFailed(false);
    const answer = await runCommand(SESSION_COMMANDS.setLimit, { maxTerminals: value, daemonNonce: status.daemonNonce });
    setBusy(false);
    const saved = (answer.result as { status?: TerminalLimitStatus } | undefined)?.status;
    if (answer.ok && saved) { setStatus(saved); return; }
    setFailed(true);
    readTerminalLimit().then(setStatus, () => {});
  };
  const unavailable = status === null ? 'This host’s terminal service does not support changing this limit yet.'
    : status?.editable === false && status.source !== 'environment' ? 'Unavailable'
      : status?.source === 'environment'
        ? 'This Orca instance has a terminal limit set by its environment. Remove the override on this host to edit it here.'
        : null;
  const system = status === undefined && !failed ? '…' : (status?.systemPtyLimit?.toLocaleString() ?? 'Unavailable');
  const lines = [LIMIT_DESCRIPTION, `System PTY limit: ${system}`, 'Shared with other terminal apps. This is total capacity, not free slots.', unavailable];
  return <SettingsRow label={LIMIT_LABEL} humanOnly description={<>
    {lines.map(line => line && <SettingsLine key={line}>{line}</SettingsLine>)}
    {status?.savedUnreadable && !failed && <SettingsLine live>
      {`Couldn’t read this host’s saved terminal limit. Using ${status.maxTerminals.toLocaleString()}. Enter a value and press Enter to replace it.`}</SettingsLine>}
    {failed && <SettingsLine live>Couldn’t confirm the terminal limit. Try again.</SettingsLine>}
    {failed && status === undefined && <SettingsTextButton onClick={() => setRetry(value => value + 1)}>Retry</SettingsTextButton>}
  </>}>{({ labelId }) =>
    <SettingsNumber labelledBy={labelId} min={1} max={maximum} step={1} unit="terminals" disabled={!status?.editable || busy}
      placeholder={status === undefined && !failed ? '…' : '—'} value={status?.maxTerminals} resave={status?.savedUnreadable} save={value => void save(value)} />}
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
  return <SettingsFold label="Manage sessions" description="Set the terminal limit, end sessions or restart the terminal service." data-terminal-sessions="">
    <TerminalLimitRow />
    <SettingsRow label={rows ? `Sessions (${count})` : 'Sessions'} humanOnly><SettingsControls>
      <SettingsButton icon={<ArrowClockwise aria-hidden />} label="Refresh" disabled={busy || refreshing} onClick={() => void refresh()} />
      <SettingsButton icon={<Trash aria-hidden />} label="Kill all sessions" disabled={busy || count === 0} onClick={event => ask('killAll', event)} />
      {severed && <SettingsButton icon={<ArrowCounterClockwise aria-hidden />} label="Restart daemon" disabled={busy} onClick={event => ask('restart', event)} />}
    </SettingsControls></SettingsRow>
    {said && <SettingsNote live>{said}</SettingsNote>}
    {!rows ? <SettingsNote live>Loading…</SettingsNote> : !rows.length ? <SettingsNote>No sessions.</SettingsNote>
      : rows.map(row => <SettingsRow key={row.sessionId} data-session-handle={row.handle} label={row.workspace}
        description={<><code title={row.sessionId}>{row.sessionId}</code> · {row.state}</>}>
        <SettingsControls>
          <SettingsOpen label={`Go to terminal ${row.workspace}`} onOpen={() => { if (goToTerminal(row.handle)) closeSettings?.(); }} />
          <SettingsButton humanOnly icon={<X aria-hidden />} label={`Kill session ${row.sessionId}`} disabled={busy} onClick={event => ask('kill', event, row)} />
        </SettingsControls>
      </SettingsRow>)}
    {pending && copy && <ActionConfirm portal={pending.trigger.closest('dialog[open]') as HTMLElement | null ?? undefined}
      pending={{ action: { label: copy.label }, trigger: pending.trigger, question: `${copy.title} ${copy.question}`, cancelLabel: 'Cancel' }}
      onClose={() => setPending(null)} onConfirm={event => void confirm(event)} />}
  </SettingsFold>;
}
