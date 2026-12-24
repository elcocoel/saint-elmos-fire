// A made-up world in which every settings page has something to show: every app connected, every capability on, a value
// for every field an app's settings description lists. settings_standard_fixture.tsx draws Fire's settings screens in it;
// settings_standard_e2e.mjs lists and photographs them. Nothing here reads or writes this machine.
import type { SettingField, SettingReading, SettingsDescription } from '@elmo/side-pane/settings-form';
import type { Home } from '@elmo/orca-client/homes';

export const descriptions = Object.values(import.meta.glob<SettingsDescription>(
  '../../../../packages/saint-elmo-contract/world/homes/*/*.json', { eager: true, import: 'default' }))
  .filter(description => description.kind === 'settings-form');

const names: [string, string][] = [['orca', 'Orca'], ['claude-code', 'Claude Code'], ['codex', 'Codex'], ['copilot', 'Copilot'],
  ['gemini', 'Gemini CLI'], ['hermes', 'Hermes'], ['nod', 'Nod'], ['opencode', 'OpenCode'], ['pi', 'Pi']];
export const homes: Home[] = names.map(([id, name]) => ({ id, name, agent: id, state: 'connected',
  settings: { commandLine: id === 'orca' || id === 'hermes', mcpRegistration: ['orca', 'codex', 'gemini', 'hermes'].includes(id) },
  ...(id === 'orca' || id === 'gemini' ? { sections: [
    { id: 'automations', label: 'Automations', icon: 'clock', view: 'list', railVisible: true },
    { id: 'skills', label: 'Skills', icon: 'book', view: 'list', railVisible: false },
  ] } : {}) }));

const at = Date.UTC(2026, 5, 1, 12);
const hash = 'made-up';
const agents = [{ id: 'codex', label: 'Codex', defaultModel: 'alpha', savedModel: 'alpha', savedEffort: 'high', models: [
  { value: 'alpha', label: 'Alpha', defaultEffort: 'high', efforts: [{ value: 'low', label: 'Low' }, { value: 'high', label: 'High' }] }] }];

function reading(field: SettingField): SettingReading {
  const set = (value?: SettingReading['value'], rest: Partial<SettingReading> = {}): SettingReading => ({ state: 'set', stored: true, value, ...rest });
  if (field.access === 'read-only' && field.kind !== 'list' && field.kind !== 'path') {
    return { state: 'read-only', value: field.default ?? (field.kind === 'toggle' ? true : field.kind === 'json' ? { sample: { type: 'one' } } as never : 'Example') };
  }
  switch (field.kind) {
    case 'toggle': return set(field.default === undefined ? true : field.default);
    case 'choice': {
      const options = field.optionsFromReading ? [{ label: 'First', value: 'first' }, { label: 'Second', value: 'second' }] : field.options ?? [];
      return set((field.default ?? options[0]?.value) as never, { ...(field.optionsFromReading ? { options, choicesByValue: { default: options, first: options } } : {}) });
    }
    case 'number': return set(field.default ?? field.minimum ?? 5);
    case 'color': return set('#336699');
    case 'text': case 'path': return set(field.default ?? (field.kind === 'path' ? '/work/example' : 'example'),
      field.kind === 'path' ? { hostLocations: [{ id: 'local', host: 'local', label: 'This machine', editable: true, status: 'ready' }] } : {});
    case 'multiline': return set(field.default ?? 'First line\nSecond line');
    case 'list': return set(field.default ?? ['one', 'two'], { hostLocations: [{ id: 'far', host: 'far', label: 'Far machine', editable: true, status: 'ready', repo: 'far-repo' }],
      hostSetup: { project: 'example', options: [{ value: 'other', label: 'Other machine' }] },
      hostList: { windows: false, targets: [] } });
    case 'records': return set(undefined, { records: [{ source: 'User', mark: 'one', matcher: '*', type: 'command' }] });
    case 'namedList': return set(['Example', '/work/example'], { lists: [{ name: 'Example', items: ['/work/example', '/work/other'] }] });
    case 'agentPicker': return set(['codex', 'alpha', 'high'], { agentPicker: { defaultAgent: 'codex', agents } });
    case 'json': return set({ sample: { type: 'one' }, other: { type: 'two' } } as never);
    default: return { state: 'unset' };
  }
}

/** The forms an app gives Fire itself (Gemini, Hermes, Pi): one page per kind of control, as their schemas give them. */
const appForm = {
  origin: 'schema', version: '1.0.0', pages: [
    { id: 'general', label: 'General', groups: ['general', 'more'] },
    { id: 'mcp', label: 'MCP', groups: ['mcp'], description: 'Servers the app starts.' },
  ], groups: [
    { id: 'general', label: 'General', fields: [
      { id: 'general.switch', kind: 'toggle', label: 'Example switch', help: 'Turns the example on.', restart: true },
      { id: 'general.choice', kind: 'choice', label: 'Example choice', help: 'One of three.', presentation: 'segments',
        options: [{ label: 'One', value: 'one' }, { label: 'Two', value: 'two' }, { label: 'Three', value: 'three' }] },
      { id: 'general.picker', kind: 'choice', label: 'Example picker', help: 'One of many.',
        options: Array.from({ length: 9 }, (_, index) => ({ label: `Choice ${index + 1}`, value: `choice-${index + 1}` })) },
      { id: 'general.number', kind: 'number', label: 'Example number', help: 'In seconds.', minimum: 0, unit: 's' },
      { id: 'general.range', kind: 'number', label: 'Example range', help: 'Part of the whole.', minimum: 0, maximum: 1, percent: true, default: 0.5 },
      { id: 'general.text', kind: 'text', label: 'Example text', help: '' },
      { id: 'general.apiKey', kind: 'text', label: 'Example API key', help: 'Kept by the app.' },
      { id: 'general.list', kind: 'list', label: 'Example list', help: 'As many as needed.' },
      { id: 'general.locked', kind: 'toggle', label: 'Example lock', help: 'Set elsewhere.', access: 'read-only', lockReason: 'An admin sets this.' },
    ] },
    { id: 'more', label: 'More settings', collapsed: true, fields: [
      { id: 'more.map', kind: 'json', label: 'Example map', help: 'Named values.', access: 'read-only' }] },
    { id: 'mcp', fields: [{ id: 'mcp.allowed', kind: 'list', label: 'Allowed servers', help: 'Which servers may start.' }] },
  ],
} as const;

const scopeOf = (home: string, kind: string, section?: string) => {
  const matching = descriptions.filter(description => description.home === home && (section ? description.section === section
    : (description.inventory ?? 'settingsScope') === kind));
  const fields = matching.flatMap(description => description.fieldsFrom === 'app' ? appForm.groups as unknown as SettingsDescription['groups'] : description.groups)
    .flatMap(group => group.fields);
  const values: Record<string, SettingReading> = Object.fromEntries(fields.map(field => [field.id, reading(field)]));
  if (home === 'orca') {
    const hosts = { hostList: { windows: false, targets: [{ id: 'one', editable: true }, { id: 'two', editable: false, configAlias: 'alias' }] } };
    for (const [id, value] of Object.entries({ label: ['Build machine', 'Alias'], host: ['build.example', 'alias'], username: ['dev', 'dev'], port: ['22', '22'],
      identityFile: ['', ''], proxyCommand: ['', ''], jumpHost: ['', ''], systemSshConnectionReuse: ['On', 'On'], systemSshProxyConnectionReuse: ['Off', 'Off'],
      reconnectOnLaunch: ['On', 'On'], allowRemoteCliControl: ['On', 'On'] })) {
      if (values['sshTargets.' + id]) values['sshTargets.' + id] = { state: 'set', value, ...hosts };
    }
  }
  return { ref: { home, kind, id: `${home}~user` }, entity: { label: 'User', revision: hash, batchRevision: hash, access: 'editable', values } };
};

const commandsOf = (home: string) => {
  const forms = descriptions.filter(description => description.home === home);
  const command = (name: string, family: string, effect: string, confirm: string, target = 'settingsScope') =>
    ({ name, family, effect, target, confirm, support: { state: 'supported' } });
  return [
    ...forms.flatMap(form => form.commit ? [command(form.commit.command, form.families[0], 'write', 'none')] : []),
    ...forms.flatMap(form => form.batch ? [command(form.batch.command, form.families[0], 'destructive', 'human')] : []),
    ...forms.flatMap(form => form.groups.flatMap(group => group.fields.flatMap(field => field.kind === 'handoff' && field.launch
      ? [command(field.launch.command, form.families[0], 'write', 'none', form.inventory)] : []))),
    ...['setupExistingFolder', 'clone', 'updatePath', 'remove', 'setKind'].map(action => command('projectHostSetup.' + action, 'settings', 'write', 'none')),
  ];
};

const connectors = ['orca', 'codex', 'claude-code', 'gemini', 'hermes'].map((id, index) => ({ ref: { home: id, kind: 'mcpConnector', id }, entity: {
  id, name: names.find(([home]) => home === id)![1], agent: id, editable: id !== 'claude-code', canRegister: id !== 'claude-code', usage: 10 - index,
  incomplete: id === 'hermes', ...(id === 'orca' ? { inspectionProjects: [{ id: 'example', name: 'Example', branch: 'main' }],
    registrationProjects: [{ id: 'example', name: 'Example', branch: 'main', path: '/work/example' }] } : {}) } }));
const tools = [{ name: 'find_page', enabled: true, estimatedTokens: 120 }, { name: 'open_page', enabled: true, estimatedTokens: 80 }];
const servers = ['orca', 'codex', 'claude-code', 'gemini', 'hermes'].flatMap(home => [{ ref: { home, kind: 'mcpServer', id: home + '~docs' }, entity: {
  id: 'docs', identity: 'docs', home, name: 'docs', title: 'Docs', origin: 'User config', scope: 'user', enabled: true, copyable: true, usage: 4,
  removable: home !== 'claude-code', toolInventory: 'listed', toolDefinitions: tools } }]);

const machine = [{ ref: { home: 'orca', kind: 'machine', id: 'runtime:far' }, entity: { label: 'Far machine' } }];
const usage = ['orca', 'claude-code'].flatMap(home => [{ ref: { home, kind: 'usageReport', id: 'overview' }, entity: {
  metrics: [{ id: 'tokens', name: 'Tokens', value: 125000 }, { id: 'cost', name: 'Cost', value: 12.5, unit: 'USD' }, { id: 'sessions', name: 'Sessions', value: 42 }],
  activity: Array.from({ length: 20 }, (_, day) => ({ date: new Date(at - day * 86_400_000).toISOString().slice(0, 10), count: (day * 7) % 11 })),
  startDate: '2026-05-13', endDate: '2026-06-01' } },
{ ref: { home, kind: 'usageReport', id: 'models' }, entity: { title: 'By model', metrics: [{ id: 'alpha', name: 'Alpha', value: 100000 }, { id: 'beta', name: 'Beta', value: 25000 }] } }]);

const bot = { id: 'bot-one', name: 'Scout', agent: 'claude', avatar: 'mascot:fox', avatarColor: null, avatarOutfit: null, paused: false, permissionMode: 'default',
  launch: { model: 'alpha', options: { effort: 'high' } }, notifications: { needsPermission: true, taskComplete: false, couldNotFinish: true },
  members: [{ id: 'm-one', name: 'Sam', source: 'slack' }], lookAround: { on: true, every: 'every-4h', weekdaysOnly: true, focus: 'Open reviews' },
  tidyUp: { on: true, every: 'night', at: '03:00' }, itemsStale: 5, projectId: 'example', skillProjects: ['example'], folder: 'scout',
  slack: { team: 'Example' }, github: { login: 'example' }, telegramBots: [{ id: 't' }], telegramMirror: false };
const botRead = { bot, botsEnabled: true, homeKey: 'home', homePath: '/work/bots/scout', muted: false, global: { botsEnabled: true }, permissionSettings: {},
  tidyUp: { setting: { on: true, every: 'night', at: '03:00' }, last: { at, id: 'tidy-one', changes: 3 }, running: false },
  agentChoices: { agents: ['claude', 'codex'], unavailable: { opencode: true }, defaultAgent: 'claude' },
  tools: { own: [{ name: 'docs' }], inherited: [{ name: 'search' }], hostMcpServers: true },
  memoryHistory: { rows: [{ id: 'h-one', summary: 'Remembered the release day', at }] },
  share: { links: [{ shareId: 's-one', botId: 'bot-one' }] }, access: [{ id: 'a-one', botId: 'bot-one', name: 'Kim', source: 'slack' }],
  projects: [{ id: 'example', name: 'Example' }, { id: 'other', name: 'Other' }] };
export const treeBot = { id: 'bot-one', name: 'Scout', agent: 'claude', paused: false, homeChat: null, folder: 'scout',
  avatar: { kind: 'mascot', color: '#c98a5b', mascot: 'fox', rim: false }, status: 'active', line: null } as const;

export const notificationSettings = { enabled: true, finished: true, needsInput: true, error: true, terminalBell: false, terminalAttention: false, alert: true,
  system: true, sound: true, voice: true, marks: true, notifyHidden: false, suppressFocused: true, suppressInView: true, volume: 80, preset: 'ding',
  apps: { gemini: false }, hosts: {}, away: {} } as const;
export const project = { name: 'Example', repo: 'example', workspaces: [{ id: 'workspace-one', name: 'main', branch: 'main', children: [] }] };

const world = (home: string | null, kind: string) => {
  if (kind === 'settingsForm') return [{ ref: { home, kind, id: home + '~settings' }, entity: appForm }];
  if (kind.startsWith('mcpConnector')) return [{ ref: { home: 'fire', kind: 'mcpPreferences', id: 'fire' }, entity: { default: { mode: 'set', name: 'Everyday', tools: {} }, apps: { codex: { mode: 'all' } } } }, ...connectors, ...servers];
  if (kind === 'machine') return machine;
  if (kind === 'usageReport,workUsage') return usage;
  if (kind === 'repo') return [{ ref: { home, kind, id: 'other' }, entity: { name: 'Other' } }];
  if (kind === 'terminal') return ['one', 'two'].map(id => ({ ref: { home, kind, id }, entity: { handle: id, title: 'Terminal ' + id, workspace: 'workspace-one', state: 'running' } }));
  if (home && kind.endsWith('Scope')) return [scopeOf(home, kind)];
  return [];
};

const views: Record<string, unknown> = {
  'stats.summary': { totalAgentsSpawned: 128, totalAgentTimeMs: 9_000_000, totalPRsCreated: 17, firstEventAt: at },
  'terminals.list': { terminals: [{ handle: 'one', ptyId: 'pty-one', worktreeId: 'example::/work/example', connected: true }] },
  'terminals.limit': { maxTerminals: 200, systemPtyLimit: 511, source: 'saved', editable: true, daemonNonce: hash },
  'terminals.severedStatus': { severed: { pid: 1, linuxStartTicks: '1', bootId: '1', liveSessionCount: 1 } },
  'host.platform': { platform: 'darwin' },
  'skills.planBundledOrca': { planDigest: hash, skills: [{ name: 'orca-cli', ops: [{ kind: 'update', path: '/work/skills/orca-cli' }] }] },
};

const gets: Record<string, unknown> = {
  '/api/settings/session-search': { enabled: true, revision: 1, sessions: 24, indexedAt: at },
  '/api/settings/workspaces': { revision: hash, nestWorkspaces: false, allowArtifactPublishing: false, worktreeVisibilityDefaults: {
    sourcePreferences: { builtIn: { claude: 'show' }, custom: { extra: 'hide' } }, external: 'hide', customSources: [{ id: 'extra', rootPath: '/work/extra' }] } },
  '/api/settings/command-line': { platform: 'darwin', apps: ['orca', 'hermes'].map(id => ({ id, name: id === 'orca' ? 'Orca CLI' : 'Hermes', command: id, revision: hash,
    commandPath: '/work/bin/' + id, skillCommand: 'orca skills install', pathConfigured: true, mutable: true, canRegister: true, managed: true, state: 'registered' })) },
  '/api/settings/open-in': { revision: hash, apps: [{ id: 'zed', label: 'Zed', command: 'zed', enabled: true }, { id: 'custom', label: 'My editor', command: 'edit --wait', enabled: false }], presets: [{ id: 'files', label: 'Files', command: 'open' }] },
  '/api/settings/updates': { apps: names.map(([id, name], index) => ({ id, home: id, name, installed: { version: `1.${index}.0` }, mappedVersion: '1', hold: index % 2 ? 'external' : 'held', reason: 'Made up' })) },
  '/api/settings/updates/latest': { versions: Object.fromEntries(names.map(([id]) => [id, '2.0.0'])) },
  '/api/settings/updates/servers': { servers: [{ id: 'far', name: 'Far machine', managed: true }] },
  '/api/help/diagnostics': { report: { name: 'fire-diagnostics.json', contents: '{}', revision: hash, status: 'ready' }, destination: 'Fire support' },
  '/api/shortcuts/file': { name: 'keybindings.json', contents: '{}', signature: hash, actions: { reveal: 'Show the file' } },
  '/api/notifications/history': { notices: [{ id: 'n-one', home: 'orca', kind: 'finished', message: 'The build is done', hidden: false, at }] },
  '/api/notifications/machines': { machines: [] },
  '/api/notifications/away': { telegram: { set: true, chat: '100' }, last: { at, ok: true }, kinds: [{ key: 'fire.finished', door: 'Fire', label: 'A task is done', on: true }] },
  '/api/mcp/project-configs': { configs: [{ path: '.mcp.json', label: 'Project config', status: 'valid', canReveal: true, servers: [{ name: 'docs', transport: 'stdio', status: 'enabled' }] }] },
  '/api/phone': { available: true, on: true, devices: [{ id: 'phone', name: 'A phone', paired_at: at / 1000, build: '7' }] },
  '/api/tree': { projects: [project] },
  '/api/orca/chat-history': { usage: { bytes: 1_500_000_000 }, settings: { deleteOrcaChatsWithWorkspace: false }, supported: true, writable: true },
  '/api/workspaces/models': { models: [{ id: 'alpha', label: 'Alpha', isDefault: true, defaultEffort: 'high', efforts: [{ value: 'low', label: 'Low' }, { value: 'high', label: 'High' }] },
    { id: 'beta', label: 'Beta', isDefault: false, efforts: [] }] },
  '/api/bots-settings': { botsEnabled: true, cleanup: { botWorkspaces: { enabled: true } }, sharingOffered: true, connected: { slack: true }, bots: [{ id: 'bot-one', name: 'Scout' }], groups: [] },
  '/api/bots/bot-one/settings': botRead,
};

/** Every write a page sends while it is open, for the tests. */
export const writes: { path: string; body: unknown }[] = [];
(window as unknown as { __writes: typeof writes }).__writes = writes;

export function answerFromTheWorld() {
  const own = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, location.href);
    if (!url.pathname.startsWith('/api/')) return own(input, init);
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    const query = url.searchParams;
    if (init?.method && init.method !== 'GET') {
      const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
      if (url.pathname === '/api/commands' && body?.action in views) return json({ ok: true, result: { view: views[body.action] } });
      writes.push({ path: url.pathname, body });
      if (url.pathname === '/api/commands') return json({ ok: true, result: { view: { saved: true } } });
      return json(gets[url.pathname] ?? { ok: true });
    }
    if (url.pathname === '/api/world') return json({ unavailable: [], entities: world(query.get('home'), query.get('kind') ?? '') });
    if (url.pathname === '/api/commands') return json({ result: { commands: query.has('home') ? commandsOf(query.get('home')!) : [{ name: 'artifacts.delete' }] } });
    if (url.pathname.endsWith('/home-file')) return json({ content: query.get('path') === 'SOUL.md' ? 'Curious and brief.' : '# Memory\n\n- Releases go out on Tuesday\n- The staging host is called birch\n' });
    return url.pathname in gets ? json(gets[url.pathname]) : json({ entities: [], unavailable: [] });
  };
}

/** A desktop shell with everything a settings page asks one for. */
export function shellWithEverything() {
  const replies: Record<string, unknown> = {
    'window.preferences': { menuBar: true, mode: 'working', active: true }, 'window.tray': { minimize: true },
    'permissions.status': { microphone: 'granted', camera: 'notDetermined', screen: 'denied', accessibility: 'granted', 'local-network': 'notDetermined' },
    'update.preferences': { channel: 'stable', delayDays: 1, version: '1.4.0', shell: '1.2.0' },
    'update.status': { available: true, release: '1.5.0', releaseIdentity: hash, stagedVersion: '1.5.0', stagedIdentity: hash, restart: true },
    'notify.permission': { permission: 'granted' },
  };
  window.fireShell = { version: 1, capabilities: [...Object.keys(replies), 'permissions.request', 'permissions.testLocalNetwork', 'window.action', 'update.control',
    'notify'], send: async (message: { type: string }) => replies[message.type] ?? true } as never;
}
