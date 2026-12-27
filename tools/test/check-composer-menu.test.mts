// The composer-menu check (tools/check-composer-menu.mjs): a second list over the message box is found, rows given to it are not.
import assert from 'node:assert/strict';
import test from 'node:test';
// @ts-expect-error a plain .mjs tool
import { scan } from '../check-composer-menu.mjs';

const found = (src: string, file = 'packages/files/src/Any.tsx') => scan(file, src).map((f: { line: number }) => f.line);

test('a list of commands drawn by hand is found', () => {
  assert.deepEqual(found('<div>\n<code>/{entry.name}</code></div>'), [2]);
  assert.deepEqual(found('{commands.map((row) => <button>{row.name}</button>)}'), [1]);
  assert.deepEqual(found('{slashCommands.map((row) => (\n  <li>{row.name}</li>))}'), [1]);
  assert.deepEqual(found('<Popover place={place} panel={panel}\n label="Slash commands">'), [1]);
  assert.deepEqual(found('<div className="fm-overlay fm-file-mentions">'), [1]);
  assert.deepEqual(found("field.setAttribute('aria-activedescendant', id);"), [1]);
});

test('its look is overlay.css\'s alone', () => {
  assert.deepEqual(found('.fm-other .fm-composer-menu-row { height: 0; }', 'packages/files/src/any.css'), [1]);
  assert.deepEqual(found('.fm-chat-commands { width: 0; }', 'packages/files/src/any.css'), [1]);
  assert.deepEqual(found('.fm-composer-menu { overflow: hidden; }', 'packages/ui/src/overlay.css'), []);
});

test('rows given to it, other lists and words about it are fine', () => {
  assert.deepEqual(found('<ComposerMenu label="Slash commands" rows={commands.map((row) => ({ key: row.name, name: `/${row.name}` }))} />'), []);
  assert.deepEqual(found('<Popover label="Model"><ModelChoiceList /></Popover>'), []);
  assert.deepEqual(found('// <code>/{entry.name}</code>'), []);
  assert.deepEqual(found("const LISTS = '.fm-composer-menu';", 'packages/composer-voice/src/native-box/app-keys.ts'), []);
});
