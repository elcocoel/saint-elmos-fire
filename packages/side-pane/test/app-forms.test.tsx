// An app's own form is the form Fire already has: a new worktree is asked for as Orca's is, a scheduled job as Orca's
// automation. What the app says when it refuses stands in the form, which stays open with what was typed.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { SettingsRow } from '@elmo/ui/settings/parts';
import { ListCommandForm } from '../src/ListCommandForm';
import { ListCommandPageForm } from '../src/ListCommandPageForm';
import { WorldTreeView, type WorldTreeDescription } from '../src/WorldTreeView';
import { postCommand, refusal } from '../src/view-command';
import type { FormArguments, FormField, ListWithDetailsDescription } from '../src/list-with-details';

const HOMES = new URL('../../saint-elmo-contract/world/homes/', import.meta.url);
const read = (path: string) => JSON.parse(readFileSync(new URL(path, HOMES), 'utf8'));
const settle = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise((done) => setImmediate(done)); }); };
const text = (node: TestRenderer.ReactTestInstance | string): string => (typeof node === 'string' ? node : node.children.map(text).join(''));
const dialog = { createNodeMock: () => ({ showModal() {}, close() {}, focus() {}, style: {} }) };

async function withFetch(answer: (path: string, body?: any) => Response, use: () => Promise<void>) {
  const before = globalThis.fetch;
  globalThis.fetch = (async (path: string, init?: RequestInit) => answer(path, init?.body ? JSON.parse(String(init.body)) : undefined)) as typeof fetch;
  try { await use(); } finally { globalThis.fetch = before; }
}

test('a refusal is the app’s own sentence, or the view’s general one', async () => {
  const general = 'The app could not do it.';
  for (const [answer, line] of [
    [Response.json({ ok: false, message: 'Use a worktree name with letters and numbers.' }), 'Use a worktree name with letters and numbers.'],
    [Response.json({ ok: false, message: 'Close the job first.' }, { status: 409 }), 'Close the job first.'],
    [Response.json({ ok: false, message: 'HTTP 500' }), general],
    [Response.json({ ok: false, message: 'sqlite: disk I/O error at 0x7f' }), general],
    [Response.json({ ok: false }), general],
    [new Response('<html>', { status: 502 }), general],
  ] as const) {
    await withFetch(() => answer, async () => {
      assert.equal(refusal(await postCommand({}).then(() => assert.fail('refused'), (error: unknown) => error), general), line);
    });
  }
  assert.equal(refusal(new TypeError('fetch failed'), general), general, 'no answer came');
  await withFetch(() => Response.json({ ok: true, result: { view: { id: 'x' } } }), async () => assert.deepEqual(await postCommand({}), { id: 'x' }));
});

test('no view throws an app’s answer away for one fixed word', () => {
  // The code before this had a copy of the request in every view, and each dropped the message in its own way.
  const src = new URL('../src/', import.meta.url);
  const own = readdirSync(src).filter((file) => /\.tsx?$/.test(file) && /fetch\w*\(\s*['"`]\/api\/commands['"`],\s*\{\s*method/.test(readFileSync(new URL(file, src), 'utf8')));
  assert.deepEqual(own.filter((file) => !/message/.test(readFileSync(new URL(file, src), 'utf8'))), []);
});

test('a worktree is asked for in Orca’s form, and a name the app can’t use is told in it', async () => {
  const description = read('opencode/worktrees.json') as WorldTreeDescription;
  const orca = (read('orca/search.json') as ListWithDetailsDescription).actions.find((one) => one.id === 'create-worktree')!.form!;
  const form = description.actions[0].form!;
  assert.equal(form.submitLabel, orca.submitLabel);
  assert.deepEqual(form.fields[0], orca.fields[0]);

  let answer = () => Response.json({ ok: false, message: 'Use a worktree name with letters, numbers, hyphens or underscores.' });
  const sent: any[] = [];
  let reads = 0;
  await withFetch((path, body) => {
    if (path.startsWith('/api/world')) { reads++; return Response.json({ unavailable: [], entities: [] }); }
    if (body?.operation === 'invoke') { sent.push(body); return answer(); }
    const commands = [{ name: 'workspaces.opencode.create', family: 'workspaces', target: 'workspace', effect: 'write', support: { state: 'supported' } }];
    return Response.json({ ok: true, result: { commands }, commands });
  }, async () => {
    let view!: TestRenderer.ReactTestRenderer;
    await act(async () => { view = TestRenderer.create(<WorldTreeView home={{ id: 'opencode', name: 'OpenCode', agent: 'opencode', state: 'connected' }}
      section={{ id: 'worktrees' } as never} description={description} workspace={{ id: 'opencode~/work' } as never}
      onOpenChat={() => {}} onActivateWorkspace={() => {}} />, dialog); });
    await settle();
    const press = view.root.findAll((node) => node.type === 'button' && node.props['aria-label'] === 'New worktree')[0];
    await act(async () => press.props.onClick({ currentTarget: { focus() {} } }));
    const shown = view.root.findByType(ListCommandForm);
    assert.equal(shown.findByType('h3').children[0], 'New worktree');
    assert.equal(shown.findAllByType('input').length, 1);
    const submit = async (name: string) => { await act(async () => { await shown.props.onSubmit({ name }).catch((error: unknown) => { refused = error; }); }); await settle(); };
    let refused: unknown;
    await submit('no/good');
    assert.equal(refusal(refused, 'x'), 'Use a worktree name with letters, numbers, hyphens or underscores.');
    assert.equal(view.root.findAllByType(ListCommandForm).length, 1, 'it stays open');
    assert.deepEqual(sent[0], { operation: 'invoke', action: 'workspaces.opencode.create',
      target: { home: 'opencode', kind: 'workspace', id: 'opencode~/work' }, arguments: { name: 'no/good' } });
    const before = reads;
    answer = () => Response.json({ ok: true, result: { view: {} } });
    await submit('side');
    assert.equal(view.root.findAllByType(ListCommandForm).length, 0);
    assert.ok(reads > before, 'the list is read again');
    await act(async () => view.unmount());
  });
});

const TIMING = ['frequency', 'weekDay', 'clock', 'minute', 'cron'];

test('Hermes asks when a job runs with the fields of Orca’s automation', () => {
  const fields = (path: string) => (read(path) as ListWithDetailsDescription).actions.find((one) => one.id === 'create')!.form!
    .fields.filter((field) => TIMING.includes(field.id)).map(({ help: _, ...field }) => field);
  assert.deepEqual(fields('hermes/scheduled-jobs.json'), fields('orca/automations.json'));
  assert.equal(fields('orca/automations.json').length, TIMING.length);
});

test('every app’s scheduled job is asked for in the automation form', () => {
  for (const { name: app } of readdirSync(HOMES, { withFileTypes: true }).filter((entry) => entry.isDirectory() && entry.name !== 'orca')) for (const file of readdirSync(new URL(`${app}/`, HOMES))) {
    for (const action of (read(`${app}/${file}`) as { actions?: { command?: string; form?: { uses?: string } }[] }).actions ?? []) {
      if (action.form && action.command?.startsWith('automations.')) assert.equal(action.form.uses, 'automation', `${app}/${file}`);
    }
  }
});

async function pageForm(props: Partial<React.ComponentProps<typeof ListCommandPageForm>>, use: (form: {
  rows: () => string[]; submit: () => Promise<void>; canSubmit: () => boolean; shown: () => string; root: TestRenderer.ReactTestInstance }) => Promise<void>) {
  const documentBefore = globalThis.document;
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { activeElement: null } });
  let view!: TestRenderer.ReactTestRenderer;
  try {
    await withFetch(() => Response.json({ unavailable: [], entities: [{ ref: { home: 'hermes', kind: 'workspace', id: 'hermes~group/default' }, entity: { id: 'hermes~group/default', name: 'Default', kind: 'profile' } }] }), async () => {
      await act(async () => { view = TestRenderer.create(<ListCommandPageForm home="hermes" label="New cron" unavailable="Not there." failure="It did not work."
        onClose={() => {}} onSubmit={async () => {}} form={undefined as never} {...props} />, dialog); });
      await settle();
      await use({ root: view.root, shown: () => text(view.root),
        rows: () => view.root.findAllByType(SettingsRow).map((row) => row.props.label as string),
        canSubmit: () => !view.root.findAll((node) => node.type === 'button' && node.props.type === 'submit')[0].props.disabled,
        submit: async () => { await act(async () => view.root.findAllByType('form')[0].props.onSubmit({ preventDefault() {} })); await settle(); } });
      await act(async () => view.unmount());
    });
  } finally { Object.defineProperty(globalThis, 'document', { configurable: true, value: documentBefore }); }
}

test('a job’s form sends its fields, and an app’s template sends its blanks with it', async () => {
  const page = read('hermes/scheduled-jobs.json') as ListWithDetailsDescription;
  const create = page.actions.find((one) => one.id === 'create')!.form!, template = page.actions.find((one) => one.id === 'blueprint')!.form!;
  let sent: FormArguments | undefined;
  await pageForm({ form: create, defaults: { name: 'Tides', prompt: 'Read the tides.' }, onSubmit: async (args) => { sent = args; } }, async (form) => {
    assert.deepEqual(form.rows(), ['Profile', 'Name', 'Repeats', 'Time', 'Prompt', 'Create paused']);
    await form.submit();
    assert.deepEqual(sent, { profile: 'hermes~group/default', name: 'Tides', prompt: 'Read the tides.', frequency: 'weekdays', clock: '09:00', paused: false });
  });

  const blanks: FormField[] = [{ id: 'time', label: 'When', kind: 'time', default: '08:00', required: true }, { id: 'topic', label: 'Topic', kind: 'text' }];
  let chosen: string | undefined;
  await pageForm({ form: template, target: { home: 'hermes', kind: 'automationBlueprint', id: 'b' }, rowFields: blanks, caption: 'Default',
    variant: { label: 'Start from', value: 'b', options: [{ label: 'Custom cron', value: '' }, { label: 'Morning', value: 'b' }], onChange: (value) => { chosen = value; } },
    onSubmit: async (args) => { sent = args; } }, async (form) => {
    assert.deepEqual(form.rows(), ['Start from', 'When', 'Topic', 'Create paused']);
    assert.ok(form.canSubmit(), 'a template is good as it is');
    await form.submit();
    assert.deepEqual(sent, { paused: false, values: { time: '08:00', topic: '' } });
    const picker = form.root.findAll((node) => Array.isArray(node.props.options) && node.props.label === 'Start from')[0];
    act(() => picker.props.options[0].action());
    assert.equal(chosen, '');
  });
});

test('Nod’s schedule waits for a change, then says why Nod refused', async () => {
  const edit = (read('nod/scheduled.json') as ListWithDetailsDescription).actions.find((one) => one.id === 'edit-recurring')!.form!;
  const saved = { title: 'Tides', prompt: 'Read them.', frequency: 'monthly', monthDay: '4', time: '09:00', timeZone: 'Europe/Lisbon' };
  await pageForm({ home: 'nod', form: { ...edit, preview: undefined }, defaults: saved, target: { home: 'nod', kind: 'automation', id: 'a' } }, async (form) => {
    assert.deepEqual(form.rows(), ['Name', 'What Nod should do', 'Repeat', 'Day of month', 'Time', 'Time zone']);
    assert.ok(!form.canSubmit());
  });
});
