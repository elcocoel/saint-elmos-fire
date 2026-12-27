import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import type { SettingsDescription } from '@elmo/side-pane/settings-form';
import owned from '../../../packages/saint-elmo-contract/world/homes/orca/owned-settings.json';
import kinds from './orca-settings-kinds.json';
import { withAppSettings, type AppSettingsForm } from '@elmo/side-pane/app-settings-form';
import { appOwnSettings, nearSameName, orcaLeaveOutKind, orcaOwnSettings } from '@elmo/fire-floor/appearance/app-settings';
import { settingsCategories } from '@elmo/fire-floor/appearance/settings-organization';

const homes = new URL('../../../packages/saint-elmo-contract/world/homes/', import.meta.url);
const shipped = readdirSync(homes, { withFileTypes: true }).filter(entry => entry.isDirectory() && entry.name !== 'orca')
  .flatMap(entry => { try { return [JSON.parse(readFileSync(new URL(entry.name + '/settings.json', homes), 'utf8')) as SettingsDescription]; } catch { return []; } });
const own = Object.fromEntries(shipped.map(description => [description.home, appOwnSettings(description)]));
const fields = (settings: ReturnType<typeof appOwnSettings>, page: string) => settings.pages.find(item => item.id === page)!.groups
  .flatMap(id => settings.description.groups.find(group => group.id === id)!.fields.map(field => field.id));

test('Fire keeps its own six groups, in order', () => {
  assert.deepEqual(settingsCategories.map(category => category.label),
    ['Daily use', 'Appearance', 'Agents & tools', 'Network & devices', 'Privacy & permissions', 'Updates & help']);
});

test('Orca keeps its own pages, names and order, never Fire’s groups', () => {
  assert.deepEqual(orcaOwnSettings.pages.map(page => page.label), owned.pages.map(page => page.label));
  assert.deepEqual(orcaOwnSettings.pages.map(page => page.groups), owned.pages.map(page => page.groups));
  assert.equal(orcaOwnSettings.description.defaultPage, 'general');
  for (const fire of settingsCategories) assert.ok(!orcaOwnSettings.pages.some(page => page.label === fire.label), fire.label);
});

test('Orca keeps every one of its own settings exactly once, on the page its data names', () => {
  const expected = owned.groups.flatMap(group => group.fields.map(field => field.id)).sort();
  const actual = orcaOwnSettings.pages.flatMap(page => fields(orcaOwnSettings, page.id)).sort();
  assert.deepEqual(actual, expected);
  assert.deepEqual(orcaOwnSettings.leftOut, []);
  // Chat behaviour, CI lines, pull requests and the turn diff summary are Orca's own (orca-settings-kinds.json, agents).
  assert.deepEqual(fields(orcaOwnSettings, 'chat').slice(0, 3), ['nativeChatTurnDiffSummary', 'nativeChatOpenedPullRequests', 'nativeChatCiResultLines']);
  assert.ok(fields(orcaOwnSettings, 'terminal').includes('terminalDefaultShell'));
  assert.ok(fields(orcaOwnSettings, 'advanced').includes('httpProxyUrl'));
});

test('Orca’s unified and omitted settings never reach its pages', () => {
  const shown = new Set(orcaOwnSettings.description.groups.flatMap(group => group.fields.map(field => field.id)));
  assert.ok(owned.excludedSettings.length > 50);
  for (const excluded of owned.excludedSettings) assert.ok(!shown.has(excluded.id), excluded.id);
  assert.ok(kinds.groups.some(group => group.kind === 'omitted'));
});

// App pages whose own name is also a Fire page's name (each under its owner's name in the picker and in search).
const sharedNames: Record<string, string[]> = { copilot: ['Appearance'] };

test('every other app with settings data gets its own pages from its own groups', () => {
  assert.deepEqual(Object.keys(own).sort(), ['claude-code', 'codex', 'copilot', 'cursor', 'gemini', 'goose', 'hermes', 'nod', 'opencode', 'pi']);
  // Gemini's list is read from the installed Gemini at launch: its shipped file holds only the page text.
  assert.equal(shipped.find(description => description.home === 'gemini')!.fieldsFrom, 'app');
  assert.deepEqual(own.gemini.pages, []);
  // Apps whose own screen shows its groups as categories: one page per group, in the app's order, with its names.
  // So is Hermes's (its own GET /api/config/schema, read in-process by the bridge).
  assert.equal(shipped.find(description => description.home === 'hermes')!.fieldsFrom, 'app');
  assert.deepEqual(own.hermes.pages, []);
  assert.deepEqual(own.codex.pages.map(page => page.label), ['Configuration', 'MCP servers', 'Account']);
  assert.deepEqual(own.nod.pages.map(page => page.label), ['General', 'Automatic preparation', 'Models', 'Voice & audio', 'Memory', 'Computer use', 'Privacy & data']);
  // Grok Build's are those of the program that is here, Grok Build or cursor-agent (engine/connections/cursor/settings.json).
  assert.equal(shipped.find(description => description.home === 'cursor')!.fieldsFrom, 'app');
  assert.deepEqual(own.cursor.pages, []);
  assert.deepEqual(own.goose.pages.map(page => page.label), ['Chat', 'Agent', 'Privacy']);
  // Apps whose own screen is one list keep one page, under the app's own title.
  assert.deepEqual(own['claude-code'].pages.map(page => [page.label, page.groups]), [['Settings', ['preferences', 'permissions']]]);
  // Pi's comes from the JSON Schema its installed package ships.
  assert.equal(shipped.find(description => description.home === 'pi')!.fieldsFrom, 'app');
  assert.deepEqual(own.pi.pages, []);
  for (const settings of Object.values(own)) {
    const source = shipped.find(description => description.home === settings.home)!;
    const order = source.groups.map(group => group.id);
    const shown = settings.pages.flatMap(page => page.groups);
    assert.deepEqual(shown, order.filter(id => shown.includes(id)), settings.home + ' keeps its order');
    for (const page of settings.pages) assert.ok(page.groups.length, settings.home + ' ' + page.id + ' is not empty');
    // An app's own page keeps the app's own name, even one Fire also uses (Hermes' Appearance): the owner picker and
    // search name whose page it is.
    const fireNames = settingsCategories.map(category => category.label);
    assert.deepEqual(settings.pages.map(page => page.label).filter(label => fireNames.includes(label)),
      sharedNames[settings.home] ?? [], settings.home);
  }
});

test('each app keeps every one of its settings, once', () => {
  for (const settings of Object.values(own)) {
    const source = shipped.find(description => description.home === settings.home)!;
    const all = source.groups.flatMap(group => group.fields.map(field => field.id)).sort();
    const shown = settings.pages.flatMap(page => fields(settings, page.id));
    assert.equal(new Set(shown).size, shown.length, settings.home);
    assert.deepEqual([...shown, ...settings.leftOut.map(item => item.id)].sort(), all, settings.home);
  }
});

test('every app other than Orca shows all of its settings: nothing is left out', () => {
  for (const settings of Object.values(own)) assert.deepEqual(settings.leftOut, [], settings.home);
  const shown = (home: string) => new Set(own[home].description.groups.flatMap(group => group.fields.map(field => field.id)));
  // Settings Fire also sets (MCP, look, updates, voice, notifications) keep their row on the app's own page.
  assert.ok(shown('codex').has('mcpServers'));
  assert.ok(shown('opencode').has('diffs.view') && shown('opencode').has('scroll.speed'));
  assert.ok(shown('copilot').has('autoUpdate'));
  assert.ok(shown('nod').has('quietStart'));
});

// A settingsForm row as the engine builds it from Gemini's getSettingsSchema() (engine/fire_engine/settings_schema.py).
const geminiForm: AppSettingsForm = { origin: 'schema', version: '0.71.1', pages: [
  { id: 'general', label: 'General', groups: ['general', 'general-more'] }, { id: 'ui', label: 'UI', groups: ['ui'] },
], groups: [
  { id: 'general', fields: [
    { id: 'general.vimMode', kind: 'toggle', label: 'Vim Mode', help: 'Enable Vim keybindings', default: false },
    { id: 'general.enableAutoUpdate', kind: 'toggle', label: 'Enable Auto Update', help: 'Enable automatic updates.', default: true },
  ] },
  { id: 'general-more', label: 'More settings', collapsed: true, fields: [
    { id: 'general.checkpointing.enabled', kind: 'toggle', label: 'Enable Checkpointing', help: '', default: false, restart: true },
  ] },
  { id: 'ui', fields: [{ id: 'ui.autoThemeSwitching', kind: 'toggle', label: 'Auto Theme Switching', help: '', default: true }] },
] };

test('Gemini’s pages are the installed Gemini’s own categories, with every setting it lists', () => {
  const source = shipped.find(description => description.home === 'gemini')!;
  const gemini = appOwnSettings(withAppSettings(source, geminiForm));
  assert.deepEqual(gemini.pages.map(page => [page.label, page.groups]), [['General', ['general', 'general-more']], ['UI', ['ui']]]);
  assert.deepEqual(gemini.leftOut, []);
  assert.deepEqual(fields(gemini, 'general'), ['general.vimMode', 'general.enableAutoUpdate', 'general.checkpointing.enabled']);
  assert.deepEqual(fields(gemini, 'ui'), ['ui.autoThemeSwitching']);
  // The settings Gemini keeps out of its own /settings dialog follow, folded, on the same page.
  assert.deepEqual(gemini.description.groups.find(group => group.id === 'general-more')?.collapsed, true);
  // The page text stays Fire's shipped text: Gemini's "Apply To" and its commit.
  assert.equal(gemini.description.scopeLabel, 'Apply To');
  assert.equal(gemini.description.commit?.command, 'settings.gemini.update');
  assert.equal(gemini.description.defaultPage, 'general');
});

test('a page the installed app sets elsewhere keeps the app’s own line for why', () => {
  const source = shipped.find(description => description.home === 'gemini')!;
  const reason = 'Settings configured remotely by enterprise admins.';
  const gemini = appOwnSettings(withAppSettings(source, { ...geminiForm, pages: [...geminiForm.pages,
    { id: 'admin', label: 'Admin', groups: ['admin'], description: reason }], groups: [...geminiForm.groups,
    { id: 'admin', fields: [{ id: 'admin.secureModeEnabled', kind: 'toggle', label: 'Secure Mode Enabled', help: '',
      access: 'read-only', lockReason: reason }] }] }));
  assert.equal(gemini.description.pages?.find(page => page.id === 'admin')?.description, reason);
  assert.equal(gemini.description.pages?.find(page => page.id === 'general')?.description, '');
  assert.ok(orcaOwnSettings.description.pages?.every(page => page.description === ''), 'Orca’s pages are unchanged');
});

test('no app’s list holds two pages of the same or near-same name', () => {
  assert.ok(nearSameName('MCP', 'MCP servers') && nearSameName('MCP servers', 'MCP servers'));
  assert.ok(!nearSameName('Context', 'Context Management') && !nearSameName('Tools', 'Command-line tools'));
  // Fire's own pages for an app, as FireSettings adds them: its MCP page only when the app has none of its own.
  const lists = [...Object.values(own), appOwnSettings(withAppSettings(shipped.find(d => d.home === 'gemini')!, { ...geminiForm,
    pages: [...geminiForm.pages, { id: 'mcp', label: 'MCP', groups: ['ui'] }] }))].map(settings => {
    const labels = settings.pages.map(page => page.label);
    return { home: settings.home, labels: [...labels, 'Command-line tools',
      ...(labels.some(label => nearSameName(label, 'MCP servers')) ? [] : ['MCP servers'])] };
  });
  for (const { home, labels } of lists)
    for (const [index, label] of labels.entries())
      assert.ok(!labels.slice(index + 1).some(other => nearSameName(label, other)), `${home}: ${label}`);
  assert.deepEqual(lists.find(list => list.home === 'codex')!.labels, ['Configuration', 'MCP servers', 'Account', 'Command-line tools']);
});

test('Orca’s MCP and shortcut leave-outs follow whether Fire runs those pages', () => {
  const field = { id: 'mcpServers', label: 'Configured servers', help: '', kind: 'list', unified: 'mcp' } as const;
  assert.equal(orcaLeaveOutKind(field, { mcp: true, shortcuts: true }), 'Tools for agents (MCP)');
  assert.equal(orcaLeaveOutKind(field, { mcp: false, shortcuts: true }), undefined);
});
