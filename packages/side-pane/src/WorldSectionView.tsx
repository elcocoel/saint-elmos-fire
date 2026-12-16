'use client';

import { useEffect, useState } from 'react';
import { ArrowClockwise, CaretRight, DotsThree, File, Folder, MagnifyingGlass } from '@phosphor-icons/react';
import { WorldCommandConfirm } from './WorldCommandConfirm';
import { asksBeforeAction } from '@elmo/ui/deletion-preferences';
import type { HomeSectionViewProps } from './HomeSections';

type Ref = { home: string; kind: string; id: string };
type Fields = Record<string, unknown>;
type Entity = { ref: Ref; entity: Fields };
type World = { entities: Entity[]; unavailable: { status: number }[] };
type Binding = {
  label: string;
  target: 'row' | 'workspace' | 'chat' | 'none';
  arguments?: (row: Fields, context: HomeSectionViewProps) => Fields | null;
};
type Command = { name: string; family: string; target: string; effect: 'read' | 'write' | 'destructive';
  confirm: 'none' | 'human'; support: { state: string }; subscribe?: unknown };
type Result = { ok: boolean; result?: { view?: { chat?: string }; status?: number }; code?: string };
type Row = { item: Entity; title: string; detail?: string; path?: string[]; group?: string };

export type WorldSectionSpec = {
  kinds: readonly string[];
  groups: Readonly<Record<string, string>>;
  families: readonly string[];
  commandPrefixes?: readonly string[];
  chat?: boolean;
  workspace?: boolean;
  repo?: boolean;
  selectRows?: (items: readonly Entity[], workspace?: HomeSectionViewProps['workspace']) => readonly Entity[];
  detail?: (item: Entity) => string | undefined;
  actions?: Readonly<Record<string, Binding>>;
  empty: string;
  unavailable?: string;
};

const FALLBACK_NAMES: Readonly<Record<string, string>> = {
  workspace: 'Workspace', hostTab: 'Browser tab', hostedWorkItem: 'Task', hostedReview: 'Pull request',
  automation: 'Automation', automationRun: 'Run', run: 'Run', task: 'Task', dispatch: 'Dispatch', worker: 'Worker',
  notice: 'Notice', hostNotice: 'Notification', orcaCapability: 'Artifact library', skillCatalog: 'Skill',
  file: 'File', gitStatus: 'Working tree', vaultRecord: 'Saved session', workspacePort: 'Port',
  githubRepository: 'GitHub', gitlabConnection: 'GitLab', linearConnection: 'Linear', jiraConnection: 'Jira',
};

const present = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';
const words = (value: unknown): string | undefined => {
  if (!present(value) || /^(\{|\[|https?:\/\/|file:|\/|[A-Z]:\\)/i.test(value)) return undefined;
  if (/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value)) return undefined;
  return value.replace(/([\p{L}\d])([A-Z])/gu, '$1 $2')
    .replace(/[-_](?=[a-z])/g, ' ').replace(/^./, (c) => c.toUpperCase());
};
const usableName = (value: unknown) => present(value) && words(value) ? value.trim() : undefined;
const splitPath = (value: unknown): string[] => present(value) ? value.split(/[\\/]/).filter(Boolean) : [];

function rowsFor(item: Entity): Row[] {
  const row = item.entity;
  const kind = item.ref.kind;
  if (kind === 'account') {
    return [{ item, title: usableName(row.provider) ?? 'Account', detail: row.active ? 'Signed in' : 'Signed out' }];
  }
  if (kind === 'appSettings') {
    return Object.entries(row.values ?? {}).flatMap(([key, value]) => {
      const title = words(key);
      const detail = typeof value === 'boolean' ? (value ? 'On' : 'Off') : words(value);
      return title && detail ? [{ item, title, detail }] : [];
    });
  }
  if (kind === 'usagePool') {
    return (Array.isArray(row.windows) ? row.windows : []).flatMap((window: Fields) => {
      const title = words(window.name);
      return title && typeof window.usedPercent === 'number' ? [
        { item, title, detail: `${Math.round(window.usedPercent)}% used` },
      ] : [];
    });
  }
  if (kind === 'item' && typeof row.text === 'string' && row.text.trim()) {
    return [{ item, title: row.text.trim().split('\n', 1)[0].slice(0, 180), detail: words(row.role) }];
  }
  if (kind === 'skillCatalog') {
    return (Array.isArray(row.skills) ? row.skills : []).flatMap((skill: Fields) => {
      const title = usableName(skill.name);
      return title ? [{ item, title, detail: skill.installed === true ? 'Installed' : 'Available' }] : [];
    });
  }
  if (kind === 'orcaCapability') {
    return [{ item, title: 'Artifact library', detail: 'Requires desktop Orca' }];
  }
  if (kind === 'gitStatus') {
    const changes = Array.isArray(row.entries) ? row.entries : [];
    return changes.flatMap((change: Fields) => {
      const path = splitPath(change.path ?? change.relativePath);
      if (!path.length) return [];
      return [{ item, title: path[path.length - 1], detail: words(change.status), path,
        group: change.area === 'staged' ? 'Staged' : 'Changes' }];
    });
  }

  const path = kind === 'file' ? splitPath(row.relativePath) : [];
  const title = [row.title, row.name, row.displayName, row.objective, row.label, row.basename, row.summary]
    .map(usableName).find(Boolean) ?? (kind === 'workspacePort' && typeof row.port === 'number'
      ? `Port ${row.port}` : FALLBACK_NAMES[kind] ?? 'Item');
  const status = [row.status, row.state, row.phase, row.outcome].map(words).find(Boolean);
  const provider = words(row.provider ?? row.agent ?? row.sourceKind);
  const detail = status ?? (typeof row.enabled === 'boolean' ? (row.enabled ? 'Enabled' : 'Paused') : undefined)
    ?? (typeof row.installed === 'boolean' ? (row.installed ? 'Installed' : 'Available') : undefined)
    ?? (typeof row.connected === 'boolean' ? (row.connected ? 'Connected' : 'Connect an account') : undefined)
    ?? provider;
  return [{ item, title, detail, ...(path.length ? { path } : {}) }];
}

async function json<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(path, options);
  if (!response.ok) throw new Error('Unavailable');
  return response.json() as Promise<T>;
}

export function commandsFor(commands: readonly Command[], spec: WorldSectionSpec, props: HomeSectionViewProps, row?: Row) {
  return commands.flatMap((command) => {
    const binding = spec.actions?.[command.name];
    if (!binding || !spec.families.includes(command.family) || command.support.state !== 'supported') return [];
    if (binding.target === 'row' && row?.item.ref.kind !== command.target) return [];
    if (binding.target !== 'row' && row) return [];
    if (binding.target === 'workspace' && command.target !== 'workspace') return [];
    if (binding.target === 'chat' && command.target !== 'chat') return [];
    const context = binding.target === 'workspace' ? props.workspace?.id : binding.target === 'chat' ? props.chatId : null;
    if (['workspace', 'chat'].includes(binding.target) && !context) return [];
    if (binding.target === 'none' && command.target !== 'none') return [];
    const target = binding.target === 'row' ? row?.item.ref
      : context ? { home: props.home.id, kind: command.target, id: context } : undefined;
    const args = binding.arguments ? binding.arguments(row?.item.entity ?? {}, props) : {};
    return args === null ? [] : [{ command, target, arguments: args, label: binding.label }];
  });
}

/** Discovery drives the section’s catalog. Only typed bindings can invoke a command. */
function sectionCommands(commands: readonly Command[], spec: WorldSectionSpec, props: HomeSectionViewProps, row?: Row) {
  const kinds = new Set([...(row ? [row.item.ref.kind] : spec.kinds), 'none']);
  if (!row && props.workspace) { kinds.add('workspace'); if (props.workspace.repo) kinds.add('repo'); }
  if (!row && props.chatId) kinds.add('chat');
  return commands.filter((command) => !command.subscribe && kinds.has(command.target)
    && spec.families.includes(command.family)
    && (!spec.commandPrefixes || spec.commandPrefixes.some((prefix) => command.name.startsWith(prefix))));
}

function commandLabel(name: string) {
  const verb = name.split('.').at(-1);
  return words(verb) ?? 'Action';
}

type Action = ReturnType<typeof commandsFor>[number];
type PendingAction = { action: Action; trigger: HTMLButtonElement; title?: string };

const commandCatalog = new Map<string, Promise<Command[]>>();
function discover(home: string) {
  const cached = commandCatalog.get(home);
  if (cached) return cached;
  const path = home === 'orca' ? '/api/commands' : '/api/commands?' + new URLSearchParams({ home });
  const loading = json<{ result: { commands: Command[] } }>(path)
    .then((reply) => reply.result.commands)
    .catch((error) => { commandCatalog.delete(home); throw error; });
  commandCatalog.set(home, loading);
  return loading;
}

type FileNode = { folders: Map<string, FileNode>; rows: Row[] };
function fileTree(rows: readonly Row[]): FileNode {
  const root: FileNode = { folders: new Map(), rows: [] };
  for (const row of rows) {
    let node = root;
    for (const folder of row.path?.slice(0, -1) ?? []) {
      if (!node.folders.has(folder)) node.folders.set(folder, { folders: new Map(), rows: [] });
      node = node.folders.get(folder)!;
    }
    node.rows.push(row);
  }
  return root;
}

function WorldRows({ node, render }: { node: FileNode; render: (row: Row) => React.ReactNode }) {
  return <ul className="fm-world-rows">
    {[...node.folders].map(([name, child]) => <li key={name}>
      <details className="fm-world-folder">
        <summary className="fm-world-row"><CaretRight aria-hidden /><Folder aria-hidden /><span>{name}</span></summary>
        <WorldRows node={child} render={render} />
      </details>
    </li>)}
    {node.rows.map((row, index) => <li key={`${row.item.ref.id}:${index}`}>{render(row)}</li>)}
  </ul>;
}

export function WorldSectionView(props: HomeSectionViewProps & { spec: WorldSectionSpec }) {
  const { spec, home, section, workspace, chatId } = props;
  const [revision, refresh] = useState(0);
  const [query, setQuery] = useState('');
  const [catalog, setCatalog] = useState<Command[]>([]);
  const [showCatalog, setShowCatalog] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState<PendingAction | null>(null);
  const params = new URLSearchParams({ home: home.id, kind: spec.kinds.join(',') });
  if (spec.chat && chatId) params.set('chat', chatId);
  if (workspace && (spec.workspace || spec.repo)) params.set('workspace', workspace.id);
  if (spec.repo && workspace?.repo) params.set('repo', workspace.repo);
  if (spec.repo && workspace?.branch) params.set('branch', workspace.branch);
  const request = '/api/world?' + params.toString();
  const [snapshot, setSnapshot] = useState<{ key: string; value: World | null } | null>(null);
  const key = request + ':' + revision;

  useEffect(() => {
    let current = true;
    discover(home.id).then((value) => { if (current) setCatalog(value); }).catch(() => {});
    return () => { current = false; };
  }, [home.id]);
  const missingScope = spec.chat && !chatId ? 'chat' : spec.workspace && !workspace ? 'workspace' : null;
  useEffect(() => {
    if (missingScope) return;
    const abort = new AbortController();
    json<World>(request, { signal: abort.signal })
      .then((value) => { if (!abort.signal.aborted) setSnapshot({ key, value }); })
      .catch(() => { if (!abort.signal.aborted) setSnapshot({ key, value: null }); });
    return () => abort.abort();
  }, [key, request, missingScope]);

  const state = snapshot?.key === key ? snapshot : null;
  const all = state?.value?.entities ?? [];
  const rows = (spec.selectRows?.(all, workspace) ?? all).flatMap((item) => {
    const detail = spec.detail?.(item);
    return rowsFor(item).map((row) => detail === undefined ? row : { ...row, detail });
  });
  const matches = rows.filter(({ title, detail }) => [title, detail].some((text) => text?.toLowerCase().includes(query.trim().toLowerCase())));
  const groups = new Map<string, Row[]>();
  for (const row of matches) {
    const label = row.group ?? spec.groups[row.item.ref.kind] ?? section.label;
    const group = groups.get(label);
    if (group) group.push(row);
    else groups.set(label, [row]);
  }
  const current = rows.find(({ item }) => `${item.ref.kind}:${item.ref.id}` === selected);
  const actions = commandsFor(catalog, spec, props, current)
    .sort((a, b) => Number(a.command.effect === 'destructive') - Number(b.command.effect === 'destructive'));
  const commands = sectionCommands(catalog, spec, props, current);

  const run = async (action: Action) => {
    setBusy(true);
    setConfirming(null);
    setMessage(null);
    try {
      const response = await json<Result>('/api/commands', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operation: 'invoke', action: action.command.name, arguments: action.arguments, target: action.target }) });
      if (!response.ok) throw new Error('Refused');
      if (action.command.name === 'workspaces.activate' && action.target) {
        props.onActivateWorkspace(action.target.id);
        const chat = response.result?.view?.chat;
        if (chat) props.onOpenChat(chat);
      }
      setMessage('Done');
      refresh((before) => before + 1);
    } catch {
      setMessage(home.id === 'orca' ? 'Orca could not complete that action.' : `${home.name} could not complete that action.`);
    } finally {
      setBusy(false);
    }
  };
  const requestAction = (action: Action, trigger: HTMLButtonElement) => {
    if ((action.command.confirm === 'human' || action.command.effect === 'destructive') && asksBeforeAction(action.command.name)) {
      setConfirming({ action, trigger, title: current?.title });
    } else void run(action);
  };
  const render = (row: Row) => {
    const rowActions = commandsFor(catalog, spec, props, row);
    const key = `${row.item.ref.kind}:${row.item.ref.id}`;
    const nested = selected === key && rowActions.length > 0;
    const content = <>{row.path ? <File aria-hidden /> : null}<span>{row.title}</span>{row.detail ? <small>{row.detail}</small> : null}</>;
    return rowActions.length
      ? <button type="button" className="fm-world-row" aria-expanded={nested} onClick={() => {
        setSelected(nested ? null : key);
        setConfirming(null);
        setMessage(null);
      }}>{content}</button>
      : <span className="fm-world-row">{content}</span>;
  };

  return <div className="fm-world">
    <div className="fm-world-toolbar">
      <label><MagnifyingGlass aria-hidden /><input aria-label={`Filter ${section.label}`} placeholder="Filter…" value={query}
        onChange={(event) => setQuery(event.target.value)} /></label>
      <button type="button" className="fm-ws-action" aria-label="Refresh" title="Refresh" onClick={() => refresh((before) => before + 1)}>
        <ArrowClockwise aria-hidden />
      </button>
      {commands.length || showCatalog ? <button type="button" className="fm-ws-action" aria-label="Commands" title="Commands"
        aria-expanded={showCatalog} onClick={() => setShowCatalog((before) => !before)}><DotsThree aria-hidden /></button> : null}
    </div>
    {showCatalog ? <div className="fm-world-command-list" aria-label={`${section.label} commands`}>
      {commands.length ? commands.map((command) => {
        const action = actions.find((entry) => entry.command.name === command.name);
        const label = action?.label ?? spec.actions?.[command.name]?.label ?? commandLabel(command.name);
        return action
          ? <button type="button" className="fm-world-row" key={command.name} disabled={busy}
            onClick={(event) => requestAction(action, event.currentTarget)}><span>{label}</span></button>
          : <div className="fm-world-row" key={command.name}><span>{label}</span>
            <small>{command.support.state === 'supported' ? 'Needs a control' : 'Unavailable'}</small></div>;
      }) : <p className="fm-world-note">No commands for this scope.</p>}
    </div> : null}
    {missingScope ? <p className="fm-world-note">Select a {missingScope} to see {section.label.toLowerCase()}.</p>
      : !state ? <p className="fm-world-note" role="status">Loading…</p>
      : !state.value || state.value.unavailable.length > 0
        ? <p className="fm-world-note" role="status">{spec.unavailable ?? (home.id === 'orca' ? 'Some data is unavailable on this Orca host.' : `Some data is unavailable in ${home.name}.`)}</p>
        : null}
    {state?.value && !missingScope && !rows.length && !state.value.unavailable.length
      ? <p className="fm-world-note">{spec.empty}</p> : null}
    {rows.length > 0 && !matches.length ? <p className="fm-world-note">No matches</p> : null}
    {[...groups].map(([label, members]) => <section key={label}>
      <h3 className="fm-world-band"><span>{label}</span><span>{members.length}</span></h3>
      <WorldRows node={fileTree(members)} render={render} />
    </section>)}
    {actions.length ? <div className="fm-world-actions" aria-label={current ? `Actions for ${current.title}` : 'Actions'}>
      {current ? <span className="fm-world-action-label">{current.title}</span> : null}
      {actions.map((action) => <button key={action.command.name} type="button" disabled={busy}
        onClick={(event) => requestAction(action, event.currentTarget)}>{action.label}</button>)}
    </div> : null}
    {confirming && (confirming.action.command.effect === 'destructive'
      ? <WorldCommandConfirm pending={confirming} onClose={() => setConfirming(null)} onConfirm={() => void run(confirming.action)} />
      : <div className="fm-world-actions" role="group" aria-label="Confirm action">
        <span className="fm-world-action-label">{confirming.action.label}?</span>
        <button type="button" onClick={() => void run(confirming.action)}>Confirm</button>
        <button type="button" onClick={() => setConfirming(null)}>Cancel</button>
      </div>)}
    {message ? <p className="fm-world-note" role="status">{message}</p> : null}
  </div>;
}
