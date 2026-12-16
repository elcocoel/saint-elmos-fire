import assert from 'node:assert/strict';
import test from 'node:test';
import { asCategories, fieldsFromApp, readAppSettingsForm, withAppSettings, type AppSettingsForm } from '../src/app-settings-form';
import type { SettingsDescription } from '../src/settings-form';

const shipped: SettingsDescription = { version: 1, home: 'gemini', section: 'settings', kind: 'settings-form', families: ['settings'],
  title: 'Settings', source: 'https://example.test/schema', scopeLabel: 'Apply To', categoryLabel: 'Categories',
  commit: { command: 'settings.gemini.update', mode: 'immediate', label: 'Save' }, fieldsFrom: 'app', groups: [] };
const form: AppSettingsForm = { origin: 'schema', version: '0.72.0', pages: [
  { id: 'general', label: 'General', groups: ['general', 'general-more'] }, { id: 'ui', label: 'UI', groups: ['ui'] },
], groups: [
  { id: 'general', fields: [{ id: 'general.vimMode', kind: 'toggle', label: 'Vim Mode', help: '' }] },
  { id: 'general-more', label: 'More settings', collapsed: true, fields: [{ id: 'mcpServers', kind: 'json', label: 'MCP Servers', help: '' }] },
  { id: 'ui', fields: [{ id: 'ui.showSpinner', kind: 'toggle', label: 'Show Spinner', help: '' }] },
] };

test('the app’s own pages and groups join the shipped page text', () => {
  assert.equal(fieldsFromApp(shipped), true);
  const merged = withAppSettings(shipped, form);
  assert.equal(merged.scopeLabel, 'Apply To');
  assert.equal(merged.commit?.command, 'settings.gemini.update');
  assert.deepEqual(merged.pages?.map(page => [page.id, page.label, page.groups]),
    [['general', 'General', ['general', 'general-more']], ['ui', 'UI', ['ui']]]);
  assert.deepEqual(merged.groups, form.groups);
});

test('the compact form shows each page as one category with every setting on it', () => {
  const compact = asCategories(withAppSettings(shipped, form));
  assert.equal(compact.pages, undefined);
  assert.deepEqual(compact.groups.map(group => [group.id, group.label, group.fields.map(field => field.id)]),
    [['general', 'General', ['general.vimMode', 'mcpServers']], ['ui', 'UI', ['ui.showSpinner']]]);
});

test('the list is read from the engine’s settingsForm row for that app', async () => {
  const asked: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string) => {
    asked.push(url);
    return new Response(JSON.stringify({ unavailable: [], entities: [
      { ref: { home: 'gemini', kind: 'settingsForm', id: 'gemini~settings' }, entity: form },
    ] }));
  }) as typeof fetch;
  try {
    assert.deepEqual(await readAppSettingsForm('gemini'), form);
    assert.deepEqual(asked, ['/api/world?home=gemini&kind=settingsForm']);
  } finally {
    globalThis.fetch = original;
  }
});
