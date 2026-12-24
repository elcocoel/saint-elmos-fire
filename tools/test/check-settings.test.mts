// The settings check (tools/check-settings.mjs): what it finds and what it lets through.
import assert from 'node:assert/strict';
import test from 'node:test';
// @ts-expect-error a plain .mjs tool
import { isScreen, scan, scanCss } from '../check-settings.mjs';

const rules = (src: string, screen = true) => scan(src, screen).map((f: { rule: string }) => f.rule);
const css = (src: string) => scanCss(src).map((f: { rule: string }) => f.rule);

test('a file is a settings screen by its name, its folder or the parts it imports', () => {
  assert.ok(isScreen('packages/fire-floor/src/appearance/ReleaseUpdates.tsx', ''));
  assert.ok(isScreen('packages/side-pane/src/NewAppSettings.tsx', ''));
  assert.ok(isScreen('packages/side-pane/src/bot-page/settings/Page.tsx', ''));
  assert.ok(isScreen('packages/files/src/Any.tsx', `import { SettingsRow } from '@elmo/ui/settings/parts';`));
  assert.ok(!isScreen('packages/files/src/Any.tsx', `import { Tooltip } from '@elmo/ui/Tooltip';`));
});

test('a control, a header or a row drawn by hand in a settings screen is found; the parts are not', () => {
  assert.deepEqual(rules(`<button type="button">Save</button>`), ['own-control']);
  assert.deepEqual(rules(`<input\n  type="text" />`), ['own-control']);
  assert.deepEqual(rules(`<div role="switch" />`), ['own-control']);
  assert.deepEqual(rules(`<h2>Terminal</h2>`), ['own-header']);
  assert.deepEqual(rules(`<table><tbody /></table>`), ['own-row']);
  assert.deepEqual(rules(`<div className="fm-settings-row" />`), ['own-row']);
  assert.deepEqual(rules(`<div className={\`fr-row \${more}\`} />`), ['own-row']);
  assert.deepEqual(rules(`<SettingsRow label="Name"><SettingsButton onClick={go}>Go</SettingsButton></SettingsRow>`), []);
  assert.deepEqual(rules(`// a <button> in a comment\n/* <h2> */`), []);
  assert.deepEqual(rules(`<button type="button">Send</button>`, false), [], 'not a settings screen');
});

test('a class named as a settings row of its own is found anywhere', () => {
  assert.deepEqual(rules(`<div className="fm-bot-settings-row" />`, false), ['look-alike']);
  assert.deepEqual(rules(`<div className="fm-setting-field" />`, false), ['look-alike']);
  assert.deepEqual(rules(`<div className="fm-list-row" />`, false), []);
  assert.deepEqual(css(`.fm-terminal-settings-card { display: grid; }`), ['look-alike']);
});

test('a stylesheet that styles a class of the parts is found', () => {
  assert.deepEqual(css(`.fm-mine > .fm-settings-row { padding: 0; }`), ['own-style']);
  assert.deepEqual(css(`.fr-row { gap: 0; }`), ['own-style']);
  assert.deepEqual(css(`/* .fm-settings-row */\n.fm-mine { gap: 0; }`), []);
});
