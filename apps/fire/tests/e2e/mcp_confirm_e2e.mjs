import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { launchTestBrowser } from './test_browser.mjs';

const browser = await launchTestBrowser(chromium, { headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1728, height: 1117 } });
  const entry = (kind, entity) => ({ ref: { kind }, entity });
  const destinations = [
    ['hermes', 'Hermes', "This changes Hermes's MCP configuration for this profile."],
    ['opencode', 'OpenCode', "This changes OpenCode's global MCP configuration."],
    ['codex', 'Codex'],
  ];
  const names = ['Calendar', 'Private endpoint', 'Reference library'];
  await page.route('**/api/homes', async route => {
    const response = await route.fetch();
    const body = await response.json();
    await route.fulfill({ response, json: { ...body, homes: [
      ...(body.homes ?? []).filter(home => !destinations.some(([id]) => id === home.id)),
      ...destinations.map(([id, name]) => ({ id, name, agent: id, state: 'connected', settings: { mcpRegistration: true } })),
    ] } });
  });
  await page.route('**/api/world?kind=mcpConnector,mcpServer,mcpPreferences', route => route.fulfill({
    json: { entities: [
      entry('mcpPreferences', { default: { mode: 'all' }, apps: {} }),
      ...destinations.map(([id, name, registrationConfirmation]) =>
        entry('mcpConnector', { id, name, registrationConfirmation, canRegister: true, usage: 0 })),
      ...names.map(name => entry('mcpServer', {
        id: name, name, home: 'fire', origin: 'User', scope: 'user', copyable: true,
        enabled: true, toolInventory: 'listed', toolDefinitions: [],
      })),
    ], unavailable: [] },
  }));
  const registrations = [];
  await page.route('**/api/commands', route => {
    if (route.request().method() !== 'POST') return route.continue();
    const body = route.request().postDataJSON();
    if (body?.action !== 'settings.mcp.register') return route.continue();
    registrations.push(body.arguments);
    return route.fulfill({ json: { ok: true, result: { view: { confirmation: 'first-add' } } } });
  });
  await page.goto(process.argv[2]);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('navigation', {name:'Fire sections',exact:true}).getByRole('button', {name:'Agents & tools',exact:true}).click();
  const fire = page.getByRole('region', { name: 'Fire Settings', exact: true });
  const fireServer = fire.getByRole('article', { name: names[0], exact: true });
  for (const [, app] of destinations)
    assert.equal(await fireServer.getByRole('switch', { name: app, exact: true }).getAttribute('aria-disabled'), 'true');
  assert.equal(registrations.length, 0);
  for (const [id, app, note] of destinations) {
    await page.getByRole('button', { name: 'Settings for', exact: true }).click();
    await page.getByRole('menuitemradio', { name: app + ' Settings', exact: true }).click();
    await page.getByRole('navigation', { name: app + ' Settings', exact: true }).getByRole('button', { name: 'MCP servers', exact: true }).click();
    const owner = page.getByRole('region', { name: app + ' Settings', exact: true });
    await owner.getByRole('heading', { name: 'Server registrations', exact: true }).waitFor();
    assert.equal(await owner.getByText('Default tool selection', { exact: true }).count(), 0);
    for (const name of names) {
      const row = owner.getByRole('article', { name, exact: true });
      assert.equal(await row.getByRole('switch', { name: app, exact: true }).count(), 0);
      await row.getByRole('button', { name: 'Add to ' + app, exact: true }).click();
      const dialog = page.getByRole('alertdialog', { name: 'Add to ' + app });
      await dialog.waitFor();
      const question = dialog.getByText(`Add “${name}” to ${app}?`, { exact: true });
      assert.ok(await question.isVisible(), await dialog.innerText());
      await question.click({ trial: true });
      assert.ok(await dialog.getByText(note ?? `This changes ${app}’s user MCP configuration.`, { exact: true }).isVisible());
      assert.equal(registrations.at(-1)?.app, id);
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
    }
  }
  assert.equal(registrations.length, names.length * destinations.length);
} finally {
  await browser.kill();
}
