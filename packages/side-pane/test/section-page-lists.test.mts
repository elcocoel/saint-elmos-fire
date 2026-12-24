import assert from 'node:assert/strict';
import test from 'node:test';
import type { ListCommand, ListWithDetailsDescription, OptionSource } from '../src/list-with-details';
import { arrangeList, displayValue, optionRead, resolveListAction, worldOptions } from '../src/list-with-details';
import automationsJson from '../../saint-elmo-contract/world/homes/orca/automations.json' with { type: 'json' };
import skillsJson from '../../saint-elmo-contract/world/homes/orca/skills.json' with { type: 'json' };
import artifactsJson from '../../saint-elmo-contract/world/homes/orca/artifacts.json' with { type: 'json' };
import tasksJson from '../../saint-elmo-contract/world/homes/orca/tasks.json' with { type: 'json' };
import dashboardJson from '../../saint-elmo-contract/world/homes/orca/agent-dashboard.json' with { type: 'json' };

const automations = automationsJson as unknown as ListWithDetailsDescription;
const skills = skillsJson as unknown as ListWithDetailsDescription;
const artifacts = artifactsJson as unknown as ListWithDetailsDescription;
const tasks = tasksJson as unknown as ListWithDetailsDescription;
const command = (name: string, target: string, effect: ListCommand['effect'] = 'write', family = name.split('.')[0]): ListCommand =>
  ({ name, family, target, effect, confirm: 'none', support: { state: 'supported' } });
const row = (kind: string, id: string, entity: Record<string, unknown>) => ({ ref: { home: 'orca', kind, id }, entity });
const context = { workspaceLocations: [] };

test('Orca’s five screens are pages over the chats', () => {
  for (const page of [automations, skills, artifacts, tasks, dashboardJson as unknown as ListWithDetailsDescription]) {
    assert.equal(page.placement, 'page', page.section);
  }
});

test('a form’s choices follow its other fields', () => {
  const source: OptionSource = { command: 'agents', items: 'models', label: 'label', value: 'id', match: { agent: 'agentId' } };
  const rows = [['codex', 'large'], ['codex', 'small'], ['claude', 'poet']]
    .map(([agent, id]) => row('agents', '', { agent, id, label: id.toUpperCase() }));
  const offered = (agentId: string) => worldOptions('orca', source, rows, { agentId }).map(option => option.value);
  assert.deepEqual(offered('codex'), ['large', 'small']);
  assert.deepEqual(offered('claude'), ['poet']);
  assert.deepEqual(offered(''), []);
});

test('a choice that needs another is asked for once that one is made, and fields with the same read share it', () => {
  const [agents, models, efforts] = ['agentId', 'model', 'effort'].map(id => {
    const field = automations.actions.find(action => action.id === 'create')!.form!.fields.find(item => item.id === id)!;
    return field.kind === 'select' ? field.source! : undefined!;
  });
  assert.deepEqual(optionRead(agents, {}), { command: 'automations.agentChoices', arguments: {} });
  assert.equal(optionRead(models, { agentId: '' }), undefined);
  assert.deepEqual(optionRead(models, { agentId: 'codex' }), { command: 'automations.agentChoices', arguments: { agent: 'codex' } });
  assert.deepEqual(optionRead(efforts, { agentId: 'codex', model: 'large' }), optionRead(models, { agentId: 'codex' }));
});

test('each tab keeps its own order: automations by name, the active ones first; runs newest first', () => {
  const rows = [row('automation', 'off', { name: 'Aground', availabilityLabel: 'Paused' }),
    row('automation', 'b', { name: 'Tide', availabilityLabel: 'Active' }), row('automation', 'a', { name: 'Atlas', availabilityLabel: 'Active' }),
    row('automationRun', 'old', { automationName: 'Tide', at: 1 }), row('automationRun', 'new', { automationName: 'Atlas', at: 2 })];
  const shown = (filter: string) => arrangeList(automations, context, rows, { scope: 'all', query: '', filter })
    .groups.flatMap(group => group.rows.map(item => item.ref.id));
  assert.deepEqual(shown('automations'), ['a', 'b', 'off']);
  assert.deepEqual(arrangeList(automations, context, rows, { scope: 'all', query: '', filter: 'automations' }).groups.map(group => group.label),
    ['Active', 'Paused']);
  assert.deepEqual(shown('runs'), ['new', 'old']);
});

test('the pause switch is one place: on and off are the same row’s action', () => {
  const catalog = [command('automations.setAvailability', 'automation')];
  const offered = (enabled: boolean) => automations.actions.filter(action => action.toggle)
    .flatMap(action => resolveListAction(automations, action, catalog, row('automation', 'a', { enabled, owner: { kind: 'self' } })) ?? []);
  for (const enabled of [true, false]) {
    const [press, ...rest] = offered(enabled);
    assert.equal(rest.length, 0);
    assert.deepEqual(press.arguments, { enabled: !enabled });
  }
});

test('an automation’s form opens on what it holds, unticked and ticked alike', () => {
  const edit = automations.actions.find(action => action.id === 'edit')!;
  const held = (reuseSession: boolean) => resolveListAction(automations, edit, [command('automations.edit', 'automation')],
    row('automation', 'a', { name: 'Tide', prompt: 'Read', agent: 'codex', reuseSession, owner: { kind: 'self' } }))?.formDefaults;
  assert.equal(held(true)?.reuseSession, 'true');
  assert.equal(held(false)?.reuseSession, 'false');
  assert.equal(held(false)?.name, 'Tide');
});

test('a skill Orca can’t delete keeps its button, greyed', () => {
  const remove = skills.actions.find(action => action.command === 'skills.remove')!;
  assert.ok(remove.needs, 'the description says when it can');
  const { field } = remove.needs!;
  const allowed = 'in' in remove.needs! ? remove.needs!.in[0] : true;
  const catalog = [command('skills.remove', 'skill', 'destructive', 'chats')];
  const press = (value: unknown) => resolveListAction(skills, remove, catalog, row('skill', 's', { name: 'tide', [field]: value }));
  assert.ok(press(allowed) && !press(allowed)!.waiting);
  assert.equal(press('something else')?.waiting, true);
  assert.equal(press(allowed)?.confirm, true, 'Fire asks first');
});

test('signed out and not set up each say so', () => {
  assert.deepEqual(Object.keys(artifacts.states.byStatus ?? {}).sort(), ['401', '501']);
  assert.notEqual(artifacts.states.byStatus!['401'], artifacts.states.byStatus!['501']);
});

test('a value with a name of its own is shown by it', () => {
  const field = { label: 'Runs in', field: 'mode', format: 'text' as const, values: { new_per_run: 'New worktree every run' } };
  assert.equal(displayValue({ mode: 'new_per_run' }, field), 'New worktree every run');
});
