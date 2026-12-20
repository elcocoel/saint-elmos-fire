import { SettingsPicker } from '@elmo/side-pane/SettingsPicker';
import { useEffect, useLayoutEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { BookmarkSimple, CaretRight, Minus, Plugs, Plus } from '@phosphor-icons/react';
import { AgentIcon } from '@elmo/ui/orca/components/agent/AgentIcon';
import { Tooltip } from '@elmo/ui/Tooltip';
import { ActionConfirm } from '@elmo/ui/ActionConfirm';
import { McpProjectConfigs } from './McpProjectConfigs';
import { SettingsRow } from '@elmo/ui/SettingsPage';

type Rule = string[] | { except: string[] };
type Picks = Record<string, Rule>;
type AppChoice = { mode: 'all' | 'inherit' } | { mode: 'some'; tools: Picks };
type DefaultChoice = { mode: 'all' } | { mode: 'set'; name: string; tools: Record<string, Picks> };
type Preferences = { default: DefaultChoice; apps: Record<string, AppChoice> };
type Project = { id: string; name: string; branch: string; path: string };
type Connector = { id: string; name: string; agent?: string; editable: boolean; canRegister?: boolean; copyUnavailableReason?: string;
  registrationNote?: string; registrationScope?: string; registrationConfirmation?: string; registrationProjects?: Project[];
  inspectionProjects?: Omit<Project, 'path'>[]; addedNotice?: string; usage: number; incomplete: boolean; incompleteReason?: string };
type Tool = { name: string; title?: string; enabled: boolean; estimatedTokens: number | null };
type Server = {
  id: string; identity?: string; home: string; name: string; title?: string; origin: string; scope: string; scopeLabel?: string;
  enabled: boolean; copyable?: boolean; copyUnavailableIn?: string[]; removable?: boolean; registrationProject?: string; usage?: number; toolInventory: 'listed' | 'partial' | 'unavailable'; toolDefinitions: Tool[];
};
type Group = { id: string; title: string; servers: Server[] };
type Change = { default: DefaultChoice } | { app: string; choice: AppChoice };
type Registration = { app: string; registrationScope?: string; project?: string; source: Pick<Server, 'home' | 'id' | 'identity'>; remove?: true };
type Pending = { registration: Registration; confirmation: string; trigger: HTMLButtonElement;
  action: { label: string }; question: string; preview: string; previewHint?: string };
type Register = (app: Connector, server: Server, trigger: HTMLButtonElement, project?: string, remove?: true) => void;
type Entry = { ref: { kind: 'mcpConnector' }; entity: Connector }
  | { ref: { kind: 'mcpServer' }; entity: Server }
  | { ref: { kind: 'mcpPreferences' }; entity: Preferences };

const inventoryUrl = '/api/world?kind=mcpConnector,mcpServer,mcpPreferences';
const number = new Intl.NumberFormat();
const all: Rule = { except: [] };

function displayName(name: string) {
  return name.replace(/[_-]+/g, ' ').replace(/^./, initial => initial.toUpperCase());
}

function groupsOf(servers: Server[], app: string) {
  const groups = new Map<string, Group>();
  const targetsByName = new Map<string, Set<string>>();
  for (const server of servers) {
    const id = server.identity ?? JSON.stringify([server.home, server.id]);
    const label = JSON.stringify([server.home, server.name]);
    const targets = targetsByName.get(label) ?? new Set<string>();
    targets.add(id);
    targetsByName.set(label, targets);
    const group = groups.get(id) ?? { id, title: server.title || displayName(server.name), servers: [] };
    group.servers.push(server);
    groups.set(id, group);
  }
  return [...groups.values()].filter(group => !app || group.servers.some(server => server.home === app)).map(group => {
    const calls = new Map<string, number>();
    for (const server of group.servers) {
      if (app && server.home !== app) continue;
      const targets = targetsByName.get(JSON.stringify([server.home, server.name]));
      if (targets?.size === 1) calls.set(server.home, server.usage ?? 0);
    }
    return { ...group, usage: [...calls.values()].reduce((sum, count) => sum + count, 0) };
  }).sort((a, b) => b.usage - a.usage || a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
}

function picksFor(preferences: Preferences, app: string, useDefault = false): Picks | null {
  const choice = useDefault ? undefined : preferences.apps[app];
  if (choice?.mode === 'some') return choice.tools;
  if (choice?.mode === 'all' || preferences.default.mode === 'all') return null;
  return preferences.default.tools[app] ?? {};
}

function selectionKey(server: Server) {
  return server.scope === 'built-in' ? server.name : server.identity ?? server.name;
}

function ruleFor(picks: Picks | null, server: Server): Rule {
  if (picks === null || server.scope === 'session') return all;
  for (const key of [selectionKey(server), server.name, '*']) {
    if (key && Object.hasOwn(picks, key)) return picks[key];
  }
  return [];
}

function allows(rule: Rule, tool?: string) {
  if (tool === undefined) return !Array.isArray(rule) || rule.length > 0;
  return Array.isArray(rule) ? rule.includes(tool) : !rule.except.includes(tool);
}

function targetable(server: Server) {
  return server.scope !== 'session' && (Boolean(server.identity) || server.scope === 'built-in');
}

function defaultSnapshot(servers: Server[], apps: Connector[], preferences: Preferences) {
  return Object.fromEntries(apps.filter(app => app.editable).map(app => {
    const picks = picksFor(preferences, app.id);
    return [app.id, Object.fromEntries(servers.flatMap(server =>
      server.home === app.id && server.enabled && targetable(server)
        ? [[selectionKey(server), ruleFor(picks, server)]]
        : []))];
  }));
}

function metrics(servers: Server[], picks: (server: Server) => Picks | null) {
  const listed = new Map<string, Tool>();
  const active = new Map<string, number>();
  let incomplete = false;
  let partialCost = false;
  for (const server of servers) {
    const rule = ruleFor(picks(server), server);
    incomplete ||= server.toolInventory !== 'listed';
    partialCost ||= server.enabled && server.toolInventory !== 'listed' && (
      !Array.isArray(rule) || rule.some(name => !server.toolDefinitions.some(tool => tool.name === name)));
    for (const tool of server.toolDefinitions) {
      const known = listed.get(tool.name);
      if (!known || (known.estimatedTokens ?? -1) < (tool.estimatedTokens ?? -1)) listed.set(tool.name, tool);
      if (server.enabled && tool.enabled && allows(rule, tool.name)) {
        active.set(tool.name, Math.max(active.get(tool.name) ?? -1, tool.estimatedTokens ?? -1));
      }
    }
  }
  let tokens = 0;
  let counted = 0;
  for (const estimate of active.values()) {
    if (estimate === -1) partialCost = true;
    else { tokens += estimate; counted++; }
  }
  return { tools: [...listed.values()].sort((a, b) => a.name.localeCompare(b.name)), incomplete, tokens, counted, partialCost };
}

function AppMark({ app, members, picks, tool, busy, change, source, conflict, project, register }: {
  app: Connector; members: Server[]; picks: Picks | null; tool?: Tool; busy: boolean;
  change?: (server: Server, tool?: string) => void;
  source?: Server; conflict: boolean; project?: Project; register?: Register;
}) {
  const eligible = members.filter(server =>
    server.enabled && (!tool || server.toolDefinitions.some(row => row.name === tool.name && row.enabled)));
  const target = eligible.find(targetable);
  const copy = register && !tool && members.find(server => server.removable);
  const missing = members.length === 0;
  const on = Boolean(copy) || eligible.some(server => allows(ruleFor(picks, server), tool?.name));
  const writable = missing || copy ? !!register && (app.canRegister ?? app.editable) : !!change && app.editable;
  const needsProject = Boolean(app.registrationProjects && !project && (missing || copy) && !tool);
  const incompatible = source?.copyUnavailableIn?.includes(app.id);
  const reason = needsProject && (copy || source && !incompatible)
    ? app.registrationProjects?.length ? 'Choose a local project above.' : 'No local projects are available.'
    : !writable ? 'Manage this in ' + app.name + '. Fire has read-only access.'
    : copy ? ''
    : missing ? tool ? 'This server is missing from the app.'
      : conflict ? 'This app already has a different server with this name.'
      : !source ? 'There’s no compatible configuration to copy.'
      : incompatible ? app.copyUnavailableReason ?? 'There’s no compatible configuration to copy.' : ''
    : !eligible.length ? tool && members.some(server => server.enabled)
      ? 'Unavailable or disabled in this app.'
      : 'Disabled or awaiting approval in the app’s configuration.'
    : !target ? 'Fire has no writable declaration for this entry.' : '';
  const hint = reason || (copy ? 'Click to remove from ' + app.name
    : missing ? 'Click to add to ' + app.name : on ? 'Click to turn off' : 'Click to turn on');
  const label = [app.name, missing ? 'Missing' : on ? 'On' : 'Off',
    (on || app.registrationScope) && !tool && app.registrationNote].filter(Boolean).join(' · ');
  if (register && !tool && (copy || missing)) {
    const action = (copy ? 'Remove from ' : 'Add to ') + app.name;
    return <Tooltip label={reason || action}>
      <button type="button" className="fm-mcp-mark" aria-label={action}
        aria-description={reason || undefined} aria-disabled={!!reason || busy}
        onClick={event => {
          if (reason || busy) return;
          if (copy) register(app, copy, event.currentTarget, project?.id, true);
          else if (source) register(app, source, event.currentTarget, project?.id);
        }}>{copy ? <Minus aria-hidden /> : <Plus aria-hidden />}</button>
    </Tooltip>;
  }
  return <Tooltip label={label + (reason ? '. ' : ' · ') + hint}>
    <button type="button" role="switch" aria-label={app.name} aria-description={hint}
      aria-checked={on} aria-disabled={Boolean(reason) || busy}
      className="fm-mcp-mark" data-on={on} data-readonly={Boolean(reason)}
      onClick={event => {
        if (reason || busy) return;
        if (target) change?.(target, tool?.name);
      }}>
      {app.id === 'fire' ? <span className="brand-fire" aria-hidden /> : <AgentIcon agent={app.agent ?? app.id} size={15} />}
    </button>
  </Tooltip>;
}

function DefaultMark({ on, name }: { on: boolean; name: string }) {
  const label = on ? 'Included in default' : 'Outside the default';
  return <Tooltip label={label + ' · ' + name}>
    <span className="fm-mcp-mark fm-mcp-default-mark" data-on={on} role="img" tabIndex={0} aria-label={label}>
      <BookmarkSimple weight={on ? 'fill' : 'regular'} size={15} aria-hidden />
    </span>
  </Tooltip>;
}

function ServerRow({ group, apps, filter, appNames, projects, managedApps, preferences, open, expand, busy, toggle, register, registrationApp }: {
  group: Group; apps: Connector[]; filter: string; appNames: Map<string, Set<string>>; projects: Map<string, Project>;
  managedApps: Set<string>; preferences: Preferences; register: Register;
  open: boolean; expand: () => void; busy: boolean;
  toggle: (app: Connector, server: Server, tool?: string) => void; registrationApp?: string;
}) {
  const connections = apps.map(app => {
    const project = projects.get(app.id);
    const members = group.servers.filter(server => server.home === app.id
      && (!project || server.registrationProject === project.id));
    return { app, members, picks: !registrationApp && app.editable ? picksFor(preferences, app.id) : null };
  });
  const scoped = filter ? group.servers.filter(server => server.home === filter) : group.servers;
  const candidates = group.servers.filter(server => server.copyable);
  const visible = registrationApp && !scoped.length ? candidates : scoped;
  const chooseSource = (options: Server[]) => options.find(server => server.home === filter)
    ?? options.find(server => server.scope === 'user') ?? options[0];
  const source = chooseSource(candidates);
  const projectSource = (app: Connector) => chooseSource(candidates.filter(server => server.home !== app.id));
  const effective = new Map(connections.map(({ app, picks }) => [app.id, picks]));
  const { tools, incomplete, tokens, counted, partialCost } = metrics(visible, server => effective.get(server.home) ?? null);
  const sources = [...new Set(visible.map(server => server.origin + (server.scopeLabel ? ' · ' + server.scopeLabel : '')))];
  const cost = counted ? '≈ ' + number.format(tokens) + (partialCost ? '+' : '') + ' tokens' : partialCost ? '—' : '0 tokens';
  const costHint = partialCost ? 'Some enabled tool definitions are unavailable.' : 'Estimate for enabled tool definitions.';
  const name = preferences.default.mode === 'all' ? 'All tools' : preferences.default.name;

  function marks(tool?: Tool) {
    if (registrationApp && tool) return null;
    const inDefault = group.servers.some(server => managedApps.has(server.home) && targetable(server) && server.enabled
      && allows(ruleFor(picksFor(preferences, server.home, true), server), tool?.name)
      && (!tool || server.toolDefinitions.some(row => row.name === tool.name && row.enabled)));
    return <>
      {!registrationApp && <DefaultMark on={inDefault} name={name} />}
      <div className="fm-mcp-marks" role="group" aria-label="Apps">
        {connections.map(({ app, members, picks }) => {
          const rowSource = app.registrationProjects ? projectSource(app) : source;
          return <AppMark key={app.id} app={app} members={members} picks={picks} tool={tool}
            source={rowSource} project={projects.get(app.id)} conflict={Boolean(rowSource && appNames.get(app.id)?.has(rowSource.name))}
            register={app.id === (registrationApp ?? 'fire') ? register : undefined} busy={busy}
            change={registrationApp ? undefined : (server, toolName) => toggle(app, server, toolName)} />;
        })}
      </div>
    </>;
  }

  return <article className="fm-mcp-server" aria-label={group.title} data-expanded={open}>
    <div className="fm-mcp-row fm-mcp-server-head">
      <button className="fm-mcp-disclosure" type="button" onClick={expand}
        aria-expanded={open} aria-label={group.title} aria-description={sources.join(' / ')}>
        <CaretRight size={13} className="fm-mcp-caret" aria-hidden />
        <Plugs size={17} className="fm-mcp-server-icon" aria-hidden />
        <span className="fm-mcp-server-label"><strong>{group.title}</strong><small>{sources.join(' / ')}</small></span>
      </button>
      {!tools.length && incomplete
        // No app has listed this server's tools: they are known once it runs in its app, so say that, not two dashes.
        ? <Tooltip label="An app lists a server's tools once the server runs."><span className="fm-mcp-number fm-mcp-unlisted">Listed once it runs</span></Tooltip>
        : <>
          <Tooltip label={incomplete ? 'Count of known tools. Some apps have incomplete inventories.' : undefined}>
            <span className="fm-mcp-number">{tools.length ? number.format(tools.length) + (incomplete ? '+' : '') : '0'}</span>
          </Tooltip>
          <Tooltip label={costHint}><span className="fm-mcp-number fm-mcp-context">{cost}</span></Tooltip>
        </>}
      {marks()}
    </div>
    {open && <div className="fm-mcp-details">
      {tools.length > 0 && <ul className="fm-mcp-tools">
        {tools.map(tool => <li className="fm-mcp-row" key={tool.name} aria-label={tool.title || displayName(tool.name)}>
          <span className="fm-mcp-tool-name">{tool.title || displayName(tool.name)}</span>
          <span className="fm-mcp-number fm-mcp-context">
            {tool.estimatedTokens === null ? '—' : '≈ ' + number.format(tool.estimatedTokens) + ' tokens'}
          </span>
          {marks(tool)}
        </li>)}
      </ul>}
      {(incomplete || !tools.length) && <p className="fm-mcp-server-note">
        {incomplete ? tools.length ? 'Showing known tools.' : 'Tool list unavailable.' : 'No tools exposed.'}
      </p>}
    </div>}
  </article>;
}

function Control({ hint, children, onClick, busy }: { hint?: string; children: ReactNode; onClick: () => void; busy: boolean }) {
  return <Tooltip label={hint}>
    <button type="button" className="fm-overlay-control" disabled={busy} onClick={onClick}>{children}</button>
  </Tooltip>;
}

export function McpSettings({ registrationApp, onCodexToolsVisibility }: {
  registrationApp?: string;
  onCodexToolsVisibility?: (visible: boolean | undefined) => void;
}) {
  const [apps, setApps] = useState<Connector[]>([]);
  const [servers, setServers] = useState<Server[]>([]);
  const [preferences, setPreferences] = useState<Preferences | null>(null);
  const [filter, setFilter] = useState('');
  const [projectChoices, setProjectChoices] = useState<Record<string, string>>({});
  const [workspaceChoice, setWorkspaceChoice] = useState('');
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [name, setName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [pending, setPending] = useState<Pending | null>(null);
  const [configRevision, setConfigRevision] = useState(0);

  async function load(probe: boolean, signal?: AbortSignal) {
    try {
      const response = await fetch(inventoryUrl + (probe ? '&refresh=true' : ''), { signal });
      if (!response.ok) throw new Error();
      const result = await response.json() as { entities: Entry[]; unavailable: { source: string; reason?: string; status?: number }[] };
      if (signal?.aborted) return false;
      const saved = result.entities.find(row => row.ref.kind === 'mcpPreferences')?.entity as Preferences | undefined;
      if (!saved) throw new Error();
      setApps(result.entities.flatMap(row => row.ref.kind === 'mcpConnector' ? [row.entity as Connector] : [])
        .sort((a, b) => b.usage - a.usage || a.name.localeCompare(b.name)));
      setServers(result.entities.flatMap(row => row.ref.kind === 'mcpServer' ? [row.entity as Server] : []));
      setPreferences(saved);
      const listing = probe ? result.unavailable.find(row => row.source === 'mcpServerStatus/list') : undefined;
      // A refusal says its own words (a read-only preview); otherwise Codex couldn't answer.
      if (listing) setError(listing.status === 403 && listing.reason ? listing.reason : 'Codex couldn’t list its MCP tools.');
      return true;
    } catch {
      if (!signal?.aborted) setError('Fire couldn’t load the MCP inventory.');
      return false;
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    void load(false, controller.signal);
    return () => controller.abort();
  }, []);

  async function save(value: Change) {
    if (registrationApp) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const response = await fetch('/api/commands', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operation: 'invoke', action: 'settings.mcp.update', arguments: value }),
      });
      const answer = await response.json();
      if (!response.ok || answer.ok !== true) throw new Error();
      setPreferences(answer.result.view);
      if ('default' in value) setName(null);
      setNotice('Saved');
    } catch {
      setError('Fire couldn’t save this tool selection.');
    } finally {
      setBusy(false);
    }
  }

  async function register(app: Connector, server: Server, trigger: HTMLButtonElement, project?: string, remove?: true) {
    if (app.id !== (registrationApp ?? 'fire')) return;
    const label = (remove ? 'Remove from ' : 'Add to ') + app.name;
    const title = server.title ?? displayName(server.name);
    const question = remove ? `Remove “${title}” from ${app.name}?` : `Add “${title}” to ${app.name}?`;
    const preview = app.registrationConfirmation ?? `This changes ${app.name}’s user MCP configuration.`;
    await applyRegistration({
      app: app.id, project, registrationScope: app.registrationScope,
      source: { home: server.home, id: server.id, identity: server.identity }, remove,
    }, trigger, label, question, preview);
  }

  async function applyRegistration(registration: Registration, trigger: HTMLButtonElement, label: string,
    question: string, preview: string, confirmation?: string) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const response = await fetch('/api/commands', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operation: 'invoke', action: 'settings.mcp.register',
          arguments: { ...registration, confirmation } }),
      });
      const answer = await response.json();
      if (!response.ok || answer.ok !== true) {
        setError(answer.message || 'Fire couldn’t verify the MCP configuration.');
        return;
      }
      const view = answer.result.view;
      if (typeof view.confirmation === 'string') {
        const details: { title: string; path: string; tracked: boolean } | undefined = view.preview;
        const previewHint = details && (details.tracked
          ? 'Tracked by Git · Appears in Source Control. ' + details.path
          : details.path);
        setPending({ registration, confirmation: view.confirmation, trigger, action: { label },
          question, preview: details?.title ?? preview, previewHint });
      } else if (view.registered === !registration.remove && await load(false)) {
        if (registration.project) setConfigRevision(revision => revision + 1);
        setNotice(registration.remove ? 'Server removed' : apps.find(app => app.id === registration.app)?.addedNotice ?? 'Server added');
      }
    } catch {
      setError('Fire couldn’t verify the MCP configuration.');
    } finally {
      setBusy(false);
    }
  }

  const app = apps.find(row => row.id === (registrationApp ?? filter));
  const visibleApps = app ? [app] : apps;
  const showCodexTools = visibleApps.some(row => row.id === 'codex');
  useLayoutEffect(() => {
    onCodexToolsVisibility?.(showCodexTools);
    return () => onCodexToolsVisibility?.(undefined);
  }, [showCodexTools, onCodexToolsVisibility]);

  if (!preferences) return error
    ? <p className="fm-mcp-empty" role="alert">{error}</p>
    : <p className="fm-mcp-empty" role="status">Loading connected apps…</p>;

  if (registrationApp && !app) return <p className="fm-mcp-empty" role="status">MCP configuration is unavailable.</p>;
  const managedApps = new Set(apps.filter(row => row.editable).map(row => row.id));
  const projects = new Map(apps.flatMap(app => {
    const project = app.registrationProjects?.find(row => row.id === projectChoices[app.id]);
    return project ? [[app.id, project] as const] : [];
  }));
  const inspectionProjects = !registrationApp || registrationApp === 'orca'
    ? apps.find(row => row.id === 'orca')?.inspectionProjects ?? [] : [];
  const inspectedProject = inspectionProjects.find(row => row.id === workspaceChoice);
  const inspectionApps = app?.id ?? apps.map(row => row.id).sort().join(',');
  const rows = registrationApp ? groupsOf(servers, '').filter(group => group.servers.some(server =>
    server.home === registrationApp || server.copyable && !server.copyUnavailableIn?.includes(registrationApp)))
    : groupsOf(servers, app?.id ?? '');
  const appNames = new Map<string, Set<string>>();
  for (const server of servers) {
    if (projects.has(server.home) && server.registrationProject !== projects.get(server.home)?.id) continue;
    const names = appNames.get(server.home) ?? new Set<string>();
    names.add(server.name);
    appNames.set(server.home, names);
  }
  const defaultLabel = preferences.default.mode === 'set' ? preferences.default.name : 'All tools';

  function toggle(app: Connector, server: Server, tool?: string) {
    const picks = picksFor(preferences!, app.id);
    const rule = ruleFor(picks, server);
    const on = allows(rule, tool);
    let next: Rule = on ? [] : all;
    if (tool !== undefined) {
      next = Array.isArray(rule)
        ? on ? rule.filter(name => name !== tool) : [...rule, tool]
        : { except: on ? [...rule.except, tool] : rule.except.filter(name => name !== tool) };
    }
    void save({ app: app.id, choice: { mode: 'some', tools: {
      ...(picks ?? { '*': all }), [selectionKey(server)]: next,
    } } });
  }

  return <div className="fm-mcp-settings" data-surface-human-only="">
    {!registrationApp && <section className="fm-settings-page-group fm-mcp-default" aria-labelledby="fm-mcp-default">
      <h2 id="fm-mcp-default">Default tool selection</h2>
      <div className="fm-settings-page-card fm-settings-section-card">
        <SettingsRow label="Default tools" description={`What an app uses when it has no selection of its own. Now: ${defaultLabel}.`}>
          <span className="fm-mcp-controls">
            {preferences.default.mode === 'set' && <Control busy={busy} onClick={() => void save({ default: { mode: 'all' } })}>
              Use all tools
            </Control>}
            <Control busy={busy} onClick={() => setName(name === null ? preferences.default.mode === 'set' ? defaultLabel : '' : null)}>
              {preferences.default.mode === 'set' ? 'Update named set' : 'Save a named set'}
            </Control>
          </span>
        </SettingsRow>
        {name !== null && <form className="fm-setting-row fr-row fm-mcp-name" onSubmit={event => {
          event.preventDefault();
          if (!busy && name.trim()) void save({ default: { mode: 'set', name: name.trim(),
            tools: defaultSnapshot(servers, apps, preferences) } });
        }}>
          <span className="fr-row-text"><label className="fr-row-name" htmlFor="fm-mcp-set-name">Set name</label>
            <span className="fr-row-detail">Saves the current selections in apps Fire can manage.</span></span>
          <span className="fm-mcp-controls">
            <input id="fm-mcp-set-name" className="fm-setting-field" type="text" value={name} maxLength={80}
              aria-label="Tool set name" placeholder="Tool set name" onChange={event => setName(event.target.value)} />
            <button type="submit" className="fm-overlay-control" disabled={busy || !name.trim()}>Save</button>
          </span>
        </form>}
      </div>
    </section>}
    <section className="fm-settings-page-group" aria-labelledby="fm-mcp-servers">
      <h2 id="fm-mcp-servers">{registrationApp ? 'Server registrations' : 'MCP servers'}</h2>
      <p>Most used first in transcripts loaded by Fire.</p>
      <div className="fm-settings-page-card fm-settings-section-card">
        {!registrationApp && <SettingsRow label="App" description="Show one app’s servers, or all of them.">{({ helpId }) =>
          <SettingsPicker label="Filter by app" describedBy={helpId} display={app?.name ?? 'All apps'}
            options={[{ id: '', name: 'All apps' }, ...apps].map(row => ({ label: row.name, checked: (app?.id ?? '') === row.id,
              action: () => { setFilter(row.id); setNotice(''); },
            }))} />}</SettingsRow>}
        {inspectionProjects.length > 0 && <SettingsRow label="Project config" description="Also show the servers a project’s own MCP config adds.">{({ helpId }) =>
          <SettingsPicker label="Orca project" describedBy={helpId}
            display={inspectedProject ? [inspectedProject.name, inspectedProject.branch].filter(Boolean).join(' · ') : 'None'}
            options={[{ label: 'None', checked: !inspectedProject, action: () => setWorkspaceChoice('') },
              ...inspectionProjects.map(project => ({ label: [project.name, project.branch].filter(Boolean).join(' · '),
                checked: project.id === inspectedProject?.id, action: () => setWorkspaceChoice(project.id) }))]} />}</SettingsRow>}
        {registrationApp && visibleApps.filter(row => row.registrationProjects?.length).map(row => {
          const project = projects.get(row.id);
          return <SettingsRow key={row.id} label={row.name + ' project'} description={project ? project.path : 'Where ' + row.name + ' MCP changes for a project go.'}>
            <SettingsPicker label={row.name + ' registration project'} editable={!busy}
              display={project ? [project.name, project.branch].filter(Boolean).join(' · ') : 'None'}
              options={[{ id: '', name: 'None', branch: '' }, ...(row.registrationProjects ?? [])].map(option => ({
                label: [option.name, option.branch].filter(Boolean).join(' · '), checked: (project?.id ?? '') === option.id,
                action: () => { setProjectChoices({ ...projectChoices, [row.id]: option.id }); setNotice(''); setError(''); },
              }))} />
          </SettingsRow>;
        })}
        {showCodexTools && <SettingsRow label="Codex tools" description="Starts Codex’s configured MCP servers to list their tools.">
          <Control busy={busy} onClick={async () => {
            setBusy(true); setError(''); setNotice('');
            try { await load(true); } finally { setBusy(false); }
          }}>List</Control>
        </SettingsRow>}
        {!registrationApp && app?.editable && <SettingsRow label={app.name + ' tools'} description={app.name + ' uses ' + (preferences.apps[app.id]?.mode === 'some'
          ? 'a custom selection.' : preferences.apps[app.id]?.mode === 'all' ? 'all native tools.' : 'the default.')}>
          <span className="fm-mcp-controls">
            {preferences.apps[app.id] && <Control busy={busy} onClick={() => void save({ app: app.id, choice: { mode: 'inherit' } })}>
              Use default
            </Control>}
            {preferences.apps[app.id]?.mode !== 'all' && <Control busy={busy} onClick={() => void save({ app: app.id, choice: { mode: 'all' } })}>
              Use all tools
            </Control>}
          </span>
        </SettingsRow>}
        {inspectedProject && <McpProjectConfigs key={`${inspectedProject.id}:${inspectionApps}`} workspace={inspectedProject.id}
          apps={inspectionApps} revision={configRevision} />}
        {visibleApps.some(row => row.incomplete) && <p className="fm-mcp-incomplete">{visibleApps.filter(row => row.incomplete)
          .map(row => row.incompleteReason ? `${row.name}: ${row.incompleteReason}.` : `${row.name}: some configurations or workspaces couldn’t be read.`).join(' ')}</p>}
        {error && <p className="fm-mcp-incomplete" role="alert">{error}</p>}
      {rows.length ? <div className="fm-mcp-servers" data-registration={!!registrationApp || undefined}
        style={{ '--mcp-app-count': registrationApp ? visibleApps.length : apps.length } as CSSProperties}>
        <div className="fm-mcp-row fm-mcp-columns" aria-hidden="true">
          <span>Server</span><span>Tools</span><span>Context cost</span>{!registrationApp && <span>Default</span>}<span>{registrationApp ? 'App' : 'Apps'}</span>
        </div>
        {rows.map(group => <ServerRow key={group.id} group={group} apps={registrationApp ? visibleApps : apps}
          filter={app?.id ?? ''} appNames={appNames} projects={projects} managedApps={managedApps} registrationApp={registrationApp}
          preferences={preferences} busy={busy} open={expanded.has(group.id)} toggle={toggle} register={register} expand={() => setExpanded(current => {
            const next = new Set(current);
            if (next.has(group.id)) next.delete(group.id); else next.add(group.id);
            return next;
          })} />)}
      </div> : <p className="fm-mcp-empty">{app ? 'No MCP servers found for ' + app.name + '.' : 'No MCP servers found.'}</p>}
      </div>
    </section>
    {pending && <ActionConfirm pending={pending} destructive={pending.registration.remove === true}
      portal={pending.trigger.closest('dialog') ?? undefined} onClose={() => setPending(null)} onConfirm={() => {
        setPending(null);
        pending.trigger.focus({ preventScroll: true });
        void applyRegistration(pending.registration, pending.trigger, pending.action.label, pending.question, pending.preview, pending.confirmation);
      }} />}
    <span className={apps.some(app => app.addedNotice === notice) ? "fm-mcp-incomplete" : "sr-only"} role="status">{notice}</span>
  </div>;
}
