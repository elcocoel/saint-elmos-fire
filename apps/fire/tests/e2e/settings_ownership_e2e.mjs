import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import { launchTestBrowser } from './test_browser.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const server = await createServer({ root, server: { host: '127.0.0.1', port: 0 } });
await server.listen();
const fixture = await server.transformIndexHtml('/settings-ownership-fixture',
  '<!doctype html><html><head><meta charset="utf-8"></head><body><div id="root"></div>' +
  '<script type="module" src="/tests/e2e/settings_ownership_fixture.tsx"></script></body></html>');
const workspaceDefaults = {
  revision: 'fixture', nestWorkspaces: false, allowArtifactPublishing: false,
  worktreeVisibilityDefaults: { sourcePreferences: { builtIn: {}, custom: {} }, external: 'show', customSources: [] },
};
const rowDividers = async page => page.locator('.fm-settings-page-content').evaluate(content => {
  const probe = document.createElement('span');
  probe.style.borderTop = 'var(--overlay-divider)';
  content.append(probe);
  const expected = getComputedStyle(probe).borderTop;
  probe.remove();
  const row = '.fm-settings-row';
  return [...content.querySelectorAll(row)].filter(element => element.getClientRects().length).flatMap(element => {
    const style = getComputedStyle(element);
    const afterRow = element.previousElementSibling?.matches(`${row}, .fm-app-look`); // the appearance choice stands in the card as a row does
    if (style.borderBottomWidth !== '0px' || (afterRow ? style.borderTop !== expected : style.borderTopWidth !== '0px'))
      return [element.textContent.trim().slice(0, 60)];
    return [];
  });
});
const browser = await launchTestBrowser(chromium, { headless: true });
try {
  for (const colorScheme of ['light', 'dark']) {
    const page = await browser.newPage({ colorScheme, viewport: { width: 1440, height: 900 } });
    await page.route('**/settings-ownership-fixture', route => route.fulfill({
      contentType: 'text/html',
      body: fixture,
    }));
    await page.route('**/api/**', route => route.fulfill({ json: { entities: [], unavailable: [] } }));
    let searchStatus = { enabled: true, revision: 3, sessions: 2, indexedAt: 123 };
    const searchEdits = [];
    await page.route('**/api/settings/session-search', route => {
      if (route.request().method() === 'POST') {
        const edit = route.request().postDataJSON();
        searchEdits.push(edit);
        searchStatus = { ...searchStatus, enabled: edit.action === 'enable', revision: searchStatus.revision + 1 };
        if (edit.action === 'clear') searchStatus = { ...searchStatus, sessions: 0, indexedAt: null };
      }
      return route.fulfill({ json: searchStatus });
    });
    await page.route('**/api/settings/session-search/refresh', route => route.fulfill({
      json: { ...searchStatus, sessions: 2, indexedAt: 124 },
    }));
    let nestWorkspaces = false;
    await page.route('**/api/settings/workspaces', route => {
      if (route.request().method() === 'POST') {
        assert.deepEqual(route.request().postDataJSON(), { revision: 'fixture', nestWorkspaces: true });
        nestWorkspaces = true;
      }
      return route.fulfill({ json: { ...workspaceDefaults, nestWorkspaces } });
    });
    await page.route('**/api/settings/command-line', route => route.fulfill({ json: {
      platform: 'darwin', apps: [
        { id: 'orca', name: 'Orca', command: 'orca', state: 'missing', commandPath: '/fixture/orca', canRegister: true },
        { id: 'hermes', name: 'Hermes', state: 'registered', commandPath: '/fixture/hermes' },
      ],
    } }));
    let orcaValues = {
      terminalDefaultShell: { state: 'set', value: '/bin/zsh' },
      nativeChatAutoContinueAfterUsageLimit: { state: 'set', value: false },
      codexShareHistoryAcrossAccounts: { state: 'set', value: true },
      nativeChatTurnDiffSummary: { state: 'set', value: true },
    };
    const orcaWrites = [];
    await page.route('**/api/commands?home=orca', route => route.fulfill({ json: { result: { commands: [{
      name: 'settings.orca.update', family: 'settings', effect: 'write', target: 'settingsScope', confirm: 'none', support: { state: 'supported' },
    }] } } }));
    await page.route('**/api/commands', route => {
      if (route.request().method() !== 'POST') return route.fallback();
      const body = route.request().postDataJSON();
      if (body?.action !== 'settings.orca.update') return route.fallback();
      const { changes } = body.arguments;
      orcaWrites.push(changes);
      orcaValues = { ...orcaValues, ...Object.fromEntries(Object.entries(changes).map(([key, value]) =>
        [key, { state: 'set', value }])) };
      return route.fulfill({ json: { ok: true, result: { view: { saved: true } } } });
    });
    await page.route('**/api/world?home=hermes&kind=settingsForm', route => route.fulfill({ json: { unavailable: [], entities: [{
      ref: { home: 'hermes', kind: 'settingsForm', id: 'hermes~settings' },
      entity: { origin: 'schema', version: '0.23.2', pages: [{ id: 'general', label: 'General', groups: ['general'] },
        { id: 'display', label: 'Display', groups: ['display'] }], groups: [
        { id: 'general', fields: [{ id: 'model', kind: 'text', label: 'Model', help: 'Default model' }] },
        { id: 'display', fields: [{ id: 'display.show_reasoning', kind: 'toggle', label: 'Show Reasoning', help: '' }] },
      ] },
    }] } }));
    // Gemini's list as the engine reads it from the installed Gemini (world kind settingsForm), not from Fire's data.
    await page.route('**/api/world?home=gemini&kind=settingsForm', route => route.fulfill({ json: { unavailable: [], entities: [{
      ref: { home: 'gemini', kind: 'settingsForm', id: 'gemini~settings' },
      entity: { origin: 'schema', version: '9.9.9', pages: [{ id: 'general', label: 'General', groups: ['general'] },
        { id: 'ui', label: 'UI', groups: ['ui', 'ui-more'] }, { id: 'mcp', label: 'MCP', groups: ['mcp'] }], groups: [
        { id: 'mcp', fields: [{ id: 'mcp.allowed', kind: 'list', label: 'Allow MCP Servers', help: 'A list of MCP servers to allow.' }] },
        { id: 'general', fields: [{ id: 'general.vimMode', kind: 'toggle', label: 'Vim Mode', help: 'Enable Vim keybindings' }] },
        { id: 'ui', fields: [{ id: 'ui.showSpinner', kind: 'toggle', label: 'Show Spinner', help: 'Show the spinner during operations.' }] },
        { id: 'ui-more', label: 'More settings', collapsed: true, fields: [
          { id: 'ui.customThemes', kind: 'json', label: 'Custom Themes', help: 'Custom theme definitions.', access: 'read-only' }] },
      ] },
    }] } }));
    await page.route('**/api/commands?home=gemini', route => route.fulfill({ json: { result: { commands: [{
      name: 'settings.gemini.update', family: 'settings', effect: 'write', target: 'settingsScope', confirm: 'none', support: { state: 'supported' },
    }] } } }));
    await page.route('**/api/world?home=gemini&kind=settingsScope', route => route.fulfill({ json: { unavailable: [], entities: [{
      ref: { home: 'gemini', kind: 'settingsScope', id: 'gemini~user' },
      entity: { label: 'User Settings', access: 'editable', revision: 'fixture', values: {
        'general.vimMode': { state: 'set', value: true }, 'ui.showSpinner': { state: 'unset', value: true },
        'ui.customThemes': { state: 'read-only', value: { dusk: { type: 'custom' } } }, 'mcp.allowed': { state: 'unset' } } },
    }] } }));
    await page.route('**/api/world?home=orca&kind=settingsScope', route => route.fulfill({
      json: { unavailable: [], entities: [{
        ref: { home: 'orca', kind: 'settingsScope', id: 'orca-global' },
        entity: { label: 'Local Orca', access: 'editable', revision: 'fixture', values: orcaValues },
      }] },
    }));
    await page.goto(new URL('settings-ownership-fixture', server.resolvedUrls.local[0]).href);
    await page.locator('.fm-settings-dialog, .fm-connected-settings').waitFor({ timeout: 6000 });
    const settings = page.getByRole('region', { name: 'Fire Settings', exact: true });
    await settings.waitFor({ timeout: 2000 });
    const panel = page.getByRole('dialog', { name: 'Settings', exact: true });
    const fireNavigation = panel.getByRole('navigation', { name: 'Fire sections', exact: true });
    const switchOwner = async name => {
      await panel.getByRole('button', { name: 'Settings for', exact: true }).click();
      await page.getByRole('menuitemradio', { name, exact: true }).click();
    };
    await panel.waitFor({ timeout: 2000 });
    const labels = await fireNavigation.getByRole('button').allTextContents();
    assert.deepEqual(labels, ['Daily use', 'Appearance', 'Agents & tools', 'Privacy & permissions', 'Updates & help']);
    await fireNavigation.getByRole('button', {name:'Daily use', exact:true}).click();
    await settings.getByRole('switch', {name:'Middle-click paste from selection', exact:true}).waitFor();
    assert.equal(await settings.getByRole('spinbutton', {name:'Text size',exact:true}).count(), 0);

    assert.ok(await panel.getByRole('searchbox', { name: 'Search settings', exact: true })
      .evaluate(input => !!input.closest('.fm-filter.fr-search')),
    'Settings must use the same search field as setup');
    assert.ok(await panel.evaluate(element => element.matches('.fr-surface-frame') && !!element.querySelector('.fr-panel')));
    assert.equal(await page.getByRole('button', { name: 'Back to app', exact: true }).count(), 0);
    const search = panel.getByRole('searchbox', { name: 'Search settings', exact: true });
    await search.fill('default shell');
    // Search lists the matching setting itself, named with its page and app (Orca's own Terminal page, under Orca's name).
    await panel.getByRole('navigation', { name: 'Settings search results' }).getByRole('button', { name: /^Default shell\s*Terminal · Orca Settings$/ }).click();
    await panel.getByText('Default shell', { exact: true }).waitFor();
    await switchOwner('Fire Settings');
    await fireNavigation.getByRole('button', { name: 'Appearance', exact: true }).click();
    assert.equal(await settings.locator('select').count(), 0);
    await settings.getByRole('radiogroup', { name: 'Theme', exact: true }).waitFor();
    assert.equal(await settings.getByText('Built-in', { exact: true }).count(), 0);
    assert.equal(await settings.getByRole('switch', {name:'Auto save',exact:true}).count(), 0);
    assert.equal(await settings.getByRole('switch', {name:'Right-click to paste',exact:true}).count(), 0);
    const bounds = await panel.boundingBox();
    const chosen = settings.getByRole('radio', { name: 'Saint Elmo', exact: true });
    await chosen.click();
    assert.equal(await page.locator('html').getAttribute('data-constellation-theme'), 'saint-elmo');
    const frame = await settings.elementHandle();
    const owners = settings.getByRole('navigation', { name: 'Settings owners' });
    await fireNavigation.getByRole('button', { name: 'Appearance', exact: true }).click();
    await settings.getByRole('heading', { name: 'Chat', exact: true }).waitFor();
    assert.deepEqual(await rowDividers(settings), [], 'Fire General uses setup dividers only between rows');
    assert.equal(await settings.getByRole('switch', { name: 'Nest workspaces', exact: true }).count(), 0);
    assert.equal(await settings.getByRole('switch', { name: 'Shell command', exact: true }).count(), 0);
    // Nesting is saved by Fire but only used to create Orca workspaces. Search follows the row.
    await fireNavigation.getByRole('button', { name: 'Daily use', exact: true }).click();
    await settings.getByText('Open in', { exact: true }).waitFor();
    assert.equal(await settings.getByRole('switch', { name: 'Nest workspaces', exact: true }).count(), 0);
    const orcaNavigation = panel.getByRole('navigation', { name: 'Orca Settings', exact: true });
    await search.fill('nest workspaces');
    const results = panel.getByRole('navigation', { name: 'Settings search results' }).getByRole('button');
    assert.equal(await results.count(), 1);
    await results.filter({ hasText: 'Agents & tools · Fire Settings' }).click();
    const nesting = settings.getByRole('switch', { name: 'Nest workspaces', exact: true });
    await nesting.click();
    await nesting.and(panel.locator('[aria-checked="true"]')).waitFor();
    await fireNavigation.getByRole('button', { name: 'Daily use', exact: true }).click();
    await fireNavigation.getByRole('button', { name: 'Agents & tools', exact: true }).click();
    assert.deepEqual(await settings.locator('.fm-settings-page-card > details > summary .fr-row-name').allTextContents(),
      ['Orca', 'Other apps']);
    await settings.locator('summary').filter({ hasText: 'Orca' }).first().click();
    await nesting.and(panel.locator('[aria-checked="true"]')).waitFor();
    await panel.getByText('Worktrees from other tools', { exact: true }).waitFor();
    await switchOwner('Orca Settings');
    assert.equal(await panel.getByText('Nest workspaces', { exact: true }).count(), 0);
    // Orca's own pages, names and order, then Fire's command-line and MCP pages for it.
    assert.deepEqual(await orcaNavigation.getByRole('button').allTextContents(), ['Agents', 'AI Provider Accounts', 'General',
      'Git & Source Control', 'Terminal', 'Chat UI', 'SSH Hosts', 'Privacy & Telemetry', 'Advanced', 'Experimental', 'Plugins',
      'Bots', 'Projects', 'Command-line tools', 'MCP servers']);
    assert.equal(await orcaNavigation.getByRole('button', { name: 'General', exact: true }).getAttribute('aria-current'), 'page');
    assert.deepEqual(orcaWrites, []);
    await orcaNavigation.getByRole('button', { name: 'Command-line tools', exact: true }).click();
    await panel.getByText('/fixture/orca', { exact: true }).waitFor();
    assert.equal(await panel.getByText('/fixture/hermes', { exact: true }).count(), 0);
    assert.equal(await panel.getByRole('switch', { name: 'Shell command', exact: true }).count(), 0);
    await panel.getByRole('button', { name: 'Register', exact: true }).click();
    await page.getByRole('alertdialog', { name: 'Register', exact: true }).getByText('Register “orca” in PATH?', { exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await switchOwner('Hermes Settings');
    const hermesNavigation = panel.getByRole('navigation', { name: 'Hermes Settings', exact: true });
    // Hermes' own categories as pages, from its own schema (the settingsForm row), then its MCP registration.
    assert.deepEqual(await hermesNavigation.getByRole('button').allTextContents(), ['General', 'Display', 'MCP servers']);
    await hermesNavigation.getByRole('button', { name: 'MCP servers', exact: true }).click();
    await panel.getByRole('region', { name: 'Hermes Settings', exact: true }).waitFor();
    await switchOwner('Gemini CLI Settings');
    const geminiNavigation = panel.getByRole('navigation', { name: 'Gemini CLI Settings', exact: true });
    // Gemini's pages are the engine's list from the installed Gemini; a newer Gemini's new setting needs no Fire edit.
    // Gemini's own "MCP" page holds Fire's MCP registration: one page, not "MCP" and "MCP servers".
    assert.deepEqual(await geminiNavigation.getByRole('button').allTextContents(), ['General', 'UI', 'MCP']);
    await panel.getByRole('switch', { name: 'Vim Mode', exact: true }).waitFor();
    await geminiNavigation.getByRole('button', { name: 'UI', exact: true }).click();
    await panel.getByRole('switch', { name: 'Show Spinner', exact: true }).waitFor();
    await panel.getByText('More settings', { exact: true }).click();
    // A map (Gemini's custom themes) is a named row whose › opens its own page in the panel, never a JSON wall.
    assert.equal(await panel.locator('.fm-settings-code').count(), 0);
    await panel.locator('.fm-settings-open', { hasText: 'dusk' }).click();
    await panel.locator('.fm-settings-crumbs', { hasText: 'Custom Themes' }).waitFor();
    // Every theme is a record of plain values: one table row each, its keys as the column headings.
    assert.ok(await panel.locator('.fm-settings-page-content tbody tr', { hasText: 'dusk' }).isVisible());
    assert.deepEqual(await panel.locator('.fm-settings-page-content thead th').allTextContents(), ['', 'type']);
    await panel.locator('.fm-settings-crumbs > button', { hasText: 'UI' }).click();
    await panel.getByRole('switch', { name: 'Show Spinner', exact: true }).waitFor();
    await geminiNavigation.getByRole('button', { name: 'MCP', exact: true }).click();
    await panel.getByText('Allow MCP Servers', { exact: true }).waitFor();
    assert.equal(await panel.locator('.fm-connected-settings[data-mcp]').count(), 1);
    await switchOwner('Fire Settings');
    await fireNavigation.getByRole('button', { name: 'Appearance', exact: true }).click();
    await fireNavigation.getByRole('button', { name: 'Daily use', exact: true }).click();
    await settings.getByRole('heading', { name: 'Terminal', exact: true }).first().waitFor();
    assert.equal(await owners.getByRole('button', { name: 'Settings for' }).innerText(), 'Fire Settings');
    assert.ok(await settings.getByRole('switch', { name: 'Right-click to paste', exact: true }).isVisible());
    assert.deepEqual(await rowDividers(settings), [], 'Fire Terminal uses setup dividers only between rows');
    await fireNavigation.getByRole('button', { name: 'Daily use', exact: true }).click();
    const editorSwitch = settings.getByRole('switch', { name: 'Auto save', exact: true });
    await editorSwitch.waitFor();
    const rightInset = await editorSwitch.evaluate(control => control.closest('.fr-row').getBoundingClientRect().right
      - control.getBoundingClientRect().right);
    assert.ok(Math.abs(rightInset) <= 1, 'Editor controls align with the end of the setup row');
    await switchOwner('Orca Settings');
    await orcaNavigation.getByRole('button', { name: 'Terminal', exact: true }).click();
    const orca = page.getByRole('region', { name: 'Orca Settings', exact: true });
    await orca.waitFor();
    assert.deepEqual(await panel.boundingBox(), bounds);
    assert.equal(await fireNavigation.getByRole('button', { name: 'Appearance', exact: true }).count(), 0);
    assert.ok(await orca.evaluate((element, original) => element === original, frame));
    await orca.getByText('Default shell', { exact: true }).waitFor();
    assert.deepEqual(await rowDividers(orca), [], 'Orca Terminal uses the same dividers');
    assert.equal(await orca.getByRole('switch', { name: 'Right-click to paste', exact: true }).count(), 0);
    assert.equal(await orca.getByRole('searchbox').count(), 1);
    if (process.argv[2]) await page.screenshot({ path: `${process.argv[2]}/orca-settings-${colorScheme}.png` });
    await orcaNavigation.getByRole('button', { name: 'Chat UI', exact: true }).click();
    // Turn activity is Orca's own chat behaviour (orca-settings-kinds.json, agents).
    await orca.getByText('Turn diff summary', { exact: true }).waitFor();
    const continuation = orca.getByRole('switch', { name: 'Continue chats automatically when a usage limit resets' });
    await continuation.click();
    await continuation.and(orca.locator('[aria-checked="true"]')).waitFor();
    assert.equal(await page.getByRole('alertdialog').count(), 0);
    await orcaNavigation.getByRole('button', { name: 'AI Provider Accounts', exact: true }).click();
    await orca.getByRole('switch', { name: 'Share Codex history across accounts', checked: true }).click();
    const grantSharing = orca.getByRole('switch', { name: 'Share Codex history across accounts', checked: false });
    await grantSharing.waitFor();
    assert.deepEqual(orcaWrites, [{ nativeChatAutoContinueAfterUsageLimit: true }, { codexShareHistoryAcrossAccounts: false }]);
    await grantSharing.click();
    await page.getByRole('alertdialog', { name: 'Change Codex history sharing' }).waitFor();
    assert.equal(orcaWrites.length, 2);
    await page.keyboard.press('Escape');
    await switchOwner('Fire Settings');
    await fireNavigation.getByRole('button', { name: 'Appearance', exact: true }).click();
    await settings.getByRole('heading', { name: 'Appearance', exact: true, level: 1 }).waitFor();
    assert.ok(await settings.evaluate((element, original) => element === original, frame));
    assert.deepEqual(await panel.boundingBox(), bounds);
    if (process.argv[2]) await page.screenshot({ path: `${process.argv[2]}/settings-${colorScheme}.png` });
    await fireNavigation.getByRole('button', { name: 'Privacy & permissions', exact: true }).click();
    const searchSwitch = settings.getByRole('switch', { name: 'Search inside sessions', exact: true });
    await searchSwitch.and(settings.locator('[aria-checked="true"]')).waitFor();
    await searchSwitch.click();
    assert.equal(await page.getByRole('alertdialog').count(), 0);
    await searchSwitch.and(settings.locator('[aria-checked="false"]')).waitFor();
    assert.deepEqual(searchEdits, [{ action: 'disable', revision: 3 }]);
    await settings.getByText('Advanced', { exact: true }).filter({ visible: true }).last().click();
    await settings.getByRole('button', { name: 'Clear', exact: true }).click();
    const clear = page.getByRole('alertdialog');
    await clear.getByText('Clear search data on this computer?', { exact: true }).waitFor();
    assert.deepEqual(searchEdits, [{ action: 'disable', revision: 3 }]);
    const cleared = page.waitForResponse(response => response.url().endsWith('/api/settings/session-search')
      && response.request().method() === 'POST');
    await clear.getByRole('button', { name: 'Clear', exact: true }).click();
    await cleared;
    await clear.waitFor({ state: 'hidden' });
    assert.deepEqual(searchEdits, [{ action: 'disable', revision: 3 }, { action: 'clear', revision: 4 }]);
    await searchSwitch.click();
    await searchSwitch.and(settings.locator('[aria-checked="true"]')).waitFor();
    assert.equal(await page.getByRole('alertdialog').count(), 0);
    assert.deepEqual(searchEdits[2], { action: 'enable', revision: 5 });
    await panel.getByRole('button', { name: 'Close', exact: true }).click();
    await panel.waitFor({ state: 'hidden' });
    assert.equal(await page.locator('#root').evaluate(root => root.inert), false);
    await page.close();
  }
  // Only actual preference owners get a fold. The Codex action belongs to the filtered MCP inventory.
  for (const variant of ['codex', 'both']) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.route('**/settings-ownership-fixture', route => route.fulfill({ contentType: 'text/html', body: fixture }));
    await page.route('**/api/**', route => route.fulfill({ json: { entities: [], unavailable: [] } }));
    await page.route('**/api/settings/workspaces', route => route.fulfill({ json: workspaceDefaults }));
    const connectors = variant === 'codex' ? ['Codex'] : ['Codex', 'Orca', 'Claude Code'];
    await page.route(url => url.pathname === '/api/world' && url.searchParams.get('kind') === 'mcpConnector,mcpServer,mcpPreferences', route => route.fulfill({ json: {
      entities: [{ ref: { kind: 'mcpPreferences' }, entity: { default: { mode: 'all' }, apps: {} } },
        ...connectors.map(name => ({ ref: { kind: 'mcpConnector' }, entity: { name, id: name.toLowerCase().replace(' ', '-'), usage: 0 } }))],
      unavailable: [],
    } }));
    await page.goto(new URL('settings-ownership-fixture#' + variant, server.resolvedUrls.local[0]).href);
    const panel = page.getByRole('dialog', { name: 'Settings', exact: true });
    const search = panel.getByRole('searchbox', { name: 'Search settings' });
    const results = panel.getByRole('navigation', { name: 'Settings search results' }).getByRole('button')
      .filter({ hasText: 'Agents & tools · Fire Settings' });
    await panel.getByRole('heading', { name: 'Daily use', exact: true }).waitFor();
    await search.fill('Codex tools');
    await results.click();
    await panel.getByText('Codex tools', { exact: true }).waitFor();
    assert.deepEqual(await panel.locator('.fm-settings-page-scroll h2').allTextContents(),
      ['Default tool selection', 'MCP servers', 'App preferences in Fire']);
    assert.deepEqual(await panel.locator('.fm-settings-page-card > details > summary .fr-row-name').allTextContents(),
      variant === 'codex' ? ['Other apps'] : ['Orca', 'Claude Code']);
    await search.fill('Other apps');
    if (variant === 'codex') {
      assert.equal(await panel.getByText('Orca', { exact: true }).isVisible(), false);
      await results.click();
      await panel.getByText('Orca', { exact: true }).waitFor();
      await panel.locator('summary').getByText('Claude Code', { exact: true }).waitFor();
      await panel.getByText('Other apps', { exact: true }).click();
      await search.fill('theme sync');
      await results.click();
      await panel.getByRole('switch', { name: 'Match Claude Code to terminal theme' }).waitFor();
    } else {
      assert.equal(await results.count(), 0);
      await search.fill('');
      await panel.getByRole('button', { name: 'Filter by app' }).click();
      await page.getByRole('menuitemradio', { name: 'Orca', exact: true }).click();
      await panel.getByText('Codex tools', { exact: true }).waitFor({ state: 'hidden' });
      await search.fill('Codex tools');
      assert.equal(await results.count(), 0);
    }
    await page.close();
  }
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const nativeErrors = [];
  page.on('pageerror', error => nativeErrors.push(error.message));
  await page.addInitScript(() => {
    window.__permissionCalls = [];
    window.__materialWrites = [];
    window.__windowWrites = [];
    let material = 'off';
    let minimize = false;
    let windowPrefs = { menuBar: false, mode: 'off', active: false };
    const statuses = { microphone: 'denied', camera: 'notDetermined' };
    window.fireShell = { version: 1, capabilities: ['permissions.status', 'permissions.request', 'window.material', 'window.preferences', 'window.tray', 'window.action'], send: async message => {
      if (message.type === 'window.preferences') {
        if (message.setting) {
          window.__windowWrites.push(message);
          windowPrefs = message.setting === 'menuBar' ? { ...windowPrefs, menuBar: message.visible } : { ...windowPrefs, mode: message.mode };
        }
        return windowPrefs;
      }
      if (message.type === 'window.tray') {
        if ('minimize' in message) { window.__windowWrites.push(message); minimize = message.minimize; }
        return { minimize };
      }
      if (message.type === 'window.material') {
        if (message.mode) { window.__materialWrites.push(message); material = message.mode; }
        return { mode: material, effective: material };
      }
      window.__permissionCalls.push(message);
      if (message.type === 'permissions.request') statuses[message.id] = 'granted';
      return statuses;
    } };
  });
  await page.route('**/settings-ownership-fixture', route => route.fulfill({ contentType: 'text/html', body: fixture }));
  await page.route('**/api/**', route => route.fulfill({ json: { entities: [], unavailable: [] } }));
  await page.route('**/api/settings/workspaces', route => route.fulfill({ json: workspaceDefaults }));
  await page.route('**/api/settings/updates/servers', route => route.fulfill({json:{servers:[]}}));
  await page.goto(new URL('settings-ownership-fixture#no-apps', server.resolvedUrls.local[0]).href);
  const panel = page.getByRole('dialog', { name: 'Settings', exact: true });
  const fireNavigation = panel.getByRole('navigation', { name: 'Fire sections', exact: true });
  // The destination is stable even without any connected app.
  await panel.getByText('Open in', { exact: true }).waitFor();
  assert.equal(await panel.getByText('Nest workspaces', { exact: true }).count(), 0);
  assert.equal(await panel.getByText('Floating workspace', { exact: true }).count(), 0);
  await panel.getByRole('searchbox', { name: 'Search settings', exact: true }).fill('Codex tools');
  assert.equal(await panel.getByRole('navigation', { name: 'Settings search results' }).getByRole('button').count(), 0);
  await panel.getByRole('searchbox', { name: 'Search settings', exact: true }).fill('nest workspaces');
  await panel.getByRole('navigation', { name: 'Settings search results' }).getByRole('button', { name: /Agents & tools.*Fire Settings/ }).click();
  await panel.getByRole('switch', { name: 'Nest workspaces', exact: true }).waitFor();
  assert.equal(await panel.locator('details[open] > summary').filter({ hasText: 'Other apps' }).count(), 1);
  await panel.getByText('Worktrees from other tools', { exact: true }).waitFor();
  await fireNavigation.getByRole('button', { name: 'Privacy & permissions', exact: true }).click();
  const mic = panel.locator('[data-setting=microphone]');
  await mic.getByRole('button', { name: 'Open System Settings', exact: true }).waitFor();
  assert.equal(await panel.getByText('Check manually', { exact: true }).count(), 0);
  const camera = panel.locator('[data-setting=camera]');
  await camera.getByRole('button', { name: 'Request', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Request', exact: true }).click();
  await camera.getByText('Granted', { exact: true }).waitFor();
  const requests = await page.evaluate(() => window.__permissionCalls.filter(message => message.type === 'permissions.request'));
  assert.deepEqual(requests, [{ type: 'permissions.request', id: 'camera', openSettings: false, confirmed: true }]);
  await fireNavigation.getByRole('button', { name: 'Appearance', exact: true }).click();
  await panel.getByRole('heading', {name:'Terminal',exact:true}).waitFor();
  // No shell offers a window material (the Mac's frost is its own setting): no row for it, even for a shell that claims one.
  await panel.locator('.fm-settings-fold > summary', { hasText: 'Advanced' }).first().click();
  assert.equal(await panel.locator('select').count(), 0);
  assert.equal(await panel.getByRole('button', { name: 'Window material', exact: true }).count(), 0);
  assert.deepEqual(await page.evaluate(() => window.__materialWrites ?? []), []);
  for (const [name, category] of [['Show menu bar icon', 'Appearance'], ['Minimize to tray on close', 'Daily use']]) {
    await fireNavigation.getByRole('button', { name: category, exact: true }).click();
    const control = panel.getByRole('switch', { name, exact: true });
    await control.click();
    await control.and(panel.locator('[aria-checked="true"]')).waitFor();
    assert.equal(await page.getByRole('alertdialog').count(), 0);
  }
  const keepAwake = panel.getByRole('button', { name: 'Keep awake', exact: true });
  await keepAwake.click();
  await panel.getByRole('menuitemradio', { name: 'Always', exact: true }).click();
  await keepAwake.getByText('Always', { exact: true }).waitFor();
  assert.equal(await page.getByRole('alertdialog').count(), 0);
  assert.deepEqual(await page.evaluate(() => window.__windowWrites), [
    { type: 'window.preferences', setting: 'menuBar', visible: true, confirmed: true },
    { type: 'window.tray', minimize: true, confirmed: true },
    { type: 'window.preferences', setting: 'keepAwake', mode: 'always', confirmed: true },
  ]);
  await fireNavigation.getByRole('button', { name: 'Updates & help', exact: true }).click();
  await panel.getByRole('button', { name: 'Restart Fire', exact: true }).click();
  await page.getByRole('alertdialog', { name: 'Restart Fire', exact: true }).waitFor();
  assert.deepEqual(nativeErrors, []);
  await page.close();
  // A phone held upright: the page list is a picker above a page as wide as the panel; a row's words keep a readable
  // width (its control goes under them, a switch stays beside its name) and nothing scrolls sideways.
  for (const viewport of [{ width: 428, height: 926 }, { width: 375, height: 667 }]) {
    const phone = await browser.newPage({ viewport, isMobile: true, hasTouch: true });
    // The shell marks the page (packages/side-pane/src/phone.ts); this fixture draws Settings without it.
    await phone.addInitScript(() => document.addEventListener('DOMContentLoaded', () => document.documentElement.setAttribute('data-phone', '')));
    await phone.route('**/settings-ownership-fixture', route => route.fulfill({ contentType: 'text/html',
      body: fixture.replace('<head>', '<head><meta name="viewport" content="width=device-width, initial-scale=1">') }));
    await phone.route('**/api/**', route => route.fulfill({ json: { entities: [], unavailable: [] } }));
    await phone.route('**/api/settings/workspaces', route => route.fulfill({ json: {
      revision: 'fixture', nestWorkspaces: false, allowArtifactPublishing: false,
      worktreeVisibilityDefaults: { sourcePreferences: { builtIn: {}, custom: {} }, external: 'hide', customSources: [] },
    } }));
    await phone.goto(new URL('settings-ownership-fixture', server.resolvedUrls.local[0]).href);
    const settings = phone.getByRole('dialog', { name: 'Settings', exact: true });
    const pick = async (picker, name) => {
      await settings.getByRole('button', { name: picker, exact: true }).click();
      await phone.getByRole('menuitemradio', { name, exact: true }).click();
    };
    const faults = () => settings.locator('.fm-settings-page-scroll').evaluate(page => {
      for (const fold of page.querySelectorAll('details')) fold.open = true;
      const box = page.getBoundingClientRect();
      const nav = document.querySelector('.fm-settings-page-sidebar').getBoundingClientRect();
      return [
        ...(page.scrollWidth > page.clientWidth ? ['the page scrolls sideways'] : []),
        ...(nav.bottom > box.top + 1 || box.width < innerWidth * .8 ? ['the page shares its width'] : []),
        ...[...page.querySelectorAll('.fr-row')].flatMap(row => {
          const words = row.querySelector(':scope > .fr-row-text')?.getBoundingClientRect();
          const control = row.querySelector(':scope > .fm-view-switch')?.getBoundingClientRect();
          // A short name on one line is as wide as it is; words that wrap keep a readable width.
          const name = row.querySelector('.fr-row-name');
          const wraps = name && name.getClientRects().length && name.getBoundingClientRect().height > 1.5 * parseFloat(getComputedStyle(name).lineHeight);
          return words?.width && (words.width < 120 && wraps || control && control.top >= words.bottom) ? [row.textContent.slice(0, 60)] : [];
        }),
      ];
    });
    await settings.getByText('Open in', { exact: true }).waitFor();
    assert.deepEqual(await faults(), [], `Daily use at ${viewport.width}`);
    await pick('Page', 'Appearance');
    await settings.getByRole('heading', { name: 'Appearance', exact: true, level: 1 }).waitFor();
    assert.deepEqual(await faults(), [], `Appearance at ${viewport.width}`);
    await pick('Page', 'Agents & tools');
    await settings.locator('summary').filter({ hasText: 'Orca' }).first().click();
    await settings.getByText('Worktrees from other tools', { exact: true }).click();
    await settings.getByLabel('Worktree root').waitFor();
    assert.deepEqual(await faults(), [], `Agents & tools at ${viewport.width}`);
    await pick('Settings for', 'Orca Settings');
    await settings.getByRole('heading', { name: 'General', exact: true, level: 1 }).waitFor();
    assert.deepEqual(await faults(), [], `Orca's General at ${viewport.width}`);
    await pick('Page', 'Git & Source Control');
    await settings.getByRole('heading', { name: 'Git & Source Control', exact: true, level: 1 }).waitFor();
    assert.deepEqual(await faults(), [], `Orca's Git & Source Control at ${viewport.width}`);
    await phone.close();
  }
  console.log('Shared setup controls, owner navigation, search and native permission readback verified.');
} finally {
  await browser.kill();
  await server.close();
}
