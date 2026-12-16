// Orca General → Orca CLI, ccd4592. MIT, Copyright (c) 2026 Lovecast Inc.
import { useEffect, useState, type MouseEvent } from 'react';
import { ArrowsClockwise } from '@phosphor-icons/react';
import { ActionConfirm } from '@elmo/ui/ActionConfirm';
import { SettingsPage, SettingsRow } from '@elmo/ui/SettingsPage';
import './support-settings.css';

const route = '/api/settings/command-line';
const skillRequest = { names: ['orca-cli'] };

type Command = {
  id: string; name: string; command: string; revision: string; commandPath: string | null;
  skillCommand: string | null;
  pathConfigured: boolean; mutable: boolean; canRegister: boolean; managed: boolean;
  state: 'registered' | 'missing' | 'repair' | 'conflict' | 'uninstalled' | 'unavailable';
};
type Inventory = { apps: Command[]; platform: string };
type SkillOperation = { kind: string; path: string; replaceable?: boolean; cleanup?: object[] };
type SkillPlan = { planDigest: string; skills: { name: string; ops: SkillOperation[] }[] };
type SkillResult = { skills: { status: string; ops: { status: string }[] }[] };
type Confirm = {
  action: { label: string }; question: string; preview?: string; trigger: HTMLElement;
  destructive?: boolean; execute: () => Promise<void>;
};
const commandStatus: Record<Command['state'], string> = {
  registered: 'Registered', missing: 'Not registered', repair: 'Needs repair', conflict: 'Path in use',
  uninstalled: 'App not installed', unavailable: 'Registration unavailable',
};

async function read<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, options);
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new Error(data?.message ?? data?.detail ?? 'Command-line tools unavailable');
  return data;
}

function post(body: unknown, signal?: AbortSignal): RequestInit {
  return { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal };
}

async function orca<T>(action: string, args: object, signal?: AbortSignal): Promise<T> {
  const answer = await read<{ ok: boolean; message?: string; result?: { view: T } }>('/api/commands',
    post({ operation: 'invoke', action, arguments: args }, signal));
  if (!answer.ok || !answer.result) throw new Error(answer.message ?? 'Orca CLI unavailable');
  return answer.result.view;
}

export default function CommandLineTools({ app, setup }: { app: string; setup: () => void }) {
  const [inventory, setInventory] = useState<Inventory>();
  const [plan, setPlan] = useState<SkillPlan>();
  const [distros, setDistros] = useState<string[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [confirm, setConfirm] = useState<Confirm>();
  const command = inventory?.apps.find(row => row.id === app);
  const removeCommand = command?.state === 'registered' || command?.canRegister === false;
  const commandAction = removeCommand ? 'Remove' : command?.state === 'repair' ? 'Repair' : 'Register';
  const skillCommand = command?.skillCommand;

  async function refreshCommands(signal?: AbortSignal) {
    const next = await read<Inventory>(route, { signal });
    if (!signal?.aborted) setInventory(next);
  }

  async function refreshSkill(signal?: AbortSignal) {
    const [nextPlan, host] = await Promise.all([
      orca<SkillPlan>('skills.planBundledOrca', skillRequest, signal).catch(() => undefined),
      orca<{ platform: string }>('host.platform', {}, signal).catch(() => undefined),
    ]);
    const wsl = host?.platform === 'win32'
      ? await orca<string[]>('host.wsl.listDistros', {}, signal).catch(() => undefined) : undefined;
    if (!signal?.aborted) { setPlan(nextPlan); setDistros(wsl); }
  }

  useEffect(() => {
    const controller = new AbortController();
    void refreshCommands(controller.signal).catch(reason => {
      if (!controller.signal.aborted) setError(reason.message);
    });
    if (app === 'orca') void refreshSkill(controller.signal);
    return () => controller.abort();
  }, [app]);

  async function run(operation: () => Promise<void>) {
    setBusy(true);
    setError('');
    setNotice('');
    try { await operation(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Action unavailable'); }
    finally { setBusy(false); }
  }

  function register(event: MouseEvent<HTMLButtonElement>, row: Command, remove = false) {
    const label = remove ? 'Remove' : row.state === 'repair' ? 'Repair' : 'Register';
    setConfirm({ action: { label }, question: `${label} “${row.command}” ${remove ? 'from' : 'in'} PATH?`,
      trigger: event.currentTarget, preview: row.commandPath ?? undefined, destructive: remove,
      execute: async () => {
        try {
          await read<Command>(route, post({ app: row.id, action: remove ? 'remove' : 'register', revision: row.revision }));
        } finally { await refreshCommands(); }
      } });
  }

  const ops = plan?.skills.find(skill => skill.name === 'orca-cli')?.ops ?? [];
  const changes = ops.filter(op => !['keep', 'leave'].includes(op.kind) || op.cleanup?.length);
  const replaceable = ops.filter(op => op.replaceable);
  const attention = ops.some(op => op.kind === 'leave');
  const label = changes.length ? (changes.some(op => ['update', 'restore', 'replace'].includes(op.kind)) ? 'Repair' : 'Install')
    : replaceable.length ? 'Replace with Orca’s copy' : null;

  async function install(event: MouseEvent<HTMLButtonElement>) {
    if (!plan || !label) return;
    const trigger = event.currentTarget;
    await run(async () => {
      const force = changes.length ? undefined : replaceable.map(op => op.path);
      const request = { ...skillRequest, force };
      const next = force ? await orca<SkillPlan>('skills.planBundledOrca', request) : plan;
      const locations = changes.length ? changes : replaceable;
      setConfirm({ action: { label }, question: `${label === 'Replace with Orca’s copy' ? 'Replace' : label} CLI skill?`,
        trigger, preview: locations.length === 1 ? locations[0].path : `${locations.length} locations`,
        destructive: !!force,
        execute: async () => {
          try {
            const result = await orca<SkillResult>('skills.executeBundledOrca', { request, planDigest: next.planDigest });
            if (result.skills.some(skill => skill.status !== 'ran' || skill.ops.some(op => ['changed', 'failed'].includes(op.status)))) {
              throw new Error('CLI skill needs attention');
            }
          } finally { await refreshSkill(); }
        } });
    });
  }

  async function copy(value: string) {
    await navigator.clipboard.writeText(value);
    setNotice('Copied');
  }

  return <SettingsPage title={command ? `${command.name.replace(/ CLI$/, '')} CLI` : 'Shell command'} titleId="fm-command-line-heading"
    contentClass="fm-command-line-tools" card>
    {command && <>
      <SettingsRow label="Shell command" description={<>{commandStatus[command.state]}{command.commandPath && <> · <code>{command.commandPath}</code></>}
        {command.state === 'registered' && command.managed && !command.pathConfigured && ' · Outside PATH.'}</>}>
        <span className="fm-support-buttons">
          {command.state === 'uninstalled' && <button type="button" className="fm-overlay-control" onClick={setup}>Setup</button>}
          <button type="button" className="fm-overlay-control fm-settings-icon-button" disabled={busy} aria-label="Refresh CLI status"
            onClick={() => void run(() => refreshCommands())}><ArrowsClockwise aria-hidden /></button>
          {(command.canRegister || command.managed) && <button type="button" className="fm-overlay-control"
            disabled={busy} onClick={event => register(event, command, removeCommand)}>{commandAction}</button>}
        </span>
      </SettingsRow>
      {command.id === 'orca' && <>
        <SettingsRow label="Agent skills" description={`The CLI skill agents read · ${ops.length ? attention ? 'Needs attention' : changes.length ? 'Changes available' : 'Installed' : 'Unavailable'}`}>
          <span className="fm-support-buttons">
            {skillCommand && <button type="button" className="fm-overlay-control" disabled={busy}
              onClick={() => void run(() => copy(skillCommand))}>Copy command</button>}
            <button type="button" className="fm-overlay-control" disabled={busy} onClick={() => void run(() => refreshSkill())}>Re-check</button>
            {label && <button type="button" className="fm-overlay-control" disabled={busy}
              onClick={event => void install(event)}>{label}</button>}
          </span>
        </SettingsRow>
        {!!distros?.length && <SettingsRow label="WSL CLI registration" description={`${distros.join(', ')} · Desktop Orca`} />}
      </>}
    </>}
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {confirm && <ActionConfirm pending={confirm} destructive={confirm.destructive}
      portal={confirm.trigger.closest('dialog') ?? undefined} onClose={() => setConfirm(undefined)} onConfirm={() => {
        setConfirm(undefined);
        void run(confirm.execute);
      }} />}
  </SettingsPage>;
}
