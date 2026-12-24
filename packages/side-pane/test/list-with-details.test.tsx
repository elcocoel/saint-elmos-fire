import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import type { ReactElement } from 'react';
import type { ListCommand, ListWithDetailsDescription } from '../src/list-with-details';
import { arrangeList, displayValue, resolveListAction, scopedListTitle, workspaceDisplay } from '../src/list-with-details';
import calendarList from './fixtures/calendar-list.json';

type TestElement = {
  props: { role?: string; 'aria-haspopup'?: string; 'aria-checked'?: boolean; className?: string; 'aria-label'?: string;
    'aria-expanded'?: boolean; 'aria-pressed'?: boolean; 'aria-disabled'?: boolean; onClick: (event?: unknown) => void };
  children: readonly (TestElement | string)[];
  findAllByType: (tag: string) => TestElement[];
};
type TestView = { root: TestElement; toJSON: () => unknown; unmount: () => void };
const { act, create } = createRequire(import.meta.url)('react-test-renderer') as {
  act: (update: () => void | Promise<void>) => Promise<void>;
  create: (element: ReactElement) => TestView;
};

test('calendar lists keep root sessions in this directory and prefill the bound chat rename', () => {
  const description = calendarList as unknown as ListWithDetailsDescription;
  const context = {startWorkspace: 'opencode~/notes', workspaceLocations: [
    {id: 'opencode~/notes', path: '/notes', project: 'notes', projectName: 'Notes', workspaceName: 'notes'},
  ]};
  const now = +new Date(2026, 10, 27, 12);
  const earlier = +new Date(2026, 10, 26, 12);
  const session = (title: string, cwd: string, lastActiveAt: number, sessionType: string) => ({
    ref: {home: 'opencode', kind: 'vaultRecord', id: title},
    entity: {title, cwd, lastActiveAt, sessionType, chat: 'opencode~hosted'},
  });
  const named = session('Tide log', '/notes', now, 'session');
  const rows = [named, session('Nested', '/notes/nested', now, 'session'), session('Archive', '/notes', now, 'archived'),
    session('Older', '/notes', earlier, 'session'), session('Child', '/notes', earlier, 'child')];
  assert.equal(scopedListTitle(description, context, 'workspace'), 'Sessions for Notes');
  assert.equal(scopedListTitle(description, context, 'all'), 'Sessions');
  const scoped = arrangeList(description, context, rows, {scope: 'workspace', query: '', now});
  assert.equal(scoped.groups[0].label, 'Today');
  assert.deepEqual(scoped.groups.map(group => group.rows.map(row => row.entity.title)), [['Tide log'], ['Older']]);
  assert.equal(arrangeList(description, context, rows, {scope: 'all', query: '', now}).count, 3);
  const binding = description.actions.find(action => action.id === 'rename')!;
  const rename = resolveListAction(description, binding, [{name: binding.command, family: 'chats', target: 'chat',
    effect: 'write', confirm: 'none', support: {state: 'supported'}}], named);
  assert.deepEqual(rename?.target, {home: 'opencode', kind: 'chat', id: 'opencode~hosted'});
  assert.deepEqual(rename?.formDefaults, {title: 'Tide log'});
});

const spec: ListWithDetailsDescription = {
  version: 1, home: 'scheduler', section: 'jobs', kind: 'list-with-details', families: ['automations'],
  header: {
    title: 'Jobs', scope: { field: 'folder', host: 'machine', aliases: 'otherFolders',
      options: [{ id: 'workspace', label: 'Workspace' }, { id: 'project', label: 'Project' }, { id: 'all', label: 'All' }] },
    search: { label: 'Find a job', fields: ['name'] },
    group: [{ id: 'status', label: 'Status', field: 'status', order: ['Paused', 'Active'] }],
    sort: [{ id: 'recent', label: 'Newest first', field: 'when', format: 'time', direction: 'desc' }],
  },
  collections: [{ id: 'jobs', entity: 'automation', family: 'automations', row: { title: 'name', fallback: 'Untitled job',
    meta: [{ label: 'Steps', field: 'steps', format: 'count', suffix: 'steps' }],
    workspace: { field: 'folder', branch: 'branch', current: 'Current checkout', unavailable: 'Checkout unavailable' },
  } }],
  detail: { blocks: [
    { id: 'schedule', kind: 'text', label: 'Schedule', field: 'schedule' },
    { id: 'input', kind: 'text', label: 'Input', field: 'input', fallbackRole: 'request' },
    { id: 'log', kind: 'messages', label: 'Latest entries', field: 'log', role: 'type', text: 'body',
      roles: { request: 'Request', result: 'Result' }, limit: 3, omitTitleFor: 'request' },
    { id: 'folder', kind: 'workspace', label: 'Checkout' },
    { id: 'owner', kind: 'text', label: 'Owner', empty: 'Unassigned' },
  ] },
  actions: [{
    id: 'refresh', label: 'Refresh', command: 'automations.list', slot: 'header',
    target: { kind: 'none' }, arguments: { force: { literal: true } }, onResult: 'refresh',
  }, {
    id: 'delete', label: 'Delete job', command: 'automations.delete', slot: 'row-menu', target: { kind: 'row' },
    arguments: { path: { field: 'folder' } }, onResult: 'refresh',
  }],
  states: { empty: 'No jobs', noMatches: 'No matches', loading: 'Loading jobs', unavailable: 'Jobs unavailable',
    previewEmpty: 'No history', actionFailed: 'It failed' },
};

const row = (id: string, name: string, status: string, when: string, folder = '/project') => ({
  ref: { home: spec.home, kind: 'automation', id },
  entity: { name, status, when, folder, schedule: 'Every Friday', machine: 'local', steps: 2,
    log: [{ type: 'request', body: name }, { type: 'result', body: 'Index rebuilt' }], noise: { task_id: 'hidden' } },
});
const paused = row('pause', 'Paused job', 'Paused', '2026-01-01');
const active = row('run', 'Active job', 'Active', '2026-02-01');
const other = row('other', 'Elsewhere', 'Active', '2026-03-01', '/project-other');
const remote = { ...paused, ref: { ...paused.ref, id: 'remote' }, entity: { ...paused.entity, machine: 'remote:other' } };
const linked = row('linked', 'Linked', 'Active', '2026-04-01', '/branches/linked');
const workspace = { id: 'w', name: 'Project', path: '/project', status: null, lastActivityAt: null,
  unread: false, pinned: false, unregistered: false, chats: [] };
const placement = { workspace, workspaceLocations: [
  { path: '/project', project: 'p', projectName: 'Project', workspaceName: 'Main', branch: 'main' },
  { path: '/branches/linked', project: 'p', projectName: 'Project', workspaceName: 'Linked' },
] };
const commands = [
  { name: 'automations.list', family: 'automations', target: 'none', effect: 'read' as const,
    confirm: 'none' as const, support: { state: 'supported' } },
  { name: 'automations.delete', family: 'automations', target: 'automation', effect: 'destructive' as const,
    confirm: 'human' as const, support: { state: 'supported' } },
];

test('scope, search and sort keep ordered groups and actual World row identities', () => {
  const arrange = (scope: 'workspace' | 'project' | 'all', query = '') => arrangeList(spec, placement,
    [active, paused, linked, remote, other], { scope, query, group: 'status', sort: 'recent' });
  assert.deepEqual(arrange('workspace').groups.map(g => [g.label, ...g.rows.map(r => r.ref.id)]),
    [['Paused', 'pause'], ['Active', 'run']]);
  assert.deepEqual(arrange('project').groups[1].rows.map(r => r.ref.id), ['linked', 'run']);
  assert.deepEqual(arrange('all', 'elsewhere').groups.map(g => g.rows[0].ref.id), ['other']);
  assert.equal(arrange('workspace', 'elsewhere').state, 'noMatches');
  assert.equal(arrangeList(spec, placement, [], { scope: 'workspace', query: 'elsewhere' }).state, 'empty');
});

test('a field filter separates same-named rows by their World references', () => {
  const description: ListWithDetailsDescription = { ...spec, header: { ...spec.header, filter: {
    label: 'Profile', all: 'All profiles', field: 'owner',
    source: { entity: 'workspace', value: 'id', label: 'name', where: { field: 'kind', equals: 'profile' } },
  } } };
  const rows = [paused, active].map((item, index) => ({ ...item,
    entity: { ...item.entity, name: 'Shared name', owner: `owner-${index}` },
  }));
  const arrange = (filter?: string) => arrangeList(description, placement, rows, { scope: 'all', query: 'shared', filter });
  assert.deepEqual(arrange().groups[0].rows.map(item => item.ref.id), ['pause', 'run']);
  assert.deepEqual(arrange('owner-1').groups[0].rows.map(item => item.ref.id), ['run']);
  assert.equal(arrange('owner-2').state, 'empty');
});

test('the scope menu uses the description’s labels and filters by the chosen World value', async () => {
  const { ListWithDetailsView } = await import('../src/ListWithDetailsView');
  const description = { ...spec, header: { title: 'Jobs', filter: {
    label: 'Team', all: 'Every team', field: 'owner',
    source: { entity: 'workspace', value: 'id', label: 'name' },
  } } };
  const before = globalThis.fetch;
  globalThis.fetch = async url => {
    if (String(url).includes('/api/commands')) return Response.json({ result: { commands } });
    const entities = String(url).includes('kind=workspace')
      ? [{ ref: { home: spec.home, kind: 'workspace' }, entity: { id: 'blue', name: 'Blue team' } }]
      : [paused, { ...active, entity: { ...active.entity, owner: 'blue' } }];
    return Response.json({ ok: true, entities, unavailable: [] });
  };
  let renderer: TestView | undefined;
  try {
    await act(async () => { renderer = create(<ListWithDetailsView description={description} {...placement}
      home={{ id: spec.home, name: 'Scheduler', agent: '', state: 'connected' }}
      section={{ id: spec.section, label: 'Jobs', icon: 'list', view: spec.section }}
      onOpenChat={() => {}} onActivateWorkspace={() => {}} />); });
    const buttons = () => renderer!.root.findAllByType('button');
    const trigger = () => buttons().find(button => button.props['aria-haspopup'] === 'menu')!;
    const choices = () => buttons().filter(button => button.props.role === 'menuitemradio');
    const rows = () => buttons().filter(button => button.props.className === 'fm-list-row-button');
    const open = () => act(async () => { trigger().props.onClick({ currentTarget: { closest: () => null, focus() {} } }); });
    assert.equal(trigger().props['aria-label'], 'Team, Every team');
    assert.equal(rows().length, 2);
    await open();
    assert.deepEqual(choices().map(button => button.props['aria-checked']), [true, false]);
    await act(async () => { choices()[1].props.onClick(); });
    assert.equal(trigger().props['aria-label'], 'Team, Blue team');
    assert.equal(trigger().props['aria-expanded'], false);
    assert.deepEqual(rows().map(button => button.findAllByType('strong')[0].children), [['Active job']]);
    await open();
    await act(async () => { choices()[0].props.onClick(); });
    assert.equal(rows().length, 2);
  } finally {
    await act(async () => { renderer?.unmount(); });
    globalThis.fetch = before;
  }
});

test('row age, counts and checkout metadata use typed, compact display values', () => {
  const meta = { field: 'when', format: 'relative-time' as const };
  assert.equal(displayValue(paused.entity, meta, placement, undefined, Date.parse('2026-01-01T00:17:50Z')), '17m ago');
  assert.equal(displayValue({ when: 'unknown' }, meta, placement), undefined);
  const settings = spec.collections[0].row.workspace!;
  assert.deepEqual(workspaceDisplay(paused.entity, settings, spec.header.scope, placement),
    { status: 'Current checkout', label: 'main', path: 'project' });
  assert.equal(workspaceDisplay(linked.entity, settings, spec.header.scope, placement)?.status, undefined);
  assert.equal(workspaceDisplay(remote.entity, settings, spec.header.scope, placement)?.status, 'Checkout unavailable');
  assert.equal(workspaceDisplay({ ...remote.entity, folder: 'C:\\private\\project\\worktree' },
    settings, spec.header.scope, placement)?.path, 'project/worktree');
});

test('bindings require advertised capabilities, matching targets and present inputs', () => {
  assert.deepEqual(resolveListAction(spec, spec.actions[1], commands, paused)?.arguments, { path: '/project' });
  assert.deepEqual(resolveListAction(spec, spec.actions[1], commands, paused)?.target, paused.ref);
  assert.equal(resolveListAction(spec, spec.actions[1], commands, paused)?.confirm, true);
  assert.equal(resolveListAction(spec, spec.actions[1], commands, { ...paused, entity: {} }), undefined);
  assert.equal(resolveListAction(spec, spec.actions[1], [{ ...commands[1], target: 'workspace' }], paused), undefined);
  assert.equal(resolveListAction(spec, spec.actions[1], [{ ...commands[1], support: { state: 'denied' } }], paused), undefined);
});

test('an expanded action above the details opens the chat returned by its command after refreshing', async () => {
  const { ListWithDetailsView } = await import('../src/ListWithDetailsView');
  const description = { ...spec, detail: { ...spec.detail, actions: 'before' as const }, actions: [{
    id: 'resume', label: 'Resume', command: 'automations.resume', slot: 'detail' as const,
    target: { kind: 'row' as const }, onResult: 'open-chat' as const, resultChat: 'sessionId',
  }] };
  const before = globalThis.fetch;
  const effects: string[] = [];
  globalThis.fetch = async (url, options) => {
    if (options?.method === 'POST') return Response.json({ ok: true, result: { view: { sessionId: 'chat-2' } } });
    if (String(url).startsWith('/api/commands')) return Response.json({ result: { commands: [{
      ...commands[1], name: 'automations.resume', effect: 'write', confirm: 'none',
    }] } });
    return Response.json({ ok: true, entities: [paused], unavailable: [] });
  };
  let renderer: TestView | undefined;
  try {
    await act(async () => { renderer = create(<ListWithDetailsView description={description} {...placement}
      home={{ id: spec.home, name: 'Scheduler', agent: '', state: 'connected' }}
      section={{ id: spec.section, label: 'Jobs', icon: 'list', view: spec.section }}
      refreshSectionTree={async () => { effects.push('refresh'); }} onOpenChat={id => effects.push(id)} onActivateWorkspace={() => {}} />); });
    const buttons = () => renderer!.root.findAllByType('button');
    await act(async () => { buttons().find(button => button.props.className === 'fm-list-row-button')!.props.onClick(); });
    await act(async () => { buttons().find(button => button.children.includes('Resume'))!.props.onClick({ currentTarget: {} }); });
    assert.deepEqual(effects, ['refresh', 'chat-2']);
    assert.match(JSON.stringify(renderer!.toJSON()), /Resume.*Every Friday/);
  } finally {
    await act(async () => { renderer?.unmount(); });
    globalThis.fetch = before;
  }
});

test('refresh keeps the selected detail open and invokes the advertised command', async () => {
  const { ListWithDetailsView } = await import('../src/ListWithDetailsView');
  const before = globalThis.fetch;
  let rows = [paused, active];
  let release: ((response: Response) => void) | undefined;
  let reads = 0;
  const calls: unknown[] = [];
  globalThis.fetch = async (url, options) => {
    if (options?.method === 'POST') {
      calls.push(JSON.parse(String(options.body)));
      return Response.json({ ok: true });
    }
    if (String(url).startsWith('/api/commands')) return Response.json({ result: { commands } });
    if (++reads === 1) return new Promise(resolve => { release = resolve; });
    return Response.json({ ok: true, entities: rows, unavailable: [] });
  };
  let renderer: TestView | undefined;
  const output = () => JSON.stringify(renderer!.toJSON());
  try {
    await act(async () => {
      renderer = create(<ListWithDetailsView description={spec} {...placement}
        home={{ id: spec.home, name: 'Scheduler', agent: '', state: 'connected' }}
        section={{ id: spec.section, label: 'Jobs', icon: 'list', view: spec.section }} onOpenChat={() => {}} onActivateWorkspace={() => {}} />);
    });
    assert.match(output(), /Loading jobs/);
    await act(async () => { release!(Response.json({ ok: true, entities: rows, unavailable: [] })); });
    const root = renderer!.root;
    const job = () => root.findAllByType('button').find(b => b.props.className === 'fm-list-row-button' && b.findAllByType('strong').some(t => t.children.includes('Paused job')))!;
    await act(async () => { job().props.onClick(); });
    assert.match(output(), /2 steps/);
    assert.match(output(), /Every Friday/);
    assert.match(output(), /Input.*Paused job.*Latest entries.*Result.*Index rebuilt.*Checkout.*Owner.*Unassigned/);
    assert.doesNotMatch(output(), /task_id/);
    rows = [active, { ...paused, entity: { ...paused.entity, schedule: 'Every Monday' } }];
    await act(async () => { root.findAllByType('button').find(b => b.props['aria-label'] === 'Refresh')!.props.onClick({}); });
    assert.equal(job().props['aria-expanded'], true);
    assert.match(output(), /Every Monday/);
    assert.deepEqual(calls, [{ operation: 'invoke', action: 'automations.list', arguments: { force: true } }]);
  } finally {
    await act(async () => { renderer?.unmount(); });
    globalThis.fetch = before;
  }
});

test('a choice row shows the current value and directly invokes the bound action', async () => {
  const { ListWithDetailsView } = await import('../src/ListWithDetailsView');
  const description: ListWithDetailsDescription = {
    ...spec, header: { title: 'Choose a job', fixedGroup: { field: 'status', order: ['Paused', 'Active'], unlabeled: 'Paused' } },
    collections: [{ ...spec.collections[0], row: { title: 'name', fallback: 'Job', excerpt: 'description',
      titleMark: { field: 'status', in: ['Active'] }, choice: { field: 'current', label: 'Current' } } }],
    detail: { blocks: [] },
    actions: [{ id: 'activate', label: 'Activate', slot: 'choice', command: 'automations.resume',
      target: { kind: 'row' }, when: [{ field: 'current', in: [false] }], onResult: 'refresh' }],
  };
  const before = globalThis.fetch;
  const calls: unknown[] = [];
  let current = paused.ref.id;
  globalThis.fetch = async (url, options) => {
    if (options?.method === 'POST') {
      const request = JSON.parse(String(options.body));
      calls.push(request);
      current = request.target.id;
      return Response.json({ ok: true });
    }
    if (String(url).startsWith('/api/commands')) return Response.json({ result: { commands: [{
      ...commands[1], name: 'automations.resume', effect: 'write', confirm: 'none',
    }] } });
    return Response.json({ ok: true, entities: [active, paused].map(row => ({
      ...row, entity: { ...row.entity, current: row.ref.id === current, description: row === paused ? 'Native explanation' : undefined },
    })), unavailable: [] });
  };
  let renderer: TestView | undefined;
  try {
    await act(async () => { renderer = create(<ListWithDetailsView description={description} {...placement}
      home={{ id: spec.home, name: 'Scheduler', agent: '', state: 'connected' }}
      section={{ id: spec.section, label: 'Jobs', icon: 'list', view: spec.section }}
      onOpenChat={() => {}} onActivateWorkspace={() => {}} />); });
    const rows = () => renderer!.root.findAllByType('button').filter(button => button.props.className === 'fm-list-row-button');
    const [first, second] = rows();
    assert.deepEqual(first.findAllByType('strong')[0].children, ['Paused job']);
    assert.deepEqual(second.findAllByType('code')[0].children, ['Active job']);
    assert.equal(first.props['aria-pressed'], true);
    assert.equal(first.props['aria-expanded'], undefined);
    assert.equal(first.props['aria-disabled'], true);
    assert.match(JSON.stringify(renderer!.toJSON()), /Native explanation/);
    assert.deepEqual(renderer!.root.findAllByType('h3').flatMap(node => node.findAllByType('small').map(s => s.children)), [['1']]);
    assert.equal(renderer!.root.findAllByType('select').length, 0);
    await act(async () => { first.props.onClick(); });
    await act(async () => { second.props.onClick({ currentTarget: {} }); });
    assert.deepEqual(calls, [{ operation: 'invoke', action: 'automations.resume', target: active.ref, arguments: {} }]);
    assert.deepEqual(rows().map(button => button.props['aria-pressed']), [false, true]);
    assert.equal(renderer!.root.findAllByType('button').some(button => button.children.includes('Activate')), false);
  } finally {
    await act(async () => { renderer?.unmount(); });
    globalThis.fetch = before;
  }
});

test('boolean metadata distinguishes a false value from an absent value', () => {
  const field = { field: 'enabled', format: 'boolean' as const, labels: { true: 'Enabled', false: 'Paused' } };
  assert.equal(displayValue({ enabled: false }, field, {}), 'Paused');
  assert.equal(displayValue({}, field, {}), undefined);
});

test('mixed result lists match, filter and group each collection independently', () => {
  const description: ListWithDetailsDescription = {
    ...spec,
    header: { title: 'Jump to…', search: { label: 'Search', fields: ['name'] } },
    collections: [
      { ...spec.collections[0], label: 'Jobs' },
      { id: 'tabs', family: 'placement', entity: 'hostTab', label: 'Browser tabs',
        search: ['title'], where: [{ field: 'type', in: ['browser'] }], row: { title: 'title', fallback: 'Tab' } },
    ],
  };
  const tab = (id: string, type: string) => ({
    ref: { home: spec.home, kind: 'hostTab', id }, entity: { title: 'Active project', type },
  });
  const list = arrangeList(description, {},
    [tab('terminal', 'terminal'), tab('browser', 'browser'), active, paused], { scope: 'all', query: 'active' });
  assert.deepEqual(list.groups.map(group => [group.label, ...group.rows.map(item => item.ref.id)]),
    [['Jobs', 'run'], ['Browser tabs', 'browser']]);
});

test('server-scoped filters keep rows from all providers in the returned scope', () => {
  const description: ListWithDetailsDescription = {
    ...spec, header: { title: 'Tasks', filter: { label: 'Project', all: 'Select project', field: 'owner', query: 'repo',
      source: { entity: 'repo', label: 'name', value: 'id' } } },
  };
  const snapshot = [paused, active].map(record => ({ ...record, entity: { ...record.entity, owner: 'provider-project' } }));
  assert.equal(arrangeList(description, {}, snapshot, { scope: 'all', query: '', filter: 'repo-project' }).count, 2);
});

test('jump queries find open tabs by workspace marks and can filter to one result collection', () => {
  const description: ListWithDetailsDescription = {
    ...spec, header: { title: 'Jump', search: { label: 'Search', fields: ['name'], matchMarks: true },
      filter: { label: 'Filter', all: 'All', by: 'collection', options: [{ value: 'tabs', label: 'Open tabs' }] } },
    collections: [
      { ...spec.collections[0], label: 'Workspaces' },
      { id: 'tabs', label: 'Open tabs', family: 'placement', entity: 'hostTab', search: ['title'],
        row: { title: 'title', fallback: 'Tab', meta: [{ label: 'Workspace', field: 'workspace', format: 'workspace-name' }] } },
    ],
  };
  const rows = [paused, { ref: { home: spec.home, kind: 'hostTab', id: 'tab' },
    entity: { title: 'Terminal 1', workspace: 'attached' } }];
  const result = arrangeList(description, {
    workspaceLocations: [{ id: 'attached', path: '/tmp/fixture', project: 'example', projectName: 'Example', workspaceName: 'Tide notes' }],
  }, rows, { scope: 'all', query: 'tide', filter: 'tabs' });
  assert.deepEqual(result.groups.map(group => [group.label, group.rows[0].ref.id]), [['Open tabs', 'tab']]);
});


test('a list header can start a chat in the home’s default workspace', () => {
  const action = { id: 'start', label: 'New session', command: 'chats.start', slot: 'header',
    target: { kind: 'workspace' }, onResult: 'open-chat' } as const;
  const command = { name: 'chats.start', family: 'chats', target: 'workspace', effect: 'write',
    confirm: 'none', support: { state: 'supported' } } as const;
  const description = { ...spec, families: ['chats'] };
  assert.deepEqual(resolveListAction(description, action, [command], undefined, { startWorkspace: 'scheduler~default' })?.target,
    { home: 'scheduler', kind: 'workspace', id: 'scheduler~default' });
  assert.equal(resolveListAction(description, action, [command], undefined, { startWorkspace: 'orca~default' }), undefined);
});

test('folder marks keep the full path on hover', async () => {
  const { WorkspaceFolderMark } = await import('@elmo/ui/WorkspaceFolderMark');
  const view = create(<WorkspaceFolderMark path="/private/tmp/project/" />);
  const mark = view.root.findAllByType('span').find(node => node.children.includes('project'));
  assert.ok(mark);
  const { renderToStaticMarkup } = await import('react-dom/server');
  const html = renderToStaticMarkup(<WorkspaceFolderMark path={String.raw`C:\work\repo`} />);
  assert.match(html, /title="C:\\work\\repo"/);
  assert.match(html, />repo<\/span>/);
  assert.equal(displayValue({ at: 1_000 }, { field: 'at', format: 'relative-time-long' }, {}, undefined, 121_000),
    '2 minutes ago');
});

test('secondary facets use the active tab and intersect with one another and search', () => {
  const description: ListWithDetailsDescription = { ...spec, header: { ...spec.header,
    filter: { label: 'View', field: 'status', options: [{ label: 'Active', value: 'Active' }] },
    facets: [
      { id: 'source', label: 'Source', all: 'All', field: 'source', tab: 'Active' },
      { id: 'type', label: 'Type', all: 'All', field: 'type', tab: 'Active' },
    ],
  } };
  const entry = (base: typeof active, source: string, type: string) => ({ ...base, entity: { ...base.entity, source, type } });
  const rows = [entry(active, 'Native', 'Scheduled'), entry(other, 'Local', 'Scheduled'),
    entry(linked, 'Native', 'Manual'), entry(paused, 'Remote', 'Manual')];
  const visible = arrangeList(description, placement, rows, {
    scope: 'all', filter: 'Active', query: 'job', facets: { source: 'Native', type: 'Scheduled' },
  });
  assert.deepEqual(visible.groups[0].rows.map(r => r.ref.id), ['run']);
  assert.deepEqual(visible.facets.map(facet => facet.choices.map(option => option.label)),
    [['All', 'Local', 'Native'], ['All', 'Manual', 'Scheduled']]);
  const inactive = arrangeList(description, placement, rows, {
    scope: 'all', filter: 'Paused', query: '', facets: { source: 'Native' },
  });
  assert.deepEqual(inactive.groups[0].rows.map(r => r.ref.id), ['pause']);
  assert.deepEqual(inactive.facets, []);
});

test('threaded sorting keeps parents ahead of their forks and ranks each family by its newest activity', () => {
  const child = (id: string, when: string, parent?: string) => ({
    ...row(id, id, 'Active', when),
    entity: { ...row(id, id, 'Active', when).entity, parent },
  });
  const input = [
    child('older-parallel', '2026-04-01'), child('root', '2026-01-01'),
    child('fork', '2026-05-01', 'root'), child('sibling', '2026-04-10', 'root'),
    child('nested', '2026-06-01', 'fork'),
  ];
  const threaded = { ...spec, header: { ...spec.header, sort: [
    { id: 'threaded', label: 'Threaded', field: 'when', format: 'time', direction: 'desc', parent: 'parent' },
  ] } } satisfies ListWithDetailsDescription;
  const result = arrangeList(threaded, placement, input, { scope: 'all', query: '', sort: 'threaded' });
  assert.deepEqual(result.groups[0].rows.map(r => r.ref.id), ['root', 'fork', 'nested', 'sibling', 'older-parallel']);
  assert.deepEqual([...result.depths!.values()], [0, 1, 2, 1, 0]);
});

test('a long history comes in pages without raw, narrowed to the scope on the engine, and draws only rows in view', async () => {
  const { ListWithDetailsView } = await import('../src/ListWithDetailsView');
  const agents = (await import('../../saint-elmo-contract/world/homes/orca/agents.json')).default as unknown as ListWithDetailsDescription;
  const total = 600;
  const sessions = Array.from({ length: total }, (_, index) => ({
    ref: { home: 'orca', kind: 'vaultRecord', id: 'session-' + index },
    entity: { title: 'Session ' + index, agent: 'codex', cwd: index % 2 ? '/project' : '/elsewhere', machine: 'local',
      lastActiveAt: Date.UTC(2026, 10, 1) - index * 60_000, messageCount: 3 },
  }));
  const before = globalThis.fetch;
  const asked: URLSearchParams[] = [];
  globalThis.fetch = async url => {
    if (String(url).startsWith('/api/commands')) return Response.json({ result: { commands: [] } });
    const params = new URL(String(url), 'http://fire').searchParams;
    asked.push(params);
    const scoped = params.getAll('scopePath').length ? sessions.filter(row => row.entity.cwd === '/project') : sessions;
    const offset = Number(params.get('offset') ?? 0);
    const limit = Number(params.get('limit'));
    return Response.json({ ok: true, entities: scoped.slice(offset, offset + limit), unavailable: [],
      page: { offset, limit, total: scoped.length } });
  };
  let renderer: TestView | undefined;
  const settle = async () => { for (let turn = 0; turn < 8; turn++) await act(async () => { await new Promise(done => setTimeout(done, 5)); }); };
  try {
    await act(async () => { renderer = create(<ListWithDetailsView description={agents} {...placement}
      home={{ id: 'orca', name: 'Orca', agent: '', state: 'connected' }}
      section={{ id: 'agents', label: 'Agents', icon: 'list', view: 'agents' }}
      onOpenChat={() => {}} onActivateWorkspace={() => {}} />); });
    await settle();
    // the workspace scope first: only its paths, asked of the engine, in pages of 250 without raw
    assert.deepEqual(asked[0].getAll('scopePath'), ['/project']);
    assert.equal(asked[0].get('limit'), '250');
    assert.equal(asked[0].get('omit'), 'raw');
    // grouped by project, so every page comes in (300 in scope: the first page, then the rest)
    assert.deepEqual(asked.map(params => params.get('offset')), [null, '250']);
    const count = () => renderer!.root.findAll(node => node.props.className === 'fm-list-result')[0]
      .findAllByType('span')[0].children.join('');
    assert.equal(count(), '300 sessions');
    const drawn = () => renderer!.root.findAll(node => node.type === 'li' && node.props.className === 'fm-list-row').length;
    assert.ok(drawn() > 0 && drawn() <= 40, `drew ${drawn()} rows of 300`);
    // All: the whole history, still drawn only around the view
    const all = renderer!.root.findAllByType('button').find(button => button.children.includes('All'))!;
    await act(async () => { all.props.onClick(); });
    await settle();
    assert.deepEqual(asked.slice(2).map(params => [params.getAll('scopePath').length, params.get('offset')]),
      [[0, null], [0, '250'], [0, '500']]);
    assert.equal(count(), '600 sessions');
    assert.ok(drawn() <= 40, `drew ${drawn()} rows of 600`);
  } finally {
    await act(async () => { renderer?.unmount(); });
    globalThis.fetch = before;
  }
});

test('jump search orders native recents and retains all open tabs when a query is entered', async () => {
  const { default: search } = await import('../../saint-elmo-contract/world/homes/orca/search.json');
  const description = search as unknown as ListWithDetailsDescription;
  const tab = (id: string, recentRank?: number) => ({
    ref: { home: 'orca', kind: 'hostTab', id },
    entity: { title: id, type: 'terminal', terminal: 'term-' + id, recentRank },
  });
  const rows = [tab('Old shell', 2), tab('Unranked shell'), tab('Recent shell', 0)];
  const recents = arrangeList(description, {}, rows, { scope: 'all', query: '' });
  assert.equal(recents.groups[0].label, 'Recent tabs');
  assert.deepEqual(recents.groups[0].rows.map(row => row.ref.id), ['Recent shell', 'Old shell', 'Unranked shell']);
  const matches = arrangeList(description, {}, rows, { scope: 'all', query: 'unranked' });
  assert.equal(matches.groups[0].label, 'Open tabs');
  assert.deepEqual(matches.groups[0].rows.map(row => row.ref.id), ['Unranked shell']);
});

test('native terminal Search actions use the terminal handle while hosted chats keep their own identity', async () => {
  const { default: search } = await import('../../saint-elmo-contract/world/homes/orca/search.json');
  const description = search as unknown as ListWithDetailsDescription;
  const nativeRow = { ref: { home: 'orca', kind: 'hostTab', id: 'tab-id' },
    entity: { type: 'terminal', terminal: 'term-handle' } };
  const catalog: ListCommand[] = [
    { name: 'terminals.focus', family: 'terminals', target: 'terminal', effect: 'write', confirm: 'none', support: { state: 'supported' } },
    { name: 'terminals.readSurface', family: 'terminals', target: 'terminal', effect: 'read', confirm: 'none', support: { state: 'supported' } },
    { name: 'terminals.send', family: 'terminals', target: 'terminal', effect: 'write', confirm: 'none', support: { state: 'supported' } },
    { name: 'chats.reopen', family: 'chats', target: 'chat', effect: 'write', confirm: 'none', support: { state: 'supported' } },
  ];
  const terminalAction = description.actions.find(action => action.id === 'open-terminal');
  assert.ok(terminalAction);
  const open = resolveListAction(description, terminalAction, catalog, nativeRow);
  assert.deepEqual(open?.target, { home: 'orca', kind: 'terminal', id: 'term-handle' });
  assert.deepEqual(open?.arguments, { navigation: 'caller' });
  const chatAction = description.actions.find(action => action.id === 'open-tab')!;
  const chatRow = { ...nativeRow, entity: { type: 'agent-session', chat: 'hosted-chat' } };
  assert.equal(resolveListAction(description, terminalAction, catalog, chatRow), undefined);
  assert.equal(resolveListAction(description, chatAction, catalog, chatRow)?.target?.id, 'hosted-chat');
});

test('task provider and status filters compose within the selected project', async () => {
  const { default: data } = await import('../../saint-elmo-contract/world/homes/orca/tasks.json');
  const description = data as unknown as ListWithDetailsDescription;
  const issue = (id: string, providerLabel: string, stateLabel: string) => ({
    ref: { home: 'orca', kind: 'hostedWorkItem', id }, entity: { title: id, providerLabel, stateLabel },
  });
  const rows = [issue('One', 'GitHub', 'Open'), issue('Two', 'GitHub', 'Closed'), issue('Three', 'Jira', 'Open')];
  const result = arrangeList(description, {}, rows, { scope: 'all', query: '', filter: 'reef',
    facets: { provider: 'GitHub', status: 'Open' } });
  assert.deepEqual(result.groups.flatMap(group => group.rows.map(row => row.ref.id)), ['One']);
});


test('a chat-scoped header action only targets the active chat in its own home', () => {
  const description = { ...spec, home: 'opencode', families: ['terminals'] };
  const binding = { id: 'create', label: 'New terminal', command: 'terminals.opencode.create',
    slot: 'header', target: { kind: 'chat' }, onResult: 'refresh' } as const;
  const command: ListCommand = { name: binding.command, family: 'terminals', target: 'chat',
    effect: 'write', confirm: 'none', support: { state: 'supported' } };
  assert.deepEqual(resolveListAction(description, binding, [command], undefined, { chatId: 'opencode~session' })?.target,
    { home: 'opencode', kind: 'chat', id: 'opencode~session' });
  assert.equal(resolveListAction(description, binding, [command], undefined, { chatId: 'orca~session' }), undefined);
  assert.equal(resolveListAction(description, binding, [command], undefined, {}), undefined);
});

test('in Settings a page opens on its list, and a gallery shows its cards there', async () => {
  const { ListWithDetailsView } = await import('../src/ListWithDetailsView');
  const before = globalThis.fetch;
  globalThis.fetch = async url => String(url).startsWith('/api/commands') ? Response.json({ result: { commands } })
    : Response.json({ ok: true, entities: [paused, active], unavailable: [] });
  const drawn = async (description: ListWithDetailsDescription) => {
    let view: TestView | undefined;
    await act(async () => {
      view = create(<ListWithDetailsView description={description} page {...placement}
        home={{ id: spec.home, name: 'Scheduler', agent: '', state: 'connected' }}
        section={{ id: spec.section, label: 'Jobs', icon: 'list', view: spec.section }} onOpenChat={() => {}} onActivateWorkspace={() => {}} />);
    });
    const names = view!.root.findAllByType('button').filter(button => /fm-list-row-button|fm-gallery-card-open/.test(button.props.className ?? ''));
    const open = names.filter(button => button.props['aria-expanded']).length;
    await act(async () => { view!.unmount(); });
    return [names.length, open];
  };
  try {
    assert.deepEqual(await drawn({ ...spec, detail: { ...spec.detail, initial: 'first' } }), [2, 0]);
    assert.deepEqual(await drawn({ ...spec, kind: 'gallery', gallery: { card: { source: 'schedule' } } } as unknown as ListWithDetailsDescription), [2, 0]);
  } finally { globalThis.fetch = before; }
});
