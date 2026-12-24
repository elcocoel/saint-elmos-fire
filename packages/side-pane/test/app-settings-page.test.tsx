// An app's settings page (src/SettingsFormView.tsx) from its description and what the app says: a number is a number, a
// model comes from the app's list, no Save where nothing can be saved, "Saved." only for what was saved, and all of it the
// user's alone.
import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import type { SettingReading, SettingsDescription, SettingsGroup } from '../src/settings-form';

register('data:text/javascript,' + encodeURIComponent(
  "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
));
const { SettingsFormView } = await import('../src/SettingsFormView.tsx');

type Node = { type: unknown; children: unknown[]; props: Record<string, any>; parent: Node | null; findAll(match: (node: Node) => boolean): Node[] };
const text = (node: Node): string => node.children.map(child => typeof child === 'string' ? child : text(child as Node)).join('');

const FIELDS: SettingsGroup['fields'] = [
  { id: 'compaction.reserveTokens', kind: 'number', label: 'Reserve tokens', help: '', integer: true },
  { id: 'api_key', kind: 'text', label: 'API key', help: '' },
  { id: 'threshold_tokens', kind: 'text', label: 'Threshold tokens', help: '' },
  { id: 'defaultModel', kind: 'choice', label: 'Default model', help: '', optionsFromReading: true },
  { id: 'extensions', kind: 'json', label: 'Extensions', help: '' },
];
const VALUES: Record<string, SettingReading> = {
  'compaction.reserveTokens': { state: 'set', value: 4096 }, api_key: { state: 'set', value: 'sk-mine' },
  threshold_tokens: { state: 'set', value: '9000' },
  defaultModel: { state: 'set', value: 'fake/one', options: [{ value: 'fake/one', label: 'One' }] },
  extensions: { state: 'read-only', value: { a: 1 } as never },
};

async function page(values = VALUES, { mode = 'immediate' as 'immediate' | 'scope', saves = true } = {}) {
  const spec: SettingsDescription = { version: 1, home: 'pi', section: 'settings', kind: 'settings-form', families: ['settings'],
    title: 'Settings', source: 'https://example.test/schema', scopeLabel: 'Settings from', groups: [{ id: 'all', fields: FIELDS }],
    commit: { command: 'settings.pi.update', mode, label: 'Save' } };
  const sent: { changes: Record<string, unknown> }[] = [];
  const answers = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (url.startsWith('/api/world')) return Response.json({ entities: [{ ref: { home: 'pi', kind: 'settingsScope', id: 'pi~user' },
      entity: { label: 'User Settings', access: 'editable', revision: 'r', values } }], unavailable: [] });
    if (!init?.body) return Response.json({ ok: true, result: { commands: [{ name: 'settings.pi.update', family: 'settings',
      target: 'settingsScope', effect: 'write', confirm: 'none', support: { state: 'supported' } }] } });
    sent.push(JSON.parse(String(init.body)).arguments);
    return Response.json(saves ? { ok: true, result: { view: { saved: true } } } : { ok: false, message: 'Another program changed the file.' });
  }) as typeof fetch;
  let renderer!: { root: Node; unmount(): void };
  await act(async () => {
    renderer = TestRenderer.create(<SettingsFormView home={{ id: 'pi' }} description={spec} />,
      { createNodeMock: () => ({ closest: () => null, focus() {}, style: {} }) });
  });
  await act(async () => { await new Promise(done => setTimeout(done, 5)); });
  const hosts = (type: string) => renderer.root.findAll(node => node.type === type);
  const input = (label: string) => hosts('input').find(node => {
    const names = String(node.props['aria-labelledby'] ?? '').split(' ');
    return node.props['aria-label'] === label || renderer.root.findAll(other => typeof other.type === 'string' && names.includes(other.props.id)).some(other => text(other).includes(label));
  })!;
  return { sent, hosts, input, said: () => text(renderer.root), root: renderer.root,
    close: () => { act(() => renderer.unmount()); globalThis.fetch = answers; } };
}

test('a count of tokens is a number, only a secret is hidden, a model is picked', async () => {
  const { input, hosts, said, close } = await page();
  assert.deepEqual([input('Reserve tokens').props.type, input('Reserve tokens').props.inputMode], ['text', 'decimal']);
  assert.equal(input('Threshold tokens').props.type, 'text');
  assert.equal(input('API key').props.type, 'password');
  assert.equal(input('Default model'), undefined);
  assert.ok(hosts('button').some(node => node.props['aria-haspopup'] && text(node).includes('One')));
  assert.match(said(), /Reserve tokens/);
  close();
});

test('"Saved." is said when it was saved, goes when what is typed is no value, and is never said of a refusal', async () => {
  const good = await page();
  const enter = async (at: Awaited<ReturnType<typeof page>>, value: string) => {
    act(() => at.input('Reserve tokens').props.onChange({ target: { value } }));
    await act(async () => { at.input('Reserve tokens').props.onBlur({ currentTarget: {}, relatedTarget: null }); await new Promise(done => setTimeout(done, 5)); });
  };
  await enter(good, '5000');
  assert.deepEqual(good.sent.map(item => item.changes), [{ 'compaction.reserveTokens': 5000 }]);
  assert.match(good.said(), /Saved\./);
  await enter(good, 'abc');
  assert.equal(good.sent.length, 1);
  assert.match(good.said(), /Enter a number\./);
  assert.doesNotMatch(good.said(), /Saved\./);
  good.close();
  const bad = await page(VALUES, { saves: false });
  await enter(bad, '5000');
  assert.match(bad.said(), /Another program changed the file\./);
  assert.doesNotMatch(bad.said(), /Saved\./);
  bad.close();
});

test('no Save where nothing can be saved: the page says it is read-only, once', async () => {
  const has = (at: Awaited<ReturnType<typeof page>>) => at.hosts('button').some(node => text(node) === 'Save');
  const open = await page(VALUES, { mode: 'scope' });
  assert.equal(has(open), true);
  assert.doesNotMatch(open.said(), /Read-only/);
  open.close();
  const locked = await page(Object.fromEntries(Object.entries(VALUES).map(([id, reading]) => [id, { ...reading, state: 'read-only' as const }])), { mode: 'scope' });
  assert.equal(has(locked), false);
  assert.equal(locked.said().match(/Read-only/g)?.length, 1);
  locked.close();
});

test('every control is the user’s alone', async () => {
  const { hosts, close } = await page();
  for (const node of [...hosts('button'), ...hosts('input')]) {
    let at: Node | null = node;
    while (at && at.props['data-surface-human-only'] === undefined) at = at.parent;
    assert.ok(at, `an agent could press ${text(node) || node.props['aria-label']}`);
  }
  close();
});
